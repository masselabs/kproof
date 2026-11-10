/* eslint-disable no-bitwise -- a two-byte length is bit arithmetic */
/**
 * Opens the encrypted submission the mobile ID app returns (`vp.data`). The
 * body, which holds the personal data, is decrypted here on the phone and
 * goes nowhere else.
 *
 * Layout of the bytes `vp.data` encodes as hex (keyType 3, encryptType 2):
 *
 *   [0..2)        L, big-endian: length of the RSA block (256 for RSA-2048)
 *   [2..2+L)      RSA-OAEP (SHA-256, MGF1-SHA-256, empty label) of a 32-byte seed
 *   [2+L..end)    AES-256-CBC with PKCS#7 padding;
 *                 key = SHA-512(seed)[0..32), IV = SHA-512(seed)[32..48)
 *
 * The ID app wraps the seed with the service's encryption key, which only the
 * server holds. So only the key block -- the first 2+L bytes -- goes to
 * `openKeyBlock`, which answers the body's key and IV (48 bytes); the
 * encrypted body is never handed to it.
 *
 * Every other keyType or encryptType is refused by name: the request asked for
 * these, and an answer in another scheme is not one this app made.
 */
import {cbc} from '@noble/ciphers/aes';
import {AppError} from '../errors';

export const RSA_BLOCK_BYTES = 256;
/** The 2-byte length and the RSA block: all that leaves the phone. */
export const KEY_BLOCK_BYTES = 2 + RSA_BLOCK_BYTES;
/** The submission holds a few claims and possibly a photo; 4 MiB of ciphertext is far above that. */
export const MAX_SUBMISSION_BYTES = 4 * 1024 * 1024;

/** The schemes this app asks for, one row each. */
const KEY_TYPES = {3: 'RSA-OAEP-SHA256'} as const;
const ENCRYPT_TYPES = {2: {keyBytes: 32, ivBytes: 16}} as const;

/** Sends the key block (length + RSA block) to be opened; resolves with the body's key followed by its IV. */
export type OpenKeyBlock = (keyBlock: Uint8Array) => Promise<Uint8Array>;

function fail(detail: string): AppError {
  return new AppError('E6001', `submission: ${detail}`);
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = parseInt(hex[2 * i], 16);
    const lo = parseInt(hex[2 * i + 1], 16);
    out[i] = (hi << 4) | lo;
  }
  return out;
}

export async function openSubmissionData(
  data: unknown,
  keyType: unknown,
  encryptType: unknown,
  openKeyBlock: OpenKeyBlock,
): Promise<Uint8Array> {
  if (typeof keyType !== 'number' || !Object.prototype.hasOwnProperty.call(KEY_TYPES, keyType)) {
    throw fail(`keyType ${String(keyType)} is not one this app asked for. Known: ${Object.keys(KEY_TYPES).join(', ')}.`);
  }
  if (typeof encryptType !== 'number' || !Object.prototype.hasOwnProperty.call(ENCRYPT_TYPES, encryptType)) {
    throw fail(`encryptType ${String(encryptType)} is not one this app asked for. Known: ${Object.keys(ENCRYPT_TYPES).join(', ')}.`);
  }
  const scheme = ENCRYPT_TYPES[encryptType as keyof typeof ENCRYPT_TYPES];
  if (typeof data !== 'string' || data.length === 0) throw fail('data is missing');
  if (data.length > MAX_SUBMISSION_BYTES * 2) throw fail(`data is longer than ${MAX_SUBMISSION_BYTES} bytes`);
  if (data.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(data)) throw fail('data is not hex');

  const bytes = hexToBytes(data);
  if (bytes.length < 2) throw fail('data is too short');
  const blockLength = (bytes[0] << 8) | bytes[1];
  if (blockLength !== RSA_BLOCK_BYTES) throw fail(`the key block is ${blockLength} bytes, not ${RSA_BLOCK_BYTES}`);
  const body = bytes.subarray(2 + RSA_BLOCK_BYTES);
  if (bytes.length < 2 + RSA_BLOCK_BYTES || body.length === 0 || body.length % 16 !== 0) {
    throw fail(`the encrypted body is ${Math.max(0, bytes.length - 2 - RSA_BLOCK_BYTES)} bytes, not a whole number of AES blocks`);
  }

  let material: Uint8Array;
  try {
    material = await openKeyBlock(bytes.slice(0, KEY_BLOCK_BYTES));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw fail(`the key block did not open (${err instanceof Error ? err.message : String(err)})`);
  }
  const want = scheme.keyBytes + scheme.ivBytes;
  if (material.length !== want) {
    material.fill(0);
    throw fail(`the key block opened to ${material.length} bytes, not ${want}`);
  }
  const key = material.slice(0, scheme.keyBytes);
  const iv = material.slice(scheme.keyBytes, want);
  material.fill(0);
  try {
    return cbc(key, iv).decrypt(body);
  } catch {
    throw fail('the body did not decrypt (wrong key or damaged data)');
  } finally {
    key.fill(0);
    iv.fill(0);
  }
}
