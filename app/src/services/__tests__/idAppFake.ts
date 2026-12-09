/// <reference types="node" />
/**
 * Test doubles for the mobile ID import: a session key backed by node's
 * crypto, a KProof server, and a mobile ID app that encrypts its answer with
 * the measured layout (the vectors test shows this layout is the verifier
 * library's own; here it lets every branch of the flow run without a phone).
 *
 * Like the real mobile ID app (measured 2026-11-10 on the test bed), the fake
 * one encrypts to the SERVICE's encryption key, not to the key in the signed
 * request; the fake server holds that key, opens the key block with it and
 * wraps the body's key and IV to the session key the session was started with.
 */
import {constants, createCipheriv, createHash, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, type KeyObject} from 'crypto';
import {decodeBase58, encodeBase58} from '../../domain/base58';
import type {IdAppOutcome, IdAppPort, SessionKeyPort} from '../idImport';
import type {AttestationPort} from '../appAttestation';
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {CANDIDATES, type CandidateName} from '../../domain/issuerSignature';
import {encodeSigR1} from '../../domain/sigR1';
import {toHex, utf8Encode} from '../../domain/bytes';

/** A device that can make no app attestation: sessions go without one. */
export const NO_ATTESTATION: AttestationPort = {forSession: async () => null, forgetRegistration: async () => undefined};

export const NONCE = 'ab'.repeat(32);
export const TRX = '20261106133000123ABCDEF01';
export const HOLDER = 'did:kr:mobileid:TestHolderOnly';
/** The issuer: a throwaway P-256 key, whose DID document the fake server serves. */
export const ISSUER_DID = 'did:kr:mobileid:TestGovKeyAbcd1234xyz';
export const ISSUER_SECRET = p256.utils.randomPrivateKey();
export const ISSUER_PUBLIC_HEX = toHex(p256.getPublicKey(ISSUER_SECRET, false));
export const ISSUER_KEYS_ANSWER = {
  did: ISSUER_DID,
  format: 'v2',
  keys: [{id: `${ISSUER_DID}#iss.1`, type: 'Secp256r1VerificationKey2018', curve: 'P-256', status: 'valid', publicKey: ISSUER_PUBLIC_HEX}],
};

/** A SIG_R1 signature by `secret` over a serialisation of the entry (the verifier library's, unless told otherwise). */
export function signEntry(entry: Record<string, unknown>, secret: Uint8Array = ISSUER_SECRET, candidate: CandidateName = 'sdk'): string {
  const sig = p256.sign(sha256(utf8Encode(CANDIDATES[candidate](entry))), secret, {prehash: false});
  const rs = sig.toCompactRawBytes();
  return encodeSigR1({recoveryId: sig.recovery as 0 | 1 | 2 | 3, r: rs.slice(0, 32), s: rs.slice(32)});
}
/** The service's encryption key (the DID document's keyAgreement key); only the server has the private half. */
export const SP_KEY = generateKeyPairSync('rsa', {modulusLength: 2048});
const SP_SPKI = new Uint8Array(SP_KEY.publicKey.export({type: 'spki', format: 'der'}));

export class FakeSessionKey implements SessionKeyPort {
  keys = new Map<string, KeyObject>();
  generated = 0;
  discarded: string[] = [];
  failDiscard = false;
  async generate() {
    const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
    const handle = `h${++this.generated}`;
    this.keys.set(handle, privateKey);
    return {handle, publicKeySpki: new Uint8Array(publicKey.export({type: 'spki', format: 'der'}))};
  }
  async unwrap(handle: string, block: Uint8Array) {
    const k = this.keys.get(handle);
    if (!k) throw new Error('no key');
    return new Uint8Array(privateDecrypt({key: k, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, Buffer.from(block)));
  }
  async discard(handle: string) {
    this.discarded.push(handle);
    this.keys.delete(handle);
    if (this.failDiscard) throw new Error('native discard failed');
  }
}

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

/** The layout: [len(2)][RSA-OAEP-SHA256(seed)][AES-256-CBC(SHA-512(seed))] as hex. */
export function encryptTo(spki: Uint8Array, plaintext: string): string {
  const pub = createPublicKey({key: Buffer.from(spki), format: 'der', type: 'spki'});
  const seed = randomBytes(32);
  const block = publicEncrypt({key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, seed);
  const h = createHash('sha512').update(seed).digest();
  const c = createCipheriv('aes-256-cbc', h.subarray(0, 32), h.subarray(32, 48));
  const body = Buffer.concat([c.update(Buffer.from(plaintext, 'utf8')), c.final()]);
  const len = Buffer.from([block.length >> 8, block.length & 0xff]);
  return Buffer.concat([len, block, body]).toString('hex');
}

export interface Credential {
  id: string;
  code: string;
  claims: Record<string, string>;
  holder?: string;
}

export const IDENTITY: Credential = {
  id: 'a1b2c3d4-0000-4000-8000-0000000000a1',
  code: 'identitycard',
  claims: {name: '홍길동', birth: '19900101', address: '서울특별시 종로구 세종대로 1', ihidnum: '9001011234567', dlphotoimage: 'iVBORw0KGgo='},
};

/**
 * Like the real mobile ID app (measured 2026-11-10 on the test bed), each claim
 * is its own entry: the credential's id, issuer and dates, one claim, and that
 * claim's own signature. `whole` puts every claim of a credential in one entry.
 */
export function presentation(creds: Credential[], signedNonce = NONCE, whole = false, sign: (entry: Record<string, unknown>) => string = (e) => signEntry(e)): string {
  const entry = (c: Credential, claims: Array<[string, string]>) => {
    const e: Record<string, unknown> = {
      id: c.id,
      assertion: {code: c.code},
      credentialSubject: {id: c.holder ?? HOLDER, privacy: claims.map(([type, value]) => ({type, value}))},
      issuer: {id: ISSUER_DID},
      issuanceDate: '2026-01-01T00:00:00',
      expirationDate: '2036-01-01T00:00:00',
    };
    return {...e, proof: {type: 'Secp256r1VerificationKey2018', signatureValue: sign(e)}};
  };
  return JSON.stringify({
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    type: ['VerifiablePresentation'],
    verifiableCredential: creds.flatMap((c) => {
      const claims = Object.entries(c.claims);
      return whole ? [entry(c, claims)] : claims.map((claim) => entry(c, [claim]));
    }),
    proof: {creator: `${HOLDER}#PIN1`, nonce: signedNonce, signatureValue: 'x', type: 'Secp256r1VerificationKey2018'},
  });
}

export interface ServerScript {
  /** Answers for the first sessions calls, in order; later calls get the normal answer. */
  sessionAnswers?: Array<{status: number; body: Record<string, unknown>}>;
  sessionStatus?: number;
  sessionBody?: Record<string, unknown>;
  /** Replace the key the server puts in the signed request (a server that is not honest). */
  swapKey?: boolean;
  profileNonce?: string;
  /** Replace the service code the server signs the request for (a server that signed another code). */
  profileSvcCode?: string;
  revocationStatus?: number;
  revocation?: Record<string, unknown>;
  keyBlockStatus?: number;
  /** Replace the key-blocks answer body. */
  keyBlockBody?: Record<string, unknown>;
  /** Wrap the key and IV to some other key than the session's (a server that is not honest). */
  keyBlockWrongKey?: boolean;
  throwOn?: 'sessions' | 'keyblocks' | 'revocation';
  /** The first N key-blocks calls fail with a network error before reaching the server. */
  dropKeyBlocks?: number;
  /** The issuer-keys answer (default: the fake issuer's key), or 'throw' for a network error on every try. */
  issuerKeys?: {status: number; body: unknown} | 'throw';
}

/** A KProof server: records every request body. */
export function fakeServer(script: ServerScript = {}) {
  const calls: Array<{path: string; body: Record<string, unknown>}> = [];
  const sessionKeys = new Map<string, Buffer>();
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = url.replace('https://server.test', '');
    if (path.startsWith('/sp/v1/issuer-keys?')) {
      calls.push({path, body: {}});
      if (init.method !== 'GET' || init.body !== undefined) throw new Error('issuer-keys is a GET with no body');
      if (script.issuerKeys === 'throw') throw new TypeError('Network request failed');
      const a = script.issuerKeys ?? {status: 200, body: ISSUER_KEYS_ANSWER};
      return {status: a.status, json: async () => a.body} as unknown as Response;
    }
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({path, body});
    if (path === '/sp/v1/sessions') {
      if (script.throwOn === 'sessions') throw new TypeError('Network request failed');
      const scripted = script.sessionAnswers?.shift();
      if (scripted) return {status: scripted.status, json: async () => scripted.body} as unknown as Response;
      const spki = Buffer.from(String(body.publicKey), 'base64');
      sessionKeys.set(TRX, spki);
      const key = script.swapKey ? generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}) : spki;
      const profile = {profile: {publicKey: encodeBase58(new Uint8Array(key)), nonce: script.profileNonce ?? NONCE, svcCode: script.profileSvcCode ?? body.svcCode, encryptType: 2, keyType: 3}, proof: {signatureValue: 'x'}};
      const m200 = {type: 'mip', cmd: '200', trxcode: TRX, mode: 'indirect', profile: b64url(JSON.stringify(profile)), image: 'https://server.test/mip/bi.png', ci: false, telno: false, host: 'https://server.test'};
      const answer = script.sessionBody ?? {trxcode: TRX, nonce: NONCE, m200: b64url(JSON.stringify(m200)), expiresAt: 'x'};
      return {status: script.sessionStatus ?? 201, json: async () => answer} as unknown as Response;
    }
    if (path === '/sp/v1/key-blocks') {
      if (script.throwOn === 'keyblocks') throw new TypeError('Network request failed');
      if (script.dropKeyBlocks && script.dropKeyBlocks > 0) {
        script.dropKeyBlocks--;
        throw new TypeError('Network request failed');
      }
      if (script.keyBlockStatus !== undefined || script.keyBlockBody) {
        return {status: script.keyBlockStatus ?? 200, json: async () => script.keyBlockBody ?? {reason: 'scripted'}} as unknown as Response;
      }
      const kb = Buffer.from(String(body.keyBlock), 'base64');
      const sessionSpki = sessionKeys.get(String(body.trxcode));
      if (!sessionSpki) return {status: 404, json: async () => ({reason: 'unknown_session'})} as unknown as Response;
      let seed: Buffer;
      try {
        if (kb.length !== 258 || kb.readUInt16BE(0) !== 256) throw new Error('shape');
        seed = privateDecrypt({key: SP_KEY.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, kb.subarray(2));
      } catch {
        return {status: 422, json: async () => ({reason: 'key_block_rejected'})} as unknown as Response;
      }
      const material = createHash('sha512').update(seed).digest().subarray(0, 48);
      const to = script.keyBlockWrongKey ? generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey : createPublicKey({key: sessionSpki, format: 'der', type: 'spki'});
      const wrapped = publicEncrypt({key: to, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, material).toString('base64');
      return {status: 200, json: async () => ({wrapped})} as unknown as Response;
    }
    if (path === '/sp/v1/revocation-checks') {
      if (script.throwOn === 'revocation') throw new TypeError('Network request failed');
      const ids = body.vcIds as string[];
      const answer = script.revocation ?? {accepted: true, vcs: ids.map(() => ({status: 'ACTIVE', accepted: true}))};
      return {status: script.revocationStatus ?? 200, json: async () => answer} as unknown as Response;
    }
    throw new Error(`unexpected ${path}`);
  }) as unknown as typeof fetch;
  return {fetch: fetchImpl, calls};
}

export interface IdAppScript {
  outcome?: IdAppOutcome;
  /** Build the M400 from the key in the request. */
  credentials?: Credential[];
  signedNonce?: string;
  m400?: (m: Record<string, unknown>) => Record<string, unknown>;
  base64?: boolean;
  never?: boolean;
  /** Encrypt to this key instead of the service's (an answer meant for someone else). */
  encryptTo?: Uint8Array;
  /** One entry per credential instead of one per claim. */
  whole?: boolean;
  /** Sign each entry with this instead of the issuer's key over the library's serialisation. */
  sign?: (entry: Record<string, unknown>) => string;
  /** Edit the decrypted presentation before it is encrypted. */
  editPresentation?: (p: Record<string, unknown>) => Record<string, unknown>;
}

/** A mobile ID app: reads the key from the signed request it is handed and answers with an encrypted submission. */
export function fakeIdApp(script: IdAppScript = {}): IdAppPort & {launched: string[]} {
  const launched: string[] = [];
  return {
    launched,
    async launch(m200) {
      launched.push(m200);
      if (script.never) return new Promise<IdAppOutcome>(() => undefined);
      if (script.outcome) return script.outcome;
      const request = JSON.parse(Buffer.from(m200, 'base64url').toString('utf8'));
      const profile = JSON.parse(Buffer.from(request.profile, 'base64url').toString('utf8'));
      // The request's key is read (and must be there) but, like the real app, not used to encrypt.
      if (decodeBase58(profile.profile.publicKey) === null) throw new Error('the signed request carries no key');
      let vpText = presentation(script.credentials ?? [IDENTITY], script.signedNonce, script.whole, script.sign);
      if (script.editPresentation) vpText = JSON.stringify(script.editPresentation(JSON.parse(vpText)));
      const data = encryptTo(script.encryptTo ?? SP_SPKI, vpText);
      let m400: Record<string, unknown> = {
        type: 'mip', version: '1.0.0', cmd: '400', request: 'presentation', trxcode: request.trxcode,
        vp: {presentType: 1, encryptType: 2, keyType: 3, authType: ['PIN'], did: HOLDER, nonce: profile.profile.nonce, type: 'VERIFY', data},
      };
      if (script.m400) m400 = script.m400(m400);
      const text = JSON.stringify(m400);
      return {kind: 'returned', success: true, data: script.base64 ? b64url(text) : text};
    },
  };
}
