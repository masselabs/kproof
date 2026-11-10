/* eslint-disable no-bitwise -- base58 is bit arithmetic on BigInt */
/**
 * Base58 (Bitcoin alphabet), the encoding the mobile ID profile uses for its
 * public key. BigInt arithmetic; Hermes and node both have BigInt.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function encodeBase58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  return '1'.repeat(zeros) + out;
}

/** Null on a character outside the alphabet. */
export function decodeBase58(input: string): Uint8Array | null {
  let zeros = 0;
  while (zeros < input.length && input[zeros] === '1') zeros++;
  let n = 0n;
  for (const ch of input) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const body: number[] = [];
  while (n > 0n) {
    body.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
