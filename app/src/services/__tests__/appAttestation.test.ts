/// <reference types="node" />
/**
 * The app attestation policy (appAttestation.ts) with fake native modules and
 * a fake server. The bound value is checked against node's own SHA-256 and
 * against vectors computed outside the app (Python hashlib, 2026-11-10).
 */
import {createHash, randomBytes} from 'crypto';
import {AppError} from '../../errors';
import {
  createAttestation,
  sessionBind,
  type AndroidIntegrityNative,
  type AttestationStorage,
  type IosIntegrityNative,
  type SpPost,
} from '../appAttestation';

const b64 = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64');
const sha = (b: Buffer) => createHash('sha256').update(b).digest();
const SPKI = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004' + '11'.repeat(64), 'hex');
const SVC = 'kproof.1';
const ORIGIN = 'https://server.test';

class MemoryStorage implements AttestationStorage {
  map = new Map<string, string>();
  failGet = false;
  failSet = false;
  async getItem(k: string) {
    if (this.failGet) throw new Error('storage down');
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  async setItem(k: string, v: string) {
    if (this.failSet) throw new Error('storage down');
    this.map.set(k, v);
  }
  async removeItem(k: string) {
    this.map.delete(k);
  }
}

function nativeError(code: string) {
  return Object.assign(new Error(`native ${code}`), {code});
}

interface IosScript {
  supported?: boolean | 'throw';
  generateFails?: string;
  attestFails?: string[];
  /** Each entry fails one generateAssertion call, in order. */
  assertFails?: string[];
  assertion?: string;
}

/** Key ids are unique across fakes, as on a device where a new key never repeats an old id. */
let keyCounter = 0;

function fakeIos(script: IosScript = {}) {
  const calls: Array<{fn: string; keyId?: string; hash?: string}> = [];
  const attestFails = [...(script.attestFails ?? [])];
  const assertFails = [...(script.assertFails ?? [])];
  const native: IosIntegrityNative = {
    async isSupported() {
      calls.push({fn: 'isSupported'});
      if (script.supported === 'throw') throw new Error('no module');
      return script.supported ?? true;
    },
    async generateKey() {
      calls.push({fn: 'generateKey'});
      if (script.generateFails) throw nativeError(script.generateFails);
      return b64(Buffer.from(`key-${++keyCounter}`.padEnd(32, '.')));
    },
    async attestKey(keyId, hash) {
      calls.push({fn: 'attestKey', keyId, hash});
      const f = attestFails.shift();
      if (f) throw nativeError(f);
      return b64(Buffer.from(`ATTESTATION:${keyId}`));
    },
    async generateAssertion(keyId, hash) {
      calls.push({fn: 'generateAssertion', keyId, hash});
      const f = assertFails.shift();
      if (f) throw nativeError(f);
      return script.assertion ?? b64(Buffer.from(`ASSERTION:${keyId}`));
    },
  };
  return {native, calls};
}

interface ServerScript {
  challengeStatus?: number;
  challenge?: (n: number) => unknown;
  challengeThrows?: boolean;
  registerStatus?: number;
  registerKeyId?: string;
  registerThrows?: boolean;
}

function fakeServer(script: ServerScript = {}) {
  const calls: Array<{path: string; body: Record<string, unknown>}> = [];
  const issued: Buffer[] = [];
  const post: SpPost = async (path, body) => {
    calls.push({path, body: body as Record<string, unknown>});
    if (path === '/sp/v1/attestations/challenge') {
      if (script.challengeThrows) throw new AppError('E6001', `${path}: network error (TypeError, 1 tries)`);
      const c = randomBytes(32);
      issued.push(c);
      const challenge = script.challenge ? script.challenge(issued.length) : b64(c);
      return {status: script.challengeStatus ?? 201, json: {challenge, expiresAt: 'x'}};
    }
    if (path === '/sp/v1/attestations/ios') {
      if (script.registerThrows) throw new AppError('E6001', `${path}: network error (TypeError, 1 tries)`);
      const status = script.registerStatus ?? 201;
      const json = status === 201 ? {keyId: script.registerKeyId ?? (body as {keyId: string}).keyId} : {reason: 'attestation_failed'};
      return {status, json};
    }
    throw new Error(`unexpected ${path}`);
  };
  return {post, calls, issued};
}

function setupIos(ios: IosScript = {}, server: ServerScript = {}, storage = new MemoryStorage()) {
  const nat = fakeIos(ios);
  const srv = fakeServer(server);
  const logs: string[] = [];
  const port = createAttestation({platform: 'ios', serverOrigin: ORIGIN, ios: nat.native, storage, log: (m) => logs.push(m)});
  const run = (signal = new AbortController().signal) => port.forSession({publicKeySpki: new Uint8Array(SPKI), svcCode: SVC, post: srv.post, signal});
  return {port, run, nat, srv, logs, storage};
}

const KEY = `kproof.appAttestation.ios.v1:${ORIGIN}`;

describe('the bound value', () => {
  it('is SHA-256(challenge ‖ SHA-256(SPKI DER) ‖ UTF-8(svcCode)), byte for byte with node', () => {
    for (let i = 0; i < 20; i++) {
      const c = randomBytes(32);
      const spki = randomBytes(1 + (i * 37) % 600);
      const svc = ['kproof.1', '서비스', 'a😀b', '', '%_\\', "<b>' OR 1=1"][i % 6];
      const expected = sha(Buffer.concat([c, sha(spki), Buffer.from(svc, 'utf8')]));
      expect(Buffer.from(sessionBind(new Uint8Array(c), new Uint8Array(spki), svc)).toString('hex')).toBe(expected.toString('hex'));
    }
  });

  it('matches vectors computed outside the app', () => {
    const c = new Uint8Array(Array.from({length: 32}, (_, i) => i));
    expect(Buffer.from(sessionBind(c, new Uint8Array(SPKI), 'kproof.1')).toString('hex')).toBe('3416753fe9e5738de5113c48f9a89795c5e42b66cb1221f9546b76d18c9b5849');
    expect(Buffer.from(sessionBind(c, new Uint8Array(SPKI), '서비스.한글')).toString('hex')).toBe('d0bb52b6c44d832849c71352d2da318f32ca0ae5fe5d18df4dad55f18b11040e');
  });

  it.each([0, 1, 31, 33, 64])('a challenge of %i bytes is refused', (n) => {
    expect(() => sessionBind(new Uint8Array(n), new Uint8Array(SPKI), SVC)).toThrow(/32 bytes/);
  });

  it('a different key or service code gives a different value', () => {
    const c = new Uint8Array(32);
    const a = Buffer.from(sessionBind(c, new Uint8Array(SPKI), SVC)).toString('hex');
    const other = Buffer.from(SPKI);
    other[other.length - 1] = (other[other.length - 1] + 1) % 256;
    expect(Buffer.from(sessionBind(c, new Uint8Array(other), SVC)).toString('hex')).not.toBe(a);
    expect(Buffer.from(sessionBind(c, new Uint8Array(SPKI), 'kproof.2')).toString('hex')).not.toBe(a);
  });
});

describe('iOS', () => {
  it('first import: registers once (attestKey over SHA-256 of its own challenge), then asserts over the bound value of a second challenge', async () => {
    const {run, nat, srv, storage, logs} = setupIos();
    const out = await run();
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/attestations/challenge', '/sp/v1/attestations/ios', '/sp/v1/attestations/challenge']);
    const [regChallenge, sessionChallenge] = srv.issued;
    const attest = nat.calls.find((c) => c.fn === 'attestKey')!;
    expect(attest.hash).toBe(b64(sha(regChallenge)));
    expect(srv.calls[1].body).toEqual({keyId: attest.keyId, attestation: b64(Buffer.from(`ATTESTATION:${attest.keyId}`)), challenge: b64(regChallenge)});
    const assertion = nat.calls.find((c) => c.fn === 'generateAssertion')!;
    expect(assertion.keyId).toBe(attest.keyId);
    expect(assertion.hash).toBe(b64(sha(Buffer.concat([sessionChallenge, sha(SPKI), Buffer.from(SVC)]))));
    expect(out).toEqual({platform: 'ios', keyId: attest.keyId, assertion: b64(Buffer.from(`ASSERTION:${attest.keyId}`)), challenge: b64(sessionChallenge)});
    expect(JSON.parse(storage.map.get(KEY)!)).toEqual({keyId: attest.keyId, registered: true});
    const logged = logs.join('\n');
    for (const v of [attest.keyId!, b64(regChallenge), b64(sessionChallenge), out!.platform === 'ios' ? out!.assertion : '']) expect(logged).not.toContain(v);
  });

  it('later imports reuse the registered key: no generateKey, no registration', async () => {
    const storage = new MemoryStorage();
    await setupIos({}, {}, storage).run();
    const second = setupIos({}, {}, storage);
    const out = await second.run();
    expect(out?.platform).toBe('ios');
    expect(second.nat.calls.map((c) => c.fn)).toEqual(['isSupported', 'generateAssertion']);
    expect(second.srv.calls.map((c) => c.path)).toEqual(['/sp/v1/attestations/challenge']);
  });

  it('a registration belongs to one server: another origin registers again', async () => {
    const storage = new MemoryStorage();
    await setupIos({}, {}, storage).run();
    storage.map.set(`kproof.appAttestation.ios.v1:https://other.test`, storage.map.get(KEY)!);
    storage.map.delete(KEY);
    const again = setupIos({}, {}, storage);
    await again.run();
    expect(again.nat.calls.map((c) => c.fn)).toContain('generateKey');
  });

  it.each([[false], ['throw' as const]])('an unsupported device (isSupported %p) sends nothing and calls nothing else', async (supported) => {
    const {run, nat, srv, logs} = setupIos({supported});
    expect(await run()).toBeNull();
    expect(nat.calls.map((c) => c.fn)).toEqual(['isSupported']);
    expect(srv.calls).toEqual([]);
    expect(logs).toContain('app attestation: none sent (unsupported)');
  });

  it('a key that cannot be generated: none, nothing stored', async () => {
    const {run, storage, logs} = setupIos({generateFails: 'INTEGRITY_UNKNOWN_FAILURE'});
    expect(await run()).toBeNull();
    expect(storage.map.size).toBe(0);
    expect(logs).toContain('app attestation: none sent (key_generation_failed)');
  });

  it('attestKey failing: the key is dropped and the next import makes a new one', async () => {
    const storage = new MemoryStorage();
    const first = setupIos({attestFails: ['INTEGRITY_INVALID_KEY']}, {}, storage);
    expect(await first.run()).toBeNull();
    expect(first.logs).toContain('app attestation: none sent (key_attestation_failed)');
    expect(storage.map.size).toBe(0);
    expect(first.srv.calls.map((c) => c.path)).toEqual(['/sp/v1/attestations/challenge']);
    const second = setupIos({}, {}, storage);
    expect((await second.run())?.platform).toBe('ios');
    expect(second.nat.calls.filter((c) => c.fn === 'generateKey')).toHaveLength(1);
  });

  it('attestKey with the attestation service unreachable: the same key is attested on the next import', async () => {
    const storage = new MemoryStorage();
    const first = setupIos({attestFails: ['INTEGRITY_SERVER_UNAVAILABLE']}, {}, storage);
    expect(await first.run()).toBeNull();
    expect(first.logs).toContain('app attestation: none sent (key_attestation_unavailable)');
    const pending = JSON.parse(storage.map.get(KEY)!);
    expect(pending.registered).toBe(false);
    const second = setupIos({}, {}, storage);
    await second.run();
    expect(second.nat.calls.find((c) => c.fn === 'generateKey')).toBeUndefined();
    expect(second.nat.calls.find((c) => c.fn === 'attestKey')!.keyId).toBe(pending.keyId);
  });

  it.each([
    [{registerStatus: 400}, 'registration_refused'],
    [{registerStatus: 403}, 'registration_refused'],
    [{registerStatus: 500}, 'registration_refused'],
    [{registerKeyId: 'someone-else'}, 'registration_refused'],
    [{registerThrows: true}, 'registration_unavailable'],
  ])('a registration the server does not accept (%j): none, the key dropped', async (server, reason) => {
    const {run, storage, logs, srv} = setupIos({}, server);
    expect(await run()).toBeNull();
    expect(logs).toContain(`app attestation: none sent (${reason})`);
    expect(storage.map.size).toBe(0);
    expect(srv.calls.filter((c) => c.path === '/sp/v1/attestations/challenge')).toHaveLength(1);
  });

  it.each([
    [{challengeThrows: true}, 'challenge_unavailable'],
    [{challengeStatus: 429}, 'challenge_unavailable'],
    [{challengeStatus: 500}, 'challenge_unavailable'],
    [{challenge: () => b64(randomBytes(31))}, 'challenge_malformed'],
    [{challenge: () => b64(randomBytes(33))}, 'challenge_malformed'],
    [{challenge: () => ''}, 'challenge_malformed'],
    [{challenge: () => '   '}, 'challenge_malformed'],
    [{challenge: () => null}, 'challenge_malformed'],
    [{challenge: () => undefined}, 'challenge_malformed'],
    [{challenge: () => 42}, 'challenge_malformed'],
    [{challenge: () => Buffer.from(randomBytes(32)).toString('base64url')}, 'challenge_malformed'],
    [{challenge: () => '<script>'.padEnd(44, 'A')}, 'challenge_malformed'],
  ])('a challenge that cannot be had (%j): none', async (server, reason) => {
    const {run, logs, nat} = setupIos({}, server as ServerScript);
    expect(await run()).toBeNull();
    expect(logs).toContain(`app attestation: none sent (${reason})`);
    expect(nat.calls.find((c) => c.fn === 'attestKey')).toBeUndefined();
  });

  it('a stored key the device lost (invalid key on assertion) is registered again ONCE, then asserts', async () => {
    const storage = new MemoryStorage();
    await setupIos({}, {}, storage).run();
    const oldKey = JSON.parse(storage.map.get(KEY)!).keyId;
    const again = setupIos({assertFails: ['INTEGRITY_INVALID_KEY']}, {}, storage);
    const out = await again.run();
    expect(again.nat.calls.map((c) => c.fn)).toEqual(['isSupported', 'generateAssertion', 'generateKey', 'attestKey', 'generateAssertion']);
    expect(out?.platform === 'ios' && out.keyId).not.toBe(oldKey);
    expect(JSON.parse(storage.map.get(KEY)!).keyId).not.toBe(oldKey);
  });

  it('a freshly registered key that also fails is not registered a third time (no loop)', async () => {
    const storage = new MemoryStorage();
    await setupIos({}, {}, storage).run();
    const again = setupIos({assertFails: ['INTEGRITY_INVALID_KEY', 'INTEGRITY_INVALID_KEY', 'INTEGRITY_INVALID_KEY']}, {}, storage);
    expect(await again.run()).toBeNull();
    expect(again.nat.calls.filter((c) => c.fn === 'generateKey')).toHaveLength(1);
    expect(again.nat.calls.filter((c) => c.fn === 'generateAssertion')).toHaveLength(2);
    expect(again.logs).toContain('app attestation: none sent (assertion_failed)');
    expect(storage.map.size).toBe(0);
  });

  it('an assertion failing for another reason: none, the registration kept', async () => {
    const storage = new MemoryStorage();
    await setupIos({}, {}, storage).run();
    const again = setupIos({assertFails: ['INTEGRITY_SERVER_UNAVAILABLE']}, {}, storage);
    expect(await again.run()).toBeNull();
    expect(again.nat.calls.filter((c) => c.fn === 'generateKey')).toHaveLength(0);
    expect(storage.map.has(KEY)).toBe(true);
  });

  it.each([[''], ['not base64!']])('an assertion that is not base64 (%p): none', async (assertion) => {
    const {run, logs} = setupIos({assertion});
    expect(await run()).toBeNull();
    expect(logs).toContain('app attestation: none sent (assertion_failed)');
  });

  it.each([['{'], ['null'], ['{"keyId":""}'], ['{"keyId":"k"}'], ['{"__proto__":{"keyId":"k","registered":true}}'], ['[]']])(
    'an unreadable stored record (%s) is replaced by a new registration',
    async (raw) => {
      const storage = new MemoryStorage();
      storage.map.set(KEY, raw);
      const {run, nat} = setupIos({}, {}, storage);
      expect((await run())?.platform).toBe('ios');
      expect(nat.calls.map((c) => c.fn)).toContain('generateKey');
    },
  );

  it('storage that fails: none, nothing thrown', async () => {
    const storage = new MemoryStorage();
    storage.failGet = true;
    const {run, logs} = setupIos({}, {}, storage);
    expect(await run()).toBeNull();
    expect(logs).toContain('app attestation: none sent (storage_failed)');
  });

  it('forgetRegistration drops the key so the next import registers again', async () => {
    const storage = new MemoryStorage();
    const first = setupIos({}, {}, storage);
    await first.run();
    await first.port.forgetRegistration();
    expect(storage.map.size).toBe(0);
  });

  it('a cancelled import stays cancelled (E6003), not "no attestation"', async () => {
    const ac = new AbortController();
    const nat = fakeIos();
    const post: SpPost = async () => {
      ac.abort();
      throw new AppError('E6003', 'import cancelled by the person');
    };
    const port = createAttestation({platform: 'ios', serverOrigin: ORIGIN, ios: nat.native, storage: new MemoryStorage(), log: () => undefined});
    await expect(port.forSession({publicKeySpki: new Uint8Array(SPKI), svcCode: SVC, post, signal: ac.signal})).rejects.toMatchObject({code: 'E6003'});
  });
});

describe('Android', () => {
  const CHAIN = [b64(randomBytes(600)), b64(randomBytes(500)), b64(randomBytes(900))];

  function setupAndroid(attestedKeyChain: AndroidIntegrityNative['attestedKeyChain'], server: ServerScript = {}) {
    const srv = fakeServer(server);
    const logs: string[] = [];
    const challenges: string[] = [];
    const port = createAttestation({
      platform: 'android',
      serverOrigin: ORIGIN,
      android: {
        attestedKeyChain: (c) => {
          challenges.push(c);
          return attestedKeyChain(c);
        },
      },
      storage: new MemoryStorage(),
      log: (m) => logs.push(m),
    });
    const run = () => port.forSession({publicKeySpki: new Uint8Array(SPKI), svcCode: SVC, post: srv.post, signal: new AbortController().signal});
    return {port, run, srv, logs, challenges};
  }

  it('the key is made with the bound value and the chain is passed through unchanged, leaf first', async () => {
    const {run, srv, logs, challenges} = setupAndroid(async () => ({chain: [...CHAIN], strongBox: true}));
    const out = await run();
    expect(challenges).toEqual([b64(sha(Buffer.concat([srv.issued[0], sha(SPKI), Buffer.from(SVC)])))]);
    expect(out).toEqual({platform: 'android', certificateChain: CHAIN, challenge: b64(srv.issued[0])});
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/attestations/challenge']);
    expect(logs).toEqual(['app attestation: 3 certificates from the secure element']);
    for (const c of CHAIN) expect(logs.join('\n')).not.toContain(c);
  });

  it('every import gets its own challenge', async () => {
    const {run, srv} = setupAndroid(async () => ({chain: [...CHAIN], strongBox: false}));
    await run();
    await run();
    expect(srv.issued).toHaveLength(2);
    expect(b64(srv.issued[0])).not.toBe(b64(srv.issued[1]));
  });

  it('the native key failing: none, reason logged', async () => {
    const {run, logs} = setupAndroid(async () => {
      throw nativeError('INTEGRITY_KEY_FAILED');
    });
    expect(await run()).toBeNull();
    expect(logs).toEqual(['app attestation: none sent (chain_failed)']);
  });

  it.each([
    [{chain: []}],
    [{chain: [CHAIN[0]]}],
    [{chain: Array.from({length: 11}, () => CHAIN[0])}],
    [{chain: [CHAIN[0], '']}],
    [{chain: [CHAIN[0], 'not base64!']}],
    [{chain: [CHAIN[0], 7]}],
    [{chain: 'x'}],
    [null],
  ])('a malformed chain (%j) is not sent', async (answer) => {
    const {run, logs} = setupAndroid(async () => answer as never);
    expect(await run()).toBeNull();
    expect(logs).toEqual(['app attestation: none sent (chain_malformed)']);
  });

  it('a chain of 2 and of 10 certificates is sent', async () => {
    for (const n of [2, 10]) {
      const chain = Array.from({length: n}, () => CHAIN[1]);
      const {run} = setupAndroid(async () => ({chain, strongBox: false}));
      expect((await run())?.platform).toBe('android');
    }
  });

  it('no challenge: the native key is never made', async () => {
    const {run, challenges} = setupAndroid(async () => ({chain: [...CHAIN], strongBox: true}), {challengeStatus: 503});
    expect(await run()).toBeNull();
    expect(challenges).toEqual([]);
  });
});

describe('platform', () => {
  it.each([['web'], ['__proto__'], ['toString'], ['']])('an unknown platform %p is an error naming it', async (platform) => {
    const port = createAttestation({platform: platform as 'ios', serverOrigin: ORIGIN, storage: new MemoryStorage(), log: () => undefined});
    await expect(port.forSession({publicKeySpki: new Uint8Array(SPKI), svcCode: SVC, post: fakeServer().post, signal: new AbortController().signal})).rejects.toThrow(
      `No app attestation for platform '${platform}'`,
    );
  });
});
