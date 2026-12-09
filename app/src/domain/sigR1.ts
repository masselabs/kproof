/**
 * The signature format the mobile ID issuer puts in each credential's
 * `proof.signatureValue`: an EOSIO-style recoverable ECDSA signature over
 * P-256, read from the verifier library's EcSignature(String) / EosEcUtil:
 *
 *   "SIG_R1_" + Base58( data || RIPEMD-160(data || "R1")[0..4] )
 *   data = header (1 byte) || r (32) || s (32)
 *   header = 27 + 4 + recoveryId  (31..34: the "compressed key" form)
 *
 * The library refuses another prefix, a checksum mismatch, and a header
 * outside 31..34. So does this. `K1` (secp256k1) signatures exist in the
 * same family and are refused here: issuers sign with P-256.
 */
import {p256} from '@noble/curves/nist';
import {ripemd160} from '@noble/hashes/legacy';
import {decodeBase58, encodeBase58} from './base58';
import {concatBytes, utf8Encode} from './bytes';

export class SigR1Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SigR1Error';
  }
}

export interface SigR1 {
  recoveryId: 0 | 1 | 2 | 3;
  r: Uint8Array;
  s: Uint8Array;
}

const PREFIX = 'SIG_R1_';
const MAX_TEXT = 120;

/** Parses a SIG_R1_ signature. Throws SigR1Error naming what is wrong (never echoing the text). */
export function parseSigR1(text: unknown): SigR1 {
  if (typeof text !== 'string') throw new SigR1Error('the signature is not text');
  if (text.length > MAX_TEXT) throw new SigR1Error(`the signature is longer than ${MAX_TEXT} characters`);
  if (!text.startsWith(PREFIX)) throw new SigR1Error('the signature does not start with SIG_R1_');
  const raw = decodeBase58(text.slice(PREFIX.length));
  if (raw === null) throw new SigR1Error('the signature is not Base58');
  if (raw.length !== 69) throw new SigR1Error(`the signature is ${raw.length} bytes, not 65 and a 4-byte checksum`);
  const data = raw.subarray(0, 65);
  const check = ripemd160(concatBytes([data, utf8Encode('R1')])).subarray(0, 4);
  for (let i = 0; i < 4; i++) if (check[i] !== raw[65 + i]) throw new SigR1Error('the signature checksum does not match');
  const header = data[0];
  if (header < 31 || header > 34) throw new SigR1Error(`the signature header is ${header}, not 31..34`);
  return {recoveryId: (header - 31) as SigR1['recoveryId'], r: data.slice(1, 33), s: data.slice(33, 65)};
}

/** Encodes a signature in the issuer's format (tests, and the round-trip check). */
export function encodeSigR1(sig: SigR1): string {
  const data = concatBytes([Uint8Array.of(31 + sig.recoveryId), sig.r, sig.s]);
  const check = ripemd160(concatBytes([data, utf8Encode('R1')])).subarray(0, 4);
  return PREFIX + encodeBase58(concatBytes([data, check]));
}

/** The uncompressed SEC1 public key (65 bytes) that made `sig` over the 32-byte `digest`. Throws SigR1Error when none does. */
export function recoverP256(sig: SigR1, digest: Uint8Array): Uint8Array {
  if (digest.length !== 32) throw new SigR1Error('the digest is not 32 bytes');
  try {
    return p256.Signature.fromCompact(concatBytes([sig.r, sig.s])).addRecoveryBit(sig.recoveryId).recoverPublicKey(digest).toBytes(false);
  } catch {
    throw new SigR1Error('no public key recovers from this signature');
  }
}
