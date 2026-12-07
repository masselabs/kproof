/**
 * ES256 (ECDSA over P-256 with SHA-256) verification, for the statements the
 * KProof server signs. Hermes has no WebCrypto, so this is plain JavaScript.
 *
 * - The public key is a JWK (`kty: EC`, `crv: P-256`, `x`, `y` as 32-byte
 *   base64url); a key carrying a private part (`d`) is refused.
 * - The signature is the 64-byte `r || s` form (JOSE), base64url without
 *   padding. Both low-S and high-S are valid ECDSA and are accepted, as
 *   OpenSSL and Node produce either.
 */
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {concatBytes, decodeBase64Url} from './bytes';

/** A key or signature that cannot be used; the caller decides the error code. */
export class Es256Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Es256Error';
  }
}

const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;
const B64URL_64 = /^[A-Za-z0-9_-]{86}$/;

function own(obj: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/** The uncompressed SEC1 point (65 bytes) of a P-256 public JWK. Throws Es256Error on anything else. */
export function publicKeyFromJwk(jwk: unknown): Uint8Array {
  if (typeof jwk !== 'object' || jwk === null || Array.isArray(jwk)) throw new Es256Error('the key is not a JWK object');
  if (own(jwk, 'kty') !== 'EC') throw new Es256Error(`the key's kty is '${String(own(jwk, 'kty'))}', not EC`);
  if (own(jwk, 'crv') !== 'P-256') throw new Es256Error(`the key's crv is '${String(own(jwk, 'crv'))}', not P-256`);
  if (own(jwk, 'd') !== undefined) throw new Es256Error('the key carries a private part (d)');
  const x = own(jwk, 'x');
  const y = own(jwk, 'y');
  if (typeof x !== 'string' || !B64URL_32.test(x)) throw new Es256Error('the key\'s x is not 32 bytes of base64url');
  if (typeof y !== 'string' || !B64URL_32.test(y)) throw new Es256Error('the key\'s y is not 32 bytes of base64url');
  const point = concatBytes([Uint8Array.of(0x04), decodeBase64Url(x)!, decodeBase64Url(y)!]);
  try {
    p256.Point.fromHex(point).assertValidity();
  } catch {
    throw new Es256Error('the key is not a point on P-256');
  }
  return point;
}

/** True when `signature` (base64url r || s) is a valid ES256 signature over `message` by `publicKey`. */
export function verifyEs256(publicKey: Uint8Array, message: Uint8Array, signature: string): boolean {
  if (typeof signature !== 'string' || !B64URL_64.test(signature)) throw new Es256Error('the signature is not 64 bytes of base64url');
  const sig = decodeBase64Url(signature)!;
  return p256.verify(sig, sha256(message), publicKey, {prehash: false, lowS: false, format: 'compact'});
}
