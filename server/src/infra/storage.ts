import { v2 as cloudinarySdk, type UploadApiErrorResponse, type UploadApiResponse } from 'cloudinary';
import type { ObjectStorage, StorageRef, StoredAsset } from '../core';

export type ResourceType = StoredAsset['resourceType'];

/** Content types the platform stores (all sniffed from file bytes before they get here). */
const ALLOWED_TYPES: Record<string, ResourceType> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'audio/ogg': 'video', // Cloudinary stores audio under the "video" resource type
  'audio/mpeg': 'video',
  'audio/mp4': 'video',
  'audio/wav': 'video',
  'audio/webm': 'video',
  'application/pdf': 'raw',
  'text/plain': 'raw',
};

/** Storage-key extension -> resource type, for records saved without Cloudinary metadata. */
const LEGACY_EXTENSIONS: Record<string, { resourceType: ResourceType; format: string }> = {
  png: { resourceType: 'image', format: 'png' },
  jpg: { resourceType: 'image', format: 'jpg' },
  webp: { resourceType: 'image', format: 'webp' },
  gif: { resourceType: 'image', format: 'gif' },
  ogg: { resourceType: 'video', format: 'ogg' },
  mpeg: { resourceType: 'video', format: 'mp3' },
  mp4: { resourceType: 'video', format: 'm4a' },
  wav: { resourceType: 'video', format: 'wav' },
  webm: { resourceType: 'video', format: 'webm' },
};

/** Largest file accepted (Cloudinary's plan limits may be lower; Cloudinary then rejects the upload). */
export const MAX_ASSET_BYTES = 100 * 1024 * 1024;
/** Cloudinary Free-plan limit for a single image upload. */
export const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_URL_TTL_SEC = 300;
const PING_CACHE_MS = 60_000;

/** Every asset is stored with this delivery type: Cloudinary serves it only through signed requests. */
const DELIVERY_TYPE = 'authenticated';

export class StorageError extends Error {
  constructor(message: string, readonly httpCode: number | null = null) {
    super(message);
    this.name = 'StorageError';
  }
}

export function resourceTypeFor(contentType: string): ResourceType {
  const t = ALLOWED_TYPES[contentType];
  if (!t) throw new StorageError(`Unsupported content type for storage: ${contentType}`);
  return t;
}

/**
 * Deterministic public ID for a storage key, so re-storing a key replaces the asset (idempotent
 * retries) instead of creating duplicates. Image/video IDs carry no extension (Cloudinary records
 * the format separately); raw IDs keep it, as Cloudinary requires.
 */
export function publicIdFor(key: string, resourceType: ResourceType): string {
  if (resourceType === 'raw') return key;
  return key.replace(/\.[A-Za-z0-9]+$/, '').replace(/\./g, '_');
}

/** The subset of the Cloudinary SDK used here (injectable for tests). */
export type CloudinaryClient = Pick<typeof cloudinarySdk, 'config' | 'uploader' | 'api' | 'utils'>;

export interface CloudinaryStorageOptions {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  /** Cloudinary's per-image upload limit for the plan (Free plan: 10 MB). */
  maxImageBytes?: number;
}

function describe(e: unknown): { message: string; httpCode: number | null } {
  const err = e as Partial<UploadApiErrorResponse> & { error?: Partial<UploadApiErrorResponse> };
  const inner = err?.error ?? err;
  return { message: String(inner?.message ?? e ?? 'unknown error'), httpCode: typeof inner?.http_code === 'number' ? inner.http_code : null };
}

/**
 * Cloudinary media storage. Uploads are made by the backend only (from bytes it has validated,
 * never from user-supplied URLs). Every asset is private ("authenticated" delivery): there is no
 * public URL, the bot sends bytes to Telegram, and admins view files through the authenticated
 * API. The server reads assets through short-lived signed download URLs.
 */
export class CloudinaryStorage implements ObjectStorage {
  private pingCache: { at: number; ok: boolean } | null = null;
  readonly maxImageBytes: number;
  private readonly credentials: { cloud_name: string; api_key: string; api_secret: string; secure: true };

  constructor(
    o: CloudinaryStorageOptions,
    private readonly client: CloudinaryClient = cloudinarySdk,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.credentials = { cloud_name: o.cloudName, api_key: o.apiKey, api_secret: o.apiSecret, secure: true };
    this.maxImageBytes = o.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  }

  private errorDetails(error: unknown) {
    const detail = describe(error);
    const { api_key, api_secret } = this.credentials;
    const message = detail.message.replaceAll(api_key, '[redacted]').replaceAll(api_secret, '[redacted]');
    return { ...detail, message };
  }

  async put(key: string, data: Buffer, contentType: string): Promise<StoredAsset> {
    const preferred = resourceTypeFor(contentType);
    if (data.length === 0) throw new StorageError(`Refusing to store an empty file (${key})`);
    if (data.length > MAX_ASSET_BYTES) throw new StorageError(`File too large to store (${data.length} bytes, ${key})`);
    try {
      return await this.upload(key, data, preferred);
    } catch (e) {
      // Cloudinary rejects some media it cannot parse as image/video (e.g. unusual audio codecs).
      // Keep the original bytes as a raw file; the returned metadata records the actual type.
      if (preferred !== 'raw' && e instanceof StorageError && e.httpCode === 400 && /invalid|unsupported|unknown/i.test(e.message)) {
        return this.upload(key, data, 'raw');
      }
      throw e;
    }
  }

  async get(ref: StorageRef): Promise<Buffer> {
    const res = await this.fetchFn(this.downloadUrl(ref), { signal: AbortSignal.timeout(60_000) }).catch((e: Error) => {
      throw new StorageError(`Cloudinary download failed for ${ref.storageKey}: ${e.name}`);
    });
    if (!res.ok) throw new StorageError(`Cloudinary download failed for ${ref.storageKey} (http ${res.status})`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(ref: StorageRef): Promise<void> {
    const a = this.locate(ref);
    let result: { result?: string };
    try {
      result = await this.client.uploader.destroy(a.publicId, { ...this.credentials, resource_type: a.resourceType, type: a.deliveryType, invalidate: true });
    } catch (e) {
      const d = this.errorDetails(e);
      throw new StorageError(`Cloudinary delete failed for ${ref.storageKey}: ${d.message}`, d.httpCode);
    }
    if (result?.result !== 'ok' && result?.result !== 'not found') {
      throw new StorageError(`Cloudinary delete failed for ${ref.storageKey}: ${result?.result ?? 'no result'}`);
    }
  }

  /** Current Cloudinary metadata of an asset (Admin API; use sparingly, it is rate limited). */
  async stat(ref: StorageRef): Promise<StoredAsset | null> {
    const a = this.locate(ref);
    try {
      return this.toAsset(await this.client.api.resource(a.publicId, { ...this.credentials, resource_type: a.resourceType, type: a.deliveryType }));
    } catch (e) {
      const d = this.errorDetails(e);
      if (d.httpCode === 404) return null;
      throw new StorageError(`Cloudinary lookup failed for ${ref.storageKey}: ${d.message}`, d.httpCode);
    }
  }

  /** Short-lived signed URL for reading the original file. Server-side use only; never sent to clients. */
  downloadUrl(ref: StorageRef, ttlSec = DOWNLOAD_URL_TTL_SEC): string {
    const a = this.locate(ref);
    return this.client.utils.private_download_url(a.publicId, a.format ?? '', {
      resource_type: a.resourceType,
      type: a.deliveryType as 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + ttlSec,
      ...this.credentials,
    });
  }

  /** Health check (cached: the Admin API is rate limited). */
  async ping(): Promise<boolean> {
    if (this.pingCache && Date.now() - this.pingCache.at < PING_CACHE_MS) return this.pingCache.ok;
    const ok = await this.client.api.ping({ ...this.credentials, timeout: 15000 }).then((r: { status?: string }) => r?.status === 'ok').catch(() => false);
    this.pingCache = { at: Date.now(), ok };
    return ok;
  }

  private upload(key: string, data: Buffer, resourceType: ResourceType): Promise<StoredAsset> {
    return new Promise((resolve, reject) => {
      const stream = this.client.uploader.upload_stream(
        {
          ...this.credentials,
          public_id: publicIdFor(key, resourceType),
          resource_type: resourceType,
          type: DELIVERY_TYPE,
          overwrite: true,
          invalidate: true,
          unique_filename: false,
          use_filename: false,
          timeout: 120_000,
        },
        (err, res) => {
          if (err || !res) {
            const d = this.errorDetails(err ?? 'no response');
            reject(new StorageError(`Cloudinary upload failed for ${key}: ${d.message}`, d.httpCode));
          } else resolve(this.toAsset(res));
        },
      );
      stream.end(data);
    });
  }

  private toAsset(r: UploadApiResponse): StoredAsset {
    return {
      provider: 'cloudinary',
      assetId: r.asset_id ?? null,
      publicId: r.public_id,
      resourceType: r.resource_type as ResourceType,
      deliveryType: r.type,
      format: r.format || null,
      version: r.version ?? null,
      bytes: r.bytes,
      width: r.width ?? null,
      height: r.height ?? null,
    };
  }

  /** Resolves where an asset lives: persisted metadata when present, else derived from its key (legacy records). */
  private locate(ref: StorageRef): { publicId: string; resourceType: ResourceType; deliveryType: string; format: string | null } {
    if (ref.asset?.provider === 'cloudinary') {
      return { publicId: ref.asset.publicId, resourceType: ref.asset.resourceType, deliveryType: ref.asset.deliveryType, format: ref.asset.format };
    }
    const ext = ref.storageKey.split('.').pop()?.toLowerCase() ?? '';
    const legacy = LEGACY_EXTENSIONS[ext];
    const resourceType = legacy?.resourceType ?? 'raw';
    return { publicId: publicIdFor(ref.storageKey, resourceType), resourceType, deliveryType: DELIVERY_TYPE, format: legacy?.format ?? null };
  }
}
