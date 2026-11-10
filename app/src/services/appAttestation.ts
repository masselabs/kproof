/**
 * App attestation for the mobile ID import: evidence, made by the phone's
 * hardware, that this session is started by the unmodified KProof app on a
 * real device. The server checks it; the app only produces it.
 *
 * Every attestation is bound to one session:
 *
 *   bind = SHA-256( challenge (32 bytes)
 *                 ‖ SHA-256(the session public key's SubjectPublicKeyInfo DER)
 *                 ‖ UTF-8(svcCode) )
 *
 * so it cannot be lifted onto a session started with another key.
 *
 * iOS: one attested key per install. Once: challenge -> generateKey ->
 * attestKey(SHA-256(challenge)) -> POST /sp/v1/attestations/ios; the key id is
 * kept. Per session: challenge -> generateAssertion(keyId, bind).
 * Android: per session: challenge -> a new hardware key whose attestation
 * certificate carries bind -> its certificate chain; the key is deleted by
 * the native module.
 *
 * Policy: an attestation that cannot be produced (unsupported device,
 * simulator, no network, a refused registration) never stops the import here.
 * The session is sent without one and a reason code is logged; whether the
 * server accepts that is the server's decision, answered with a 403 that
 * idImport.ts shows as E6011. No key id, challenge, assertion or certificate
 * is ever logged.
 *
 * Storage holds the key id only, in app storage that is deleted with the app,
 * like the hardware key it names: the keychain would survive a reinstall and
 * hand back an id whose key no longer exists. A restored backup can still
 * bring back a stale id; generateAssertion then fails with "invalid key" and
 * the key is registered again, once.
 */
import {sha256} from '@noble/hashes/sha2';
import {AppError} from '../errors';
import {concatBytes, decodeBase64, encodeBase64, utf8Encode} from '../domain/bytes';

export const CHALLENGE_BYTES = 32;
export const MAX_CHAIN_CERTIFICATES = 10;
const STORAGE_PREFIX = 'kproof.appAttestation.ios.v1:';

export type SessionAttestation =
  | {platform: 'ios'; keyId: string; assertion: string; challenge: string}
  | {platform: 'android'; certificateChain: string[]; challenge: string};

/** POST to the import's server; network failures throw, as in idImport.ts. */
export type SpPost = (path: string, body: object) => Promise<{status: number; json: Record<string, unknown>}>;

export interface AttestationPort {
  /** An attestation bound to this session, or null (reason logged) when this device cannot produce one now. */
  forSession(input: {publicKeySpki: Uint8Array; svcCode: string; post: SpPost; signal: AbortSignal}): Promise<SessionAttestation | null>;
  /** The server refused the attestation: drop any per-install registration so the next forSession registers again. */
  forgetRegistration(): Promise<void>;
}

export interface IosIntegrityNative {
  isSupported(): Promise<boolean>;
  generateKey(): Promise<string>;
  /** base64 attestation object */
  attestKey(keyId: string, clientDataHashBase64: string): Promise<string>;
  /** base64 assertion object */
  generateAssertion(keyId: string, clientDataHashBase64: string): Promise<string>;
}

export interface AndroidIntegrityNative {
  /** A fresh hardware key whose attestation carries the challenge; its chain (base64 DER, leaf first). The key is deleted before this resolves. */
  attestedKeyChain(challengeBase64: string): Promise<{chain: string[]; strongBox: boolean}>;
}

export interface AttestationStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** The native rejection codes the policy tells apart (native/kproof-native). */
export const NATIVE_CODE = Object.freeze({
  unsupported: 'INTEGRITY_UNSUPPORTED',
  invalidKey: 'INTEGRITY_INVALID_KEY',
  serverUnavailable: 'INTEGRITY_SERVER_UNAVAILABLE',
});

/** Why no attestation was sent. Logged as the code alone. */
export type SkipReason =
  | 'unsupported'
  | 'challenge_unavailable'
  | 'challenge_malformed'
  | 'key_generation_failed'
  | 'key_attestation_unavailable'
  | 'key_attestation_failed'
  | 'registration_unavailable'
  | 'registration_refused'
  | 'assertion_failed'
  | 'chain_failed'
  | 'chain_malformed'
  | 'storage_failed';

class Skip extends Error {
  constructor(readonly reason: SkipReason) {
    super(reason);
    this.name = 'AttestationSkip';
  }
}

/** The value every attestation of a session is bound to. Byte-exact with the server. */
export function sessionBind(challenge: Uint8Array, publicKeySpki: Uint8Array, svcCode: string): Uint8Array {
  if (challenge.length !== CHALLENGE_BYTES) throw new Error(`the attestation challenge must be ${CHALLENGE_BYTES} bytes, not ${challenge.length}`);
  return sha256(concatBytes([challenge, sha256(publicKeySpki), utf8Encode(svcCode)]));
}

export function nativeCodeOf(err: unknown): string | null {
  const code = err && typeof err === 'object' ? (err as {code?: unknown}).code : undefined;
  return typeof code === 'string' ? code : null;
}

interface Challenge {
  bytes: Uint8Array;
  base64: string;
}

async function fetchChallenge(post: SpPost, signal: AbortSignal): Promise<Challenge> {
  let res: {status: number; json: Record<string, unknown>};
  try {
    res = await post('/sp/v1/attestations/challenge', {});
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Skip('challenge_unavailable');
  }
  if (res.status !== 201) throw new Skip('challenge_unavailable');
  const text = res.json.challenge;
  const bytes = typeof text === 'string' ? decodeBase64(text) : null;
  if (bytes === null || bytes.length !== CHALLENGE_BYTES) throw new Skip('challenge_malformed');
  return {bytes, base64: text as string};
}

interface StoredKey {
  keyId: string;
  /** false: generated, not yet accepted by the server (kept only across an unreachable attestation service). */
  registered: boolean;
}

export interface AttestationDeps {
  platform: 'ios' | 'android';
  /** The server the registration belongs to: a key registered with one server is unknown to another. */
  serverOrigin: string;
  ios?: IosIntegrityNative;
  android?: AndroidIntegrityNative;
  storage: AttestationStorage;
  log(message: string): void;
}

export function createAttestation(deps: AttestationDeps): AttestationPort {
  const storageKey = `${STORAGE_PREFIX}${deps.serverOrigin}`;

  async function readStored(): Promise<StoredKey | null> {
    let raw: string | null;
    try {
      raw = await deps.storage.getItem(storageKey);
    } catch {
      throw new Skip('storage_failed');
    }
    if (raw === null) return null;
    try {
      const v = JSON.parse(raw) as Partial<StoredKey> | null;
      if (v && typeof v.keyId === 'string' && v.keyId !== '' && typeof v.registered === 'boolean') return {keyId: v.keyId, registered: v.registered};
    } catch {
      // Unreadable is replaced below, like a missing record.
    }
    deps.log('app attestation: the stored key record is unreadable; registering again');
    await forget();
    return null;
  }

  async function save(record: StoredKey): Promise<void> {
    try {
      await deps.storage.setItem(storageKey, JSON.stringify(record));
    } catch {
      throw new Skip('storage_failed');
    }
  }

  async function forget(): Promise<void> {
    try {
      await deps.storage.removeItem(storageKey);
    } catch {
      // A record that cannot be removed is overwritten by the next registration.
      deps.log('app attestation: removing the stored key record failed');
    }
  }

  function iosNative(): IosIntegrityNative {
    if (!deps.ios) throw new Error('the iOS app attestation module is not wired');
    return deps.ios;
  }

  function androidNative(): AndroidIntegrityNative {
    if (!deps.android) throw new Error('the Android app attestation module is not wired');
    return deps.android;
  }

  /** Generate (or reuse a pending) key, attest it to a fresh challenge, register it. */
  async function register(post: SpPost, signal: AbortSignal): Promise<string> {
    const native = iosNative();
    const pending = await readStored();
    let keyId: string;
    if (pending && !pending.registered) {
      keyId = pending.keyId;
    } else {
      try {
        keyId = await native.generateKey();
      } catch (err) {
        throw new Skip(nativeCodeOf(err) === NATIVE_CODE.unsupported ? 'unsupported' : 'key_generation_failed');
      }
      if (typeof keyId !== 'string' || keyId === '') throw new Skip('key_generation_failed');
      // Recorded at once: the key id cannot be recovered later.
      await save({keyId, registered: false});
    }
    const challenge = await fetchChallenge(post, signal);
    let attestation: string;
    try {
      attestation = await native.attestKey(keyId, encodeBase64(sha256(challenge.bytes)));
    } catch (err) {
      const code = nativeCodeOf(err);
      // The attestation service could not be reached: the same key is attested on a later import.
      if (code === NATIVE_CODE.serverUnavailable) throw new Skip('key_attestation_unavailable');
      await forget();
      throw new Skip(code === NATIVE_CODE.unsupported ? 'unsupported' : 'key_attestation_failed');
    }
    let res: {status: number; json: Record<string, unknown>};
    try {
      res = await post('/sp/v1/attestations/ios', {keyId, attestation, challenge: challenge.base64});
    } catch (err) {
      if (signal.aborted) throw err;
      // An attested key cannot be attested again; a new key is made next time.
      await forget();
      throw new Skip('registration_unavailable');
    }
    if (res.status !== 201 || res.json.keyId !== keyId) {
      await forget();
      deps.log(`app attestation: registration answered HTTP ${res.status} (${String(res.json.reason)})`);
      throw new Skip('registration_refused');
    }
    await save({keyId, registered: true});
    deps.log('app attestation: this install is registered');
    return keyId;
  }

  async function iosForSession(publicKeySpki: Uint8Array, svcCode: string, post: SpPost, signal: AbortSignal): Promise<SessionAttestation> {
    const native = iosNative();
    let supported: boolean;
    try {
      supported = await native.isSupported();
    } catch {
      supported = false;
    }
    if (supported !== true) throw new Skip('unsupported');

    const stored = await readStored();
    let keyId = stored && stored.registered ? stored.keyId : null;
    // At most one fresh registration per session: a stored key the device lost is replaced once, never in a loop.
    let registeredNow = false;
    for (;;) {
      if (keyId === null) {
        keyId = await register(post, signal);
        registeredNow = true;
      }
      const challenge = await fetchChallenge(post, signal);
      const bind = sessionBind(challenge.bytes, publicKeySpki, svcCode);
      try {
        const assertion = await native.generateAssertion(keyId, encodeBase64(bind));
        if (typeof assertion !== 'string' || decodeBase64(assertion) === null || assertion === '') throw new Skip('assertion_failed');
        return {platform: 'ios', keyId, assertion, challenge: challenge.base64};
      } catch (err) {
        if (err instanceof Skip) throw err;
        if (nativeCodeOf(err) === NATIVE_CODE.invalidKey && !registeredNow) {
          deps.log('app attestation: the stored key is gone from this device; registering again');
          await forget();
          keyId = null;
          continue;
        }
        if (nativeCodeOf(err) === NATIVE_CODE.invalidKey) await forget();
        throw new Skip('assertion_failed');
      }
    }
  }

  async function androidForSession(publicKeySpki: Uint8Array, svcCode: string, post: SpPost, signal: AbortSignal): Promise<SessionAttestation> {
    const challenge = await fetchChallenge(post, signal);
    const bind = sessionBind(challenge.bytes, publicKeySpki, svcCode);
    let out: {chain: unknown; strongBox: unknown};
    try {
      out = await androidNative().attestedKeyChain(encodeBase64(bind));
    } catch {
      throw new Skip('chain_failed');
    }
    const chain = out && Array.isArray(out.chain) ? (out.chain as unknown[]) : null;
    if (
      chain === null ||
      chain.length < 2 ||
      chain.length > MAX_CHAIN_CERTIFICATES ||
      !chain.every((c) => typeof c === 'string' && c !== '' && decodeBase64(c) !== null)
    ) {
      throw new Skip('chain_malformed');
    }
    deps.log(`app attestation: ${chain.length} certificates from the ${out.strongBox === true ? 'secure element' : 'trusted environment'}`);
    return {platform: 'android', certificateChain: chain as string[], challenge: challenge.base64};
  }

  const BY_PLATFORM = {ios: iosForSession, android: androidForSession} as const;

  return {
    async forSession({publicKeySpki, svcCode, post, signal}) {
      const produce = Object.prototype.hasOwnProperty.call(BY_PLATFORM, deps.platform) ? BY_PLATFORM[deps.platform] : undefined;
      if (!produce) throw new Error(`No app attestation for platform '${String(deps.platform)}'. Known: ${Object.keys(BY_PLATFORM).join(', ')}.`);
      try {
        return await produce(publicKeySpki, svcCode, post, signal);
      } catch (err) {
        if (signal.aborted) throw new AppError('E6003', 'import cancelled by the person');
        if (err instanceof Skip) {
          deps.log(`app attestation: none sent (${err.reason})`);
        } else {
          // The error's name only: a message could carry a value.
          deps.log(`app attestation: none sent (unexpected, ${err instanceof Error ? err.name : typeof err})`);
        }
        return null;
      }
    },
    async forgetRegistration() {
      if (deps.platform === 'ios') await forget();
    },
  };
}
