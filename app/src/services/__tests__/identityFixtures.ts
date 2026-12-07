/**
 * Statements signed the way the KProof server signs them, by Node's own
 * crypto (OpenSSL), so the app's verifier is checked against an independent
 * implementation rather than against itself.
 */
import {canonicalStatement, type IdentityStatement} from '../../domain/identityStatement';
import {utf8Encode} from '../../domain/bytes';

interface NodeKey {
  export(o: {format: 'jwk'}): Record<string, string>;
}
interface NodeBuffer {
  toString(encoding: 'base64url'): string;
  length: number;
  [i: number]: number;
}
declare function require(id: 'crypto'): {
  generateKeyPairSync(type: 'ec', o: {namedCurve: 'P-256'}): {publicKey: NodeKey; privateKey: NodeKey};
  sign(alg: 'sha256', data: Uint8Array, key: {key: NodeKey; dsaEncoding: 'ieee-p1363'}): NodeBuffer;
};
const crypto = require('crypto');

export const SERVER_ORIGIN = 'https://stg-api.koreanproof.com';
export const SESSION_ID = '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b';
export const APP_TOKEN = 'A'.repeat(42) + 'Q';
export const MATERIAL = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
/** 2026-12-07T00:00:00.000Z */
export const NOW = Date.UTC(2026, 11, 7);

export function keyPair(keyId = 'identity-1') {
  const {publicKey, privateKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
  const jwk = publicKey.export({format: 'jwk'});
  return {
    keyId,
    entry: {keyId, alg: 'ES256', jwk},
    sign(bytes: Uint8Array): string {
      return crypto.sign('sha256', bytes, {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url');
    },
    signText(text: string): string {
      return crypto.sign('sha256', utf8Encode(text), {key: privateKey, dsaEncoding: 'ieee-p1363'}).toString('base64url');
    },
  };
}

export function statement(over: Partial<Record<keyof IdentityStatement, unknown>> = {}, keyId = 'identity-1'): IdentityStatement {
  return {
    v: 1,
    keyId,
    material: MATERIAL,
    name: '홍길동',
    birth: '19900101',
    nationality: 'LOCAL',
    issuedAt: new Date(NOW - 60_000).toISOString(),
    expiresAt: new Date(NOW + 24 * 3600_000).toISOString(),
    ...over,
  } as IdentityStatement;
}

/** The {statement, signature} body, signed over the canonical text by `key`. */
export function signedBody(key: ReturnType<typeof keyPair>, st: IdentityStatement) {
  return {statement: st, signature: key.signText(canonicalStatement(st))};
}
