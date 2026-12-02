/**
 * File-type detection from content (magic bytes). Filenames and declared MIME types from
 * Telegram are never trusted on their own.
 */
export type SniffedType =
  | { category: 'image'; mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' }
  | { category: 'audio'; mime: 'audio/ogg' | 'audio/mpeg' | 'audio/mp4' | 'audio/wav' | 'audio/webm' }
  | { category: 'pdf'; mime: 'application/pdf' }
  | { category: 'text'; mime: 'text/plain' }
  | { category: 'unknown'; mime: 'application/octet-stream' };

function startsWith(buf: Uint8Array, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  return bytes.every((b, i) => buf[offset + i] === b);
}

function ascii(buf: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...buf.subarray(start, Math.min(end, buf.length)));
}

export function sniffMedia(buf: Uint8Array): SniffedType {
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { category: 'image', mime: 'image/png' };
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { category: 'image', mime: 'image/jpeg' };
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return { category: 'image', mime: 'image/webp' };
  if (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a') return { category: 'image', mime: 'image/gif' };
  if (ascii(buf, 0, 5) === '%PDF-') return { category: 'pdf', mime: 'application/pdf' };
  if (ascii(buf, 0, 4) === 'OggS') return { category: 'audio', mime: 'audio/ogg' };
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WAVE') return { category: 'audio', mime: 'audio/wav' };
  if (ascii(buf, 0, 3) === 'ID3' || startsWith(buf, [0xff, 0xfb]) || startsWith(buf, [0xff, 0xf3]) || startsWith(buf, [0xff, 0xf2])) {
    return { category: 'audio', mime: 'audio/mpeg' };
  }
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) return { category: 'audio', mime: 'audio/webm' };
  if (ascii(buf, 4, 8) === 'ftyp') {
    const brand = ascii(buf, 8, 12);
    if (/^(M4A |M4B |mp42|isom|dash)/.test(brand)) return { category: 'audio', mime: 'audio/mp4' };
  }
  if (isProbablyText(buf)) return { category: 'text', mime: 'text/plain' };
  return { category: 'unknown', mime: 'application/octet-stream' };
}

/** Valid UTF-8 without NUL bytes and with few control characters. */
export function isProbablyText(buf: Uint8Array): boolean {
  if (buf.length === 0) return false;
  const sample = buf.subarray(0, Math.min(buf.length, 64 * 1024));
  if (sample.includes(0)) return false;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(sample);
    const control = [...text].filter((c) => {
      const code = c.charCodeAt(0);
      return code < 32 && c !== '\n' && c !== '\r' && c !== '\t';
    }).length;
    return control / Math.max(1, text.length) < 0.01;
  } catch {
    // A multi-byte char may be cut at the sample boundary; retry without the last 3 bytes.
    if (sample.length === buf.length || sample.length < 8) return false;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(0, sample.length - 3));
      return true;
    } catch {
      return false;
    }
  }
}

export const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
};
