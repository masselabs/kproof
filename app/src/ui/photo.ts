/**
 * The ID photo as a data URI the Image component can show, or null.
 *
 * The mobile ID app sends the photo in the `dlphotoimage` claim as a HEX
 * string of the image bytes, for the driver licence and the resident card
 * alike: read from real imports on 2026-11-27 (both started `ffd8ffe0`, a
 * JPEG, 41,132 hex characters). Base64 is accepted too. The type is read from
 * the image's own first bytes; only formats every phone decodes are named. Any
 * other (JPEG 2000, GIF, SVG...) is null and the card keeps its placeholder,
 * rather than handing a renderer bytes it cannot draw.
 */
const MAGIC: ReadonlyArray<{bytes: readonly number[]; mime: string}> = [
  {bytes: [0xff, 0xd8, 0xff], mime: 'image/jpeg'},
  {bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], mime: 'image/png'},
];

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64ToBytes(b64: string, limit: number): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) return null;
  const out: number[] = [];
  for (let i = 0; i < b64.length && out.length < limit; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (b64[i + k] === '=' ? 0 : B64.indexOf(b64[i + k])));
    const v = (n[0] << 18) | (n[1] << 12) | (n[2] << 6) | n[3];
    out.push((v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
  }
  return Uint8Array.from(out.slice(0, limit));
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const v = (a << 16) | (b << 8) | c;
    s += B64[(v >> 18) & 63] + B64[(v >> 12) & 63];
    s += i + 1 < bytes.length ? B64[(v >> 6) & 63] : '=';
    s += i + 2 < bytes.length ? B64[v & 63] : '=';
  }
  return s;
}

function mimeOf(head: Uint8Array): string | null {
  const row = MAGIC.find((m) => m.bytes.every((b, i) => head[i] === b));
  return row ? row.mime : null;
}

export function photoUri(value: string | undefined): string | null {
  if (value === undefined) return null;
  const body = value.trim();
  if (body === '') return null;
  const hex = hexToBytes(body);
  if (hex !== null) {
    const mime = mimeOf(hex);
    return mime ? `data:${mime};base64,${bytesToBase64(hex)}` : null;
  }
  const head = base64ToBytes(body, 8);
  if (head === null) return null;
  const mime = mimeOf(head);
  return mime ? `data:${mime};base64,${body}` : null;
}
