import { test } from 'node:test';
import assert from 'node:assert/strict';
import { v2 as cloudinary } from 'cloudinary';
import { loadConfig } from '../../src/config';
import { CloudinaryStorage, publicIdFor, resourceTypeFor, StorageError, type CloudinaryClient } from '../../src/infra/storage';

const OPTS = { cloudName: 'demo-cloud', apiKey: '1234567890', apiSecret: 'test-secret-not-real' };

interface Call { method: string; publicId?: string; options: Record<string, unknown>; bytes?: number }

/** Fake Cloudinary client: records calls; URL signing uses the real SDK utilities. */
function fakeClient(behaviour: { uploadError?: (resourceType: string) => unknown; destroyResult?: string; destroyError?: unknown; resourceError?: unknown; pingStatus?: string } = {}) {
  const calls: Call[] = [];
  let version = 1700000000;
  const client = {
    config: cloudinary.config,
    utils: cloudinary.utils,
    uploader: {
      upload_stream(options: Record<string, unknown>, cb: (err: unknown, res?: unknown) => void) {
        const chunks: Buffer[] = [];
        return {
          end(data: Buffer) {
            chunks.push(data);
            const bytes = Buffer.concat(chunks).length;
            calls.push({ method: 'upload', publicId: options.public_id as string, options, bytes });
            const err = behaviour.uploadError?.(options.resource_type as string);
            if (err) return cb(err);
            const image = options.resource_type === 'image';
            cb(undefined, {
              asset_id: `asset-${calls.length}`,
              public_id: options.public_id,
              resource_type: options.resource_type,
              type: options.type,
              format: options.resource_type === 'raw' ? undefined : 'png',
              version: ++version,
              bytes,
              width: image ? 64 : undefined,
              height: image ? 80 : undefined,
              secure_url: `https://res.cloudinary.com/demo-cloud/${options.resource_type}/${options.type}/s--SIGNED--/v${version}/${options.public_id}`,
            });
          },
        };
      },
      async destroy(publicId: string, options: Record<string, unknown>) {
        calls.push({ method: 'destroy', publicId, options });
        if (behaviour.destroyError) throw behaviour.destroyError;
        return { result: behaviour.destroyResult ?? 'ok' };
      },
    },
    api: {
      async ping() {
        calls.push({ method: 'ping', options: {} });
        return { status: behaviour.pingStatus ?? 'ok' };
      },
      async resource(publicId: string, options: Record<string, unknown>) {
        calls.push({ method: 'resource', publicId, options });
        if (behaviour.resourceError) throw behaviour.resourceError;
        return { asset_id: 'a1', public_id: publicId, resource_type: options.resource_type, type: options.type, format: 'png', version: 3, bytes: 10, width: 1, height: 2 };
      },
    },
  };
  return { client: client as unknown as CloudinaryClient, calls };
}

test('resource types follow the actual MIME type; unsupported types are refused', () => {
  assert.equal(resourceTypeFor('image/png'), 'image');
  assert.equal(resourceTypeFor('image/webp'), 'image');
  assert.equal(resourceTypeFor('audio/ogg'), 'video');
  assert.equal(resourceTypeFor('audio/mpeg'), 'video');
  assert.equal(resourceTypeFor('application/pdf'), 'raw');
  assert.equal(resourceTypeFor('text/plain'), 'raw');
  assert.throws(() => resourceTypeFor('application/x-msdownload'), StorageError);
  assert.throws(() => resourceTypeFor('image/svg+xml'), StorageError);
});

test('public IDs are deterministic per storage key (idempotent re-uploads)', () => {
  assert.equal(publicIdFor('outputs/s1/j1.png', 'image'), 'outputs/s1/j1');
  assert.equal(publicIdFor('outputs/s1/j1.thumb.webp', 'image'), 'outputs/s1/j1_thumb');
  assert.equal(publicIdFor('inputs/s1/7-abcd.ogg', 'video'), 'inputs/s1/7-abcd');
  assert.equal(publicIdFor('inputs/s1/8-abcd.pdf', 'raw'), 'inputs/s1/8-abcd.pdf');
});

test('upload: private (authenticated) delivery, overwrite by key, metadata persisted without a URL', async () => {
  const { client, calls } = fakeClient();
  const s = new CloudinaryStorage(OPTS, client);
  const asset = await s.put('outputs/s1/j1.png', Buffer.from('png-bytes'), 'image/png');
  const call = calls[0]!;
  assert.equal(call.publicId, 'outputs/s1/j1');
  assert.equal(call.options.resource_type, 'image');
  assert.equal(call.options.type, 'authenticated', 'never public "upload" delivery');
  assert.equal(call.options.overwrite, true);
  assert.equal(call.options.unique_filename, false);
  assert.equal(call.bytes, 9);
  assert.deepEqual(asset, {
    provider: 'cloudinary', assetId: 'asset-1', publicId: 'outputs/s1/j1', resourceType: 'image', deliveryType: 'authenticated',
    format: 'png', version: 1700000001, bytes: 9, width: 64, height: 80,
  });
  assert.ok(!JSON.stringify(asset).includes('https://'), 'no permanent delivery URL is stored');

  const voice = await s.put('inputs/s1/7-abcd.ogg', Buffer.from('OggS....'), 'audio/ogg');
  assert.equal(voice.resourceType, 'video');
  const pdf = await s.put('inputs/s1/8-abcd.pdf', Buffer.from('%PDF-1.4'), 'application/pdf');
  assert.equal(pdf.resourceType, 'raw');
  assert.equal(pdf.publicId, 'inputs/s1/8-abcd.pdf');
  assert.equal(pdf.format, null);
});

test('upload validation: empty, oversized and unsupported files never reach Cloudinary', async () => {
  const { client, calls } = fakeClient();
  const s = new CloudinaryStorage(OPTS, client);
  await assert.rejects(s.put('k.png', Buffer.alloc(0), 'image/png'), /empty file/);
  await assert.rejects(s.put('k.exe', Buffer.from('MZ'), 'application/octet-stream'), /Unsupported content type/);
  await assert.rejects(s.put('k.png', Buffer.alloc(100 * 1024 * 1024 + 1), 'image/png'), /too large/);
  assert.equal(calls.length, 0);
});

test('upload failure (Cloudinary unavailable) raises a clear StorageError; no fake success', async () => {
  const { client } = fakeClient({ uploadError: () => ({ message: 'Server Error', http_code: 503, name: 'Error' }) });
  const s = new CloudinaryStorage(OPTS, client);
  await assert.rejects(s.put('outputs/s/j.png', Buffer.from('x'), 'image/png'), (e: unknown) => e instanceof StorageError && e.httpCode === 503 && /Cloudinary upload failed for outputs\/s\/j.png: Server Error/.test(e.message));
});

test('media Cloudinary cannot parse is kept as a raw file and recorded as such', async () => {
  const { client, calls } = fakeClient({ uploadError: (rt) => (rt === 'video' ? { message: 'Invalid video file', http_code: 400, name: 'Error' } : null) });
  const s = new CloudinaryStorage(OPTS, client);
  const asset = await s.put('inputs/s1/9-abcd.webm', Buffer.from('webm'), 'audio/webm');
  assert.deepEqual(calls.map((c) => c.options.resource_type), ['video', 'raw']);
  assert.equal(asset.resourceType, 'raw');
  assert.equal(asset.publicId, 'inputs/s1/9-abcd.webm');
});

test('download uses a short-lived signed URL built from the persisted metadata', async () => {
  const { client } = fakeClient();
  const urls: string[] = [];
  const fetchFn = (async (url: string) => {
    urls.push(url);
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  }) as unknown as typeof fetch;
  const s = new CloudinaryStorage(OPTS, client, fetchFn);
  const asset = await s.put('inputs/s1/8-abcd.pdf', Buffer.from('%PDF-1.4'), 'application/pdf');
  const data = await s.get({ storageKey: 'inputs/s1/8-abcd.pdf', asset });
  assert.deepEqual([...data], [1, 2, 3]);
  const u = new URL(urls[0]!);
  assert.equal(u.host, 'api.cloudinary.com');
  assert.equal(u.pathname, '/v1_1/demo-cloud/raw/download');
  assert.equal(u.searchParams.get('public_id'), 'inputs/s1/8-abcd.pdf');
  assert.equal(u.searchParams.get('type'), 'authenticated');
  assert.ok(u.searchParams.get('signature'), 'request is signed');
  const ttl = Number(u.searchParams.get('expires_at')) - Date.now() / 1000;
  assert.ok(ttl > 0 && ttl <= 300, 'URL expires within 5 minutes');
  assert.ok(!urls[0]!.includes(OPTS.apiSecret), 'the API secret is never part of a URL');
});

test('download of a missing asset fails clearly', async () => {
  const { client } = fakeClient();
  const s = new CloudinaryStorage(OPTS, client, (async () => new Response('not found', { status: 404 })) as unknown as typeof fetch);
  await assert.rejects(s.get({ storageKey: 'outputs/s/j.png', asset: null }), (e: unknown) => e instanceof StorageError && e.httpCode === 404);
});

test('records without metadata (legacy keys) resolve to the derived public ID and resource type', () => {
  const { client } = fakeClient();
  const s = new CloudinaryStorage(OPTS, client);
  const img = new URL(s.downloadUrl({ storageKey: 'outputs/s1/j1.thumb.webp' }));
  assert.equal(img.pathname, '/v1_1/demo-cloud/image/download');
  assert.equal(img.searchParams.get('public_id'), 'outputs/s1/j1_thumb');
  assert.equal(img.searchParams.get('format'), 'webp');
  const voice = new URL(s.downloadUrl({ storageKey: 'inputs/s1/7-abcd.ogg', asset: null }));
  assert.equal(voice.pathname, '/v1_1/demo-cloud/video/download');
  const txt = new URL(s.downloadUrl({ storageKey: 'inputs/s1/7-abcd.txt' }));
  assert.equal(txt.pathname, '/v1_1/demo-cloud/raw/download');
  assert.equal(txt.searchParams.get('public_id'), 'inputs/s1/7-abcd.txt');
});

test('delete uses the stored resource type, is idempotent, and surfaces real failures', async () => {
  const ok = fakeClient();
  const s = new CloudinaryStorage(OPTS, ok.client);
  const asset = await s.put('inputs/s1/7-abcd.ogg', Buffer.from('OggS'), 'audio/ogg');
  await s.delete({ storageKey: 'inputs/s1/7-abcd.ogg', asset });
  const d = ok.calls.find((c) => c.method === 'destroy')!;
  assert.equal(d.publicId, 'inputs/s1/7-abcd');
  assert.deepEqual(d.options, { resource_type: 'video', type: 'authenticated', invalidate: true });

  await new CloudinaryStorage(OPTS, fakeClient({ destroyResult: 'not found' }).client).delete({ storageKey: 'gone.png' });
  await assert.rejects(new CloudinaryStorage(OPTS, fakeClient({ destroyError: { error: { message: 'boom', http_code: 500 } } }).client).delete({ storageKey: 'x.png' }), /Cloudinary delete failed for x.png: boom/);
});

test('asset information lookup and cached health check', async () => {
  const { client, calls } = fakeClient();
  const s = new CloudinaryStorage(OPTS, client);
  const info = await s.stat({ storageKey: 'outputs/s/j.png' });
  assert.equal(info?.publicId, 'outputs/s/j');
  assert.equal(info?.resourceType, 'image');
  assert.equal(await new CloudinaryStorage(OPTS, fakeClient({ resourceError: { error: { message: 'Resource not found', http_code: 404 } } }).client).stat({ storageKey: 'x.png' }), null);

  assert.equal(await s.ping(), true);
  assert.equal(await s.ping(), true);
  assert.equal(calls.filter((c) => c.method === 'ping').length, 1, 'Admin API ping is cached');
  assert.equal(await new CloudinaryStorage(OPTS, fakeClient({ pingStatus: 'error' }).client).ping(), false);
});

test('configuration: Cloudinary credentials are required; removed variables are gone', () => {
  const base = { NODE_ENV: 'test', CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as NodeJS.ProcessEnv;
  assert.throws(() => loadConfig({ ...base }), (e: unknown) => /CLOUDINARY_CLOUD_NAME/.test(String(e)) && /CLOUDINARY_API_KEY/.test(String(e)) && /CLOUDINARY_API_SECRET/.test(String(e)));
  const cfg = loadConfig({ ...base, CLOUDINARY_CLOUD_NAME: 'c', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's', ALLOW_MOCK_PROVIDER: 'true', WEB_DIST_DIR: '/x', S3_BUCKET: 'b' });
  assert.equal(cfg.CLOUDINARY_CLOUD_NAME, 'c');
  for (const removed of ['ALLOW_MOCK_PROVIDER', 'WEB_DIST_DIR', 'S3_BUCKET', 'S3_ENDPOINT']) assert.ok(!(removed in cfg), `${removed} is not part of the configuration`);
});
