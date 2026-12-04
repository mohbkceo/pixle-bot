import sharp from 'sharp';
import type { NormalizedDimensions, SizeAdjustment } from '../shared';
import { effectiveDpi } from '../shared';
import type { SizePlan } from './sizing';

export const MAX_UPSCALE_EDGE = 4096;

export interface ProcessedImage {
  buffer: Buffer;
  mime: 'image/png';
  width: number;
  height: number;
  adjustment: SizeAdjustment;
  upscaled: { method: 'lanczos3'; factor: number } | null;
  /** Effective DPI if printed at the user's requested physical size (informational only). */
  effectiveDpi: number | null;
}

/**
 * Applies the size plan (crop / pad, never stretch), optional upscaling, and an optional
 * downscale to the exact pixel size the user requested.
 *
 * Upscaling is Lanczos resampling (sharp). It increases pixel dimensions; it is NOT AI
 * super-resolution and does not add detail. The UI states this explicitly.
 */
export async function applySizePlan(
  input: Buffer,
  plan: SizePlan,
  dims: NormalizedDimensions,
  opts: { upscale: boolean },
): Promise<ProcessedImage> {
  const img = sharp(input, { failOn: 'error' });
  const meta = await img.metadata();
  if (!meta.width || !meta.height) throw new Error('Generated image has no dimensions');
  const gw = meta.width;
  const gh = meta.height;
  const target = plan.targetRatio;
  let pipeline = sharp(input).rotate();
  let w = gw;
  let h = gh;
  let strategy = plan.strategy;
  let changed = 0;

  const current = gw / gh;
  if (Math.abs(current - target) / target > 0.002) {
    if (strategy === 'pad') {
      const stats = await sharp(input).stats();
      const bg = { r: stats.dominant.r, g: stats.dominant.g, b: stats.dominant.b, alpha: 1 };
      let nw = gw;
      let nh = gh;
      if (current > target) nh = Math.round(gw / target);
      else nw = Math.round(gh * target);
      const top = Math.floor((nh - gh) / 2);
      const left = Math.floor((nw - gw) / 2);
      pipeline = pipeline.extend({ top, bottom: nh - gh - top, left, right: nw - gw - left, background: bg });
      changed = (nw * nh) / (gw * gh) - 1;
      w = nw;
      h = nh;
    } else {
      let cw = gw;
      let ch = gh;
      if (current > target) cw = Math.round(gh * target);
      else ch = Math.round(gw / target);
      pipeline = pipeline.extract({ left: Math.floor((gw - cw) / 2), top: Math.floor((gh - ch) / 2), width: cw, height: ch });
      changed = 1 - (cw * ch) / (gw * gh);
      w = cw;
      h = ch;
      if (strategy === 'native') strategy = 'crop';
    }
  } else {
    strategy = 'native';
  }

  let buffer = await pipeline.png().toBuffer();
  let upscaled: ProcessedImage['upscaled'] = null;

  if (opts.upscale) {
    const wanted = dims.pixels ? Math.max(dims.pixels.width / w, dims.pixels.height / h) : 2;
    const factor = Math.min(Math.max(wanted, 1), 2, MAX_UPSCALE_EDGE / Math.max(w, h));
    if (factor > 1.01) {
      const nw = Math.round(w * factor);
      const nh = Math.round(h * factor);
      buffer = await sharp(buffer).resize(nw, nh, { kernel: 'lanczos3', fit: 'fill' }).png().toBuffer();
      upscaled = { method: 'lanczos3', factor: Math.round(factor * 100) / 100 };
      w = nw;
      h = nh;
    }
  }

  // Requested exact pixel size (same ratio): downscale to it when we have more pixels.
  if (dims.pixels && w >= dims.pixels.width && h >= dims.pixels.height && (w !== dims.pixels.width || h !== dims.pixels.height)) {
    buffer = await sharp(buffer).resize(dims.pixels.width, dims.pixels.height, { kernel: 'lanczos3', fit: 'cover' }).png().toBuffer();
    w = dims.pixels.width;
    h = dims.pixels.height;
  }

  const dpi = effectiveDpi(w, dims.physical);
  if (dpi) buffer = await sharp(buffer).withMetadata({ density: dpi }).png().toBuffer();

  const note =
    strategy === 'native'
      ? `Rendered natively at ${dims.aspectRatio}.`
      : strategy === 'crop'
        ? `Rendered at ${gw}x${gh} and centre-cropped to ${dims.aspectRatio} (${(changed * 100).toFixed(1)}% of the area removed).`
        : `Rendered at ${gw}x${gh} and padded to ${dims.aspectRatio} with the edge colour (${(changed * 100).toFixed(1)}% area added).`;

  return {
    buffer,
    mime: 'image/png',
    width: w,
    height: h,
    upscaled,
    effectiveDpi: dpi,
    adjustment: {
      strategy,
      requestedRatio: dims.aspectRatio,
      generatedWidth: gw,
      generatedHeight: gh,
      finalWidth: w,
      finalHeight: h,
      changedFraction: Math.round(changed * 10000) / 10000,
      note,
    },
  };
}

/** Validate and normalize a reference image (decodes fully, strips metadata, caps size). */
export async function normalizeReferenceImage(input: Buffer, maxEdge = 2048, preserveAlpha = false): Promise<{ data: Buffer; mime: 'image/png' | 'image/jpeg'; width: number; height: number }> {
  const meta = await sharp(input, { failOn: 'error' }).metadata();
  if (!meta.width || !meta.height) throw new Error('Image has no dimensions');
  const pipeline = sharp(input, { failOn: 'error' }).rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });
  const alpha = preserveAlpha && meta.hasAlpha;
  const out = await (alpha ? pipeline.png() : pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: 90 }))
    .toBuffer({ resolveWithObject: true });
  return { data: out.data, mime: alpha ? 'image/png' : 'image/jpeg', width: out.info.width, height: out.info.height };
}

export interface StorableImage {
  buffer: Buffer;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: 'png' | 'jpg' | 'webp';
  width: number;
  height: number;
  /** How the image was changed to fit the limit; null when the original PNG already fit. */
  reencoded: { format: 'png' | 'jpeg' | 'webp'; quality: number | null; scale: number } | null;
}

/**
 * Makes an image fit the storage backend's per-file limit (Cloudinary Free: 10 MB).
 * Order: original PNG -> maximum lossless PNG compression -> high-quality JPEG (WebP when the image
 * has transparency) at decreasing quality -> the same at reduced dimensions as a last resort.
 * The full-quality original is what the user receives in Telegram; this only affects the stored copy.
 */
export async function fitImageForStorage(input: Buffer, maxBytes: number): Promise<StorableImage> {
  const meta = await sharp(input).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (input.length <= maxBytes) return { buffer: input, mime: 'image/png', ext: 'png', width, height, reencoded: null };

  const density = meta.density && meta.density !== 72 ? meta.density : null;
  const withDensity = (s: sharp.Sharp) => (density ? s.withMetadata({ density }) : s);

  const png = await withDensity(sharp(input)).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  if (png.length <= maxBytes) return { buffer: png, mime: 'image/png', ext: 'png', width, height, reencoded: { format: 'png', quality: null, scale: 1 } };

  const alpha = !!meta.hasAlpha;
  for (const scale of [1, 0.85, 0.7, 0.55, 0.4]) {
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    for (const quality of [92, 86, 80]) {
      let p = sharp(input);
      if (scale < 1) p = p.resize(w, h, { kernel: 'lanczos3', fit: 'fill' });
      p = withDensity(p);
      const buf = alpha ? await p.webp({ quality, effort: 5 }).toBuffer() : await p.jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
      if (buf.length <= maxBytes) {
        return alpha
          ? { buffer: buf, mime: 'image/webp', ext: 'webp', width: w, height: h, reencoded: { format: 'webp', quality, scale } }
          : { buffer: buf, mime: 'image/jpeg', ext: 'jpg', width: w, height: h, reencoded: { format: 'jpeg', quality, scale } };
      }
    }
  }
  throw new Error(`Image could not be reduced below the storage limit of ${maxBytes} bytes (original ${input.length} bytes)`);
}

export async function makeThumbnail(input: Buffer, edge = 384): Promise<Buffer> {
  return sharp(input).resize({ width: edge, height: edge, fit: 'inside' }).webp({ quality: 80 }).toBuffer();
}

export async function imageSize(input: Buffer): Promise<{ width: number; height: number }> {
  const m = await sharp(input).metadata();
  return { width: m.width ?? 0, height: m.height ?? 0 };
}
