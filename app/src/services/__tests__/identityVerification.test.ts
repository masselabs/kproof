import {AppError} from '../../errors';
import * as es256 from '../../domain/es256';
import {canonicalStatement} from '../../domain/identityStatement';
import {getEnv, identityRow} from '../../config/env';
import {
  createIdentitySession,
  fetchVerifiedStatement,
  identityCompletion,
  MAX_RESPONSE_CHARS,
  type IdentityDeps,
  type IdentitySession,
} from '../identityVerification';
import {EMPTY_VAULT, VAULT_SERVICE, parseVault, withIdentity, writeVault, type KeychainPort, type Vault} from '../vault';
import {APP_TOKEN, keyPair, NOW, SERVER_ORIGIN, SESSION_ID, signedBody, statement} from './identityFixtures';

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}
type Reply = {status: number; body?: unknown; raw?: string; length?: string} | 'network';

function fakeFetch(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const method = String(init.method);
    calls.push({method, url, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined});
    const key = `${method} ${url.slice(SERVER_ORIGIN.length)}`;
    if (!Object.prototype.hasOwnProperty.call(routes, key)) throw new Error(`unexpected request ${key}`);
    const route = routes[key];
    const reply = Array.isArray(route) ? route.shift()! : route;
    if (reply === 'network') throw Object.assign(new Error('Network request failed'), {name: 'TypeError'});
    const text = reply.raw ?? (reply.body === undefined ? '' : JSON.stringify(reply.body));
    return {
      status: reply.status,
      headers: {get: (h: string) => (h.toLowerCase() === 'content-length' ? reply.length ?? null : null)},
      text: async () => text,
    } as unknown as Response;
  }) as unknown as typeof globalThis.fetch;
  return {fetch: fetchImpl, calls};
}

function fakeKeychain() {
  const items = new Map<string, string>();
  const kc: KeychainPort = {
    getSupportedBiometryType: async () => 'FaceID',
    isPasscodeAuthAvailable: async () => true,
    hasGenericPassword: async ({service}) => items.has(service),
    getGenericPassword: async ({service}) => (items.has(service) ? {password: items.get(service)!} : false),
    setGenericPassword: jest.fn(async (_u: string, password: string, {service}: {service: string}) => {
      items.set(service, password);
      return {service};
    }),
    resetGenericPassword: async ({service}) => items.delete(service),
  };
  return {kc, items};
}

const SESSION: IdentitySession = {sessionId: SESSION_ID, appToken: APP_TOKEN, pageUrl: `${SERVER_ORIGIN}/identity/v1/page/${SESSION_ID}`};
const STATEMENT_PATH = `/identity/v1/sessions/${SESSION_ID}/statement`;

function setup(routes: Record<string, Reply | Reply[]>, vault: Vault = EMPTY_VAULT) {
  const {fetch, calls} = fakeFetch(routes);
  const {kc, items} = fakeKeychain();
  const logs: string[] = [];
  let current = vault;
  const deps: IdentityDeps = {
    row: {serverOrigin: SERVER_ORIGIN},
    fetch,
    now: () => NOW,
    save: async (record) => {
      const next = withIdentity(current, record);
      await writeVault(kc, next, null);
      current = next;
    },
    log: (m) => logs.push(m),
  };
  return {deps, calls, kc, items, logs, stored: () => current};
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  throw new Error('expected a failure');
}

const key = keyPair();
const keysReply = (...entries: unknown[]): Reply => ({status: 200, body: {keys: entries.length ? entries : [key.entry]}});

afterEach(() => jest.restoreAllMocks());

describe('opening a session', () => {
  const ok = {sessionId: SESSION_ID, appToken: APP_TOKEN, pageUrl: `${SERVER_ORIGIN}/identity/v1/page/${SESSION_ID}`, expiresAt: '2026-12-07T00:10:00.000Z'};

  test('sends the prefill when there is one, an empty body when there is none', async () => {
    const a = setup({'POST /identity/v1/sessions': {status: 201, body: ok}});
    expect(await createIdentitySession(a.deps, {name: '홍길동', birth: '19900101'})).toEqual({sessionId: SESSION_ID, appToken: APP_TOKEN, pageUrl: ok.pageUrl});
    expect(JSON.parse(a.calls[0].body!)).toEqual({name: '홍길동', birth: '19900101'});
    expect(a.calls[0].headers).toEqual({'Content-Type': 'application/json'});
    const b = setup({'POST /identity/v1/sessions': {status: 201, body: ok}});
    await createIdentitySession(b.deps, null);
    expect(JSON.parse(b.calls[0].body!)).toEqual({});
  });

  test('the log says whether it was prefilled, never with what', async () => {
    const a = setup({'POST /identity/v1/sessions': {status: 201, body: ok}});
    await createIdentitySession(a.deps, {name: '홍길동', birth: '19900101'});
    expect(a.logs.join('\n')).not.toMatch(/홍길동|19900101|AAAA/);
  });

  test.each([
    ['400', {status: 400, body: {reason: 'bad_request'}}],
    ['429', {status: 429, body: {reason: 'rate_limited'}}],
    ['500', {status: 500}],
    ['200 instead of 201', {status: 200, body: ok}],
    ['network down', 'network' as const],
    ['body not JSON', {status: 201, raw: '<html>'}],
    ['body too large', {status: 201, raw: 'x'.repeat(MAX_RESPONSE_CHARS + 1)}],
    ['declared too large', {status: 201, body: ok, length: String(MAX_RESPONSE_CHARS + 1)}],
    ['session id not a v4 UUID', {status: 201, body: {...ok, sessionId: '3f1c2a4b-5d6e-1f70-8a9b-0c1d2e3f4a5b'}}],
    ['session id __proto__', {status: 201, body: {...ok, sessionId: '__proto__'}}],
    ['app token of 31 bytes', {status: 201, body: {...ok, appToken: 'A'.repeat(42)}}],
    ['app token missing', {status: 201, body: {...ok, appToken: undefined}}],
    ['page on another origin', {status: 201, body: {...ok, pageUrl: `https://evil.com/identity/v1/page/${SESSION_ID}`}}],
    ['page on a look-alike origin', {status: 201, body: {...ok, pageUrl: `${SERVER_ORIGIN}.evil.com/identity/v1/page/${SESSION_ID}`}}],
    ['page over http', {status: 201, body: {...ok, pageUrl: ok.pageUrl.replace('https:', 'http:')}}],
    ['page of another session', {status: 201, body: {...ok, pageUrl: `${SERVER_ORIGIN}/identity/v1/page/00000000-0000-4000-8000-000000000000`}}],
    ['page with a longer path', {status: 201, body: {...ok, pageUrl: `${ok.pageUrl}/../x`}}],
    ['page with a fragment', {status: 201, body: {...ok, pageUrl: `${ok.pageUrl}#x`}}],
  ] as Array<[string, Reply]>)('%s: E7001', async (_label, reply) => {
    const {deps} = setup({'POST /identity/v1/sessions': reply});
    expect(await codeOf(createIdentitySession(deps, null))).toBe('E7001');
  });

  test('a query on the page address is kept', async () => {
    const {deps} = setup({'POST /identity/v1/sessions': {status: 201, body: {...ok, pageUrl: `${ok.pageUrl}?v=1`}}});
    expect((await createIdentitySession(deps, null)).pageUrl).toBe(`${ok.pageUrl}?v=1`);
  });
});

describe('reading, checking and storing the statement', () => {
  test('keys first, then the statement with the app token; the signature is checked and the record written to the vault item', async () => {
    const verify = jest.spyOn(es256, 'verifyEs256');
    const body = signedBody(key, statement());
    const {deps, calls, kc, items, stored} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body}});
    const record = await identityCompletion(deps, SESSION, {name: '홍길동', birth: '19900101'})();
    expect(calls.map((c) => `${c.method} ${c.url.slice(SERVER_ORIGIN.length)}`)).toEqual(['GET /identity/v1/keys', `GET ${STATEMENT_PATH}`]);
    expect(calls[1].headers).toEqual({'X-Identity-App-Token': APP_TOKEN});
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.results[0].value).toBe(true);
    expect(kc.setGenericPassword).toHaveBeenCalledTimes(1);
    // What was received, plus the server whose key verified it; that is what is written, and it reads back.
    const kept = {...body, origin: SERVER_ORIGIN};
    expect(record).toEqual(kept);
    expect(parseVault(items.get(VAULT_SERVICE)!)).toEqual({...EMPTY_VAULT, identity: kept});
    expect(stored().identity).toEqual(kept);
  });

  test('a statement sent as its canonical text verifies the same', async () => {
    const st = statement();
    const body = {statement: canonicalStatement(st), signature: key.signText(canonicalStatement(st))};
    const {deps} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body}});
    expect((await fetchVerifiedStatement(deps, SESSION, null)).statement).toEqual(st);
  });

  test('Unix-second times verify and are kept as numbers', async () => {
    const st = statement({issuedAt: NOW / 1000 - 60, expiresAt: NOW / 1000 + 3600});
    const {deps} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body: signedBody(key, st)}});
    expect((await fetchVerifiedStatement(deps, SESSION, null)).statement.expiresAt).toBe(NOW / 1000 + 3600);
  });

  test('the key is picked by the statement\'s keyId among several', async () => {
    const other = keyPair('identity-0');
    const k2 = keyPair('identity-2');
    const {deps} = setup({'GET /identity/v1/keys': keysReply(other.entry, k2.entry), [`GET ${STATEMENT_PATH}`]: {status: 200, body: signedBody(k2, statement({}, 'identity-2'))}});
    await expect(fetchVerifiedStatement(deps, SESSION, null)).resolves.toBeDefined();
  });

  test.each([
    ['403 (wrong app token)', {status: 403, body: {reason: 'forbidden'}}],
    ['404 (expired or already read)', {status: 404}],
    ['409', {status: 409}],
    ['500', {status: 500}],
    ['network down', 'network' as const],
    ['body too large', {status: 200, raw: 'x'.repeat(MAX_RESPONSE_CHARS + 1)}],
    ['declared too large', {status: 200, raw: '{}', length: '10000000'}],
  ] as Array<[string, Reply]>)('statement %s: E7002, nothing stored', async (_label, reply) => {
    const {deps, kc} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: reply});
    expect(await codeOf(identityCompletion(deps, SESSION, null)())).toBe('E7002');
    expect(kc.setGenericPassword).not.toHaveBeenCalled();
  });

  test.each([
    ['500', {status: 500}],
    ['network down', 'network' as const],
  ] as Array<[string, Reply]>)('keys %s: E7002 and the one-time statement is not read', async (_label, reply) => {
    const {deps, calls} = setup({'GET /identity/v1/keys': reply});
    expect(await codeOf(fetchVerifiedStatement(deps, SESSION, null))).toBe('E7002');
    expect(calls.map((c) => c.url)).toEqual([`${SERVER_ORIGIN}/identity/v1/keys`]);
  });

  const st = statement();
  const good = signedBody(key, st);
  test.each([
    ['signed by another key', keysReply(), signedBody(keyPair(), st)],
    ['a flipped statement field', keysReply(), {...good, statement: {...st, material: 'f'.repeat(64)}}],
    ['the signature of another statement', keysReply(), {...good, signature: signedBody(key, statement({birth: '19900102'})).signature}],
    ['an unknown keyId', keysReply(), signedBody(key, statement({}, 'identity-9'))],
    ['keyId toString', keysReply(), signedBody(key, statement({}, 'toString'))],
    ['statement missing', keysReply(), {signature: good.signature}],
    ['signature missing', keysReply(), {statement: st}],
    ['signature of 63 bytes', keysReply(), {...good, signature: good.signature.slice(2)}],
    ['statement with __proto__', keysReply(), {statement: JSON.parse(JSON.stringify(st).replace(/^\{/, '{"__proto__":{"v":2},')), signature: good.signature}],
    ['statement with an extra field', keysReply(), {...good, statement: {...st, ci: 'x'}}],
    ['malformed statement', keysReply(), {...good, statement: {...st, birth: '1990'}}],
    ['no keys', {status: 200, body: {keys: []}}, good],
    ['a key listed twice', keysReply(key.entry, key.entry), good],
    ['a key of another algorithm', keysReply({...key.entry, alg: 'RS256'}), good],
    ['a key with a private part', keysReply({...key.entry, jwk: {...key.entry.jwk, d: 'AAAA'}}), good],
    ['already expired by 1 s', keysReply(), signedBody(key, statement({expiresAt: new Date(NOW - 1000).toISOString(), issuedAt: new Date(NOW - 3600_000).toISOString()}))],
    ['expiresAt exactly now', keysReply(), signedBody(key, statement({expiresAt: new Date(NOW).toISOString(), issuedAt: new Date(NOW - 3600_000).toISOString()}))],
  ] as Array<[string, Reply, unknown]>)('%s: E7003, nothing stored', async (_label, keys, body) => {
    const {deps, kc} = setup({'GET /identity/v1/keys': keys, [`GET ${STATEMENT_PATH}`]: {status: 200, body}});
    expect(await codeOf(identityCompletion(deps, SESSION, null)())).toBe('E7003');
    expect(kc.setGenericPassword).not.toHaveBeenCalled();
  });

  test('a statement for another person than the prefill: E7005, nothing stored', async () => {
    for (const prefill of [{name: '김철수', birth: '19900101'}, {name: '홍길동', birth: '19900102'}, {name: '홍 길동', birth: '19900101'}]) {
      const {deps, kc} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body: good}});
      expect(await codeOf(identityCompletion(deps, SESSION, prefill)())).toBe('E7005');
      expect(kc.setGenericPassword).not.toHaveBeenCalled();
    }
  });

  test('without a prefill any verified person is stored; the gate decides per card later', async () => {
    const {deps, kc} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body: signedBody(key, statement({name: '김철수'}))}});
    await identityCompletion(deps, SESSION, null)();
    expect(kc.setGenericPassword).toHaveBeenCalledTimes(1);
  });

  test('a second done message reads nothing more and stores once', async () => {
    const {deps, calls, kc} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body: good}});
    const complete = identityCompletion(deps, SESSION, null);
    const [a, b] = await Promise.all([complete(), complete()]);
    expect(a).toBe(b);
    await complete();
    expect(calls.filter((c) => c.url.endsWith('/statement'))).toHaveLength(1);
    expect(kc.setGenericPassword).toHaveBeenCalledTimes(1);
  });

  test('storing fails: E5001, the failure is not swallowed', async () => {
    const {deps, kc} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body: good}});
    (kc.setGenericPassword as jest.Mock).mockResolvedValueOnce(false);
    expect(await codeOf(identityCompletion(deps, SESSION, null)())).toBe('E5001');
  });

  test('keeps the cards when it stores the verification', async () => {
    const card = {type: 'comrc_v1_5' as const, importedAt: 'x', fields: {name: '홍길동', birth: '19900101'}};
    const {deps, stored} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: {status: 200, body: good}}, {v: 1, cards: [card]});
    await identityCompletion(deps, SESSION, null)();
    expect(stored()).toEqual({v: 1, cards: [card], identity: {...good, origin: SERVER_ORIGIN}});
  });

  test('no log line and no error detail carries a personal value', async () => {
    const {deps, logs} = setup({'GET /identity/v1/keys': keysReply(), [`GET ${STATEMENT_PATH}`]: [{status: 200, body: signedBody(key, statement({name: '김비밀', birth: '19900101'}))}]});
    let detail = '';
    try {
      await identityCompletion(deps, SESSION, {name: '홍길동', birth: '19900101'})();
    } catch (err) {
      detail = (err as AppError).detail;
    }
    for (const v of ['김비밀', '홍길동', '19900101', st.material, APP_TOKEN]) {
      expect(detail).not.toContain(v);
      expect(logs.join('\n')).not.toContain(v);
    }
  });
});

describe('the environment row', () => {
  test('every row has an https identity origin', () => {
    for (const name of ['development', 'staging']) expect(identityRow(getEnv(name)).serverOrigin).toMatch(/^https:\/\//);
  });

  test('a row without one, or with something else, throws', () => {
    const row = getEnv('staging');
    const {identity: _drop, ...without} = row;
    expect(() => identityRow(without)).toThrow(/no phone identity verification row/);
    for (const origin of ['http://stg-api.koreanproof.com', 'https://stg-api.koreanproof.com/', 'https://x', '', undefined, '__proto__']) {
      expect(() => identityRow({...row, identity: {serverOrigin: origin}})).toThrow(/is not an https origin/);
    }
    expect(() => identityRow(null)).toThrow();
    expect(() => identityRow(JSON.parse('{"__proto__":{"identity":{"serverOrigin":"https://evil.example"}}}'))).toThrow(/no phone identity verification row/);
  });
});
