import {AppError} from '../../errors';
import {fetchStatusKey, isVcIdList, MAX_VC_IDS, requestCredentialStatus, CREDENTIAL_STATUS_RETRY_DELAYS_MS} from '../credentialStatus';
import {STATUS_KEY_ID, STATUS_PUBLIC} from './statusFixtures';

const ORIGIN = 'https://api.example.test';
const IDS = ['vc-synthetic-0001', 'vc-synthetic-0002'];

function client(replies: Array<{status: number; body: unknown} | Error>) {
  const sent: Array<{url: string; init: RequestInit}> = [];
  const sleeps: number[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({url, init});
    const r = replies.length > 1 ? replies.shift()! : replies[0];
    if (r instanceof Error) throw r;
    return {status: r.status, json: async () => (typeof r.body === 'string' ? JSON.parse(r.body) : r.body)} as Response;
  }) as unknown as typeof fetch;
  return {deps: {fetch: fetchImpl, serverOrigin: ORIGIN, sleep: async (ms: number) => void sleeps.push(ms)}, sent, sleeps};
}

const STATEMENT = {keyId: STATUS_KEY_ID, notBefore: '20261210', notAfter: '20261216', signatures: ['ab'.repeat(64), 'cd'.repeat(64)]};
const ok = (vcs: Array<{status: string; accepted: boolean}>) => {
  const accepted = vcs.every((v) => v.accepted);
  return {status: 200, body: accepted ? {accepted, vcs, statement: STATEMENT} : {accepted, vcs}};
};

describe('requestCredentialStatus', () => {
  test('sends the ids and nothing else to the session-less route; answers each status in order', async () => {
    const {deps, sent} = client([ok([{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}])]);
    expect(await requestCredentialStatus(deps, IDS)).toEqual({accepted: true, statuses: ['ACTIVE', 'ACTIVE'], statement: STATEMENT});
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${ORIGIN}/sp/v1/credential-status`);
    expect(sent[0].init.method).toBe('POST');
    expect(JSON.parse(String(sent[0].init.body))).toEqual({vcIds: IDS});
  });

  test('the body is exactly {vcIds}: no name, birth date or other value travels with the ids', async () => {
    const {deps, sent} = client([ok([{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}])]);
    await requestCredentialStatus(deps, IDS);
    expect(Object.keys(JSON.parse(String(sent[0].init.body)))).toEqual(['vcIds']);
  });

  test('one credential not accepted is not accepted', async () => {
    const {deps} = client([ok([{status: 'ACTIVE', accepted: true}, {status: 'SUSPEND', accepted: false}])]);
    expect(await requestCredentialStatus(deps, IDS)).toEqual({accepted: false, statuses: ['ACTIVE', 'SUSPEND']});
  });

  test('a network failure is tried three times, then E2007', async () => {
    const {deps, sent, sleeps} = client([new TypeError('Network request failed')]);
    await expect(requestCredentialStatus(deps, IDS)).rejects.toMatchObject({code: 'E2007'});
    expect(sent).toHaveLength(CREDENTIAL_STATUS_RETRY_DELAYS_MS.length + 1);
    expect(sleeps).toEqual([...CREDENTIAL_STATUS_RETRY_DELAYS_MS]);
  });

  test('a dropped connection followed by an answer succeeds', async () => {
    const {deps, sent} = client([new TypeError('Network request failed'), ok([{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}])]);
    expect((await requestCredentialStatus(deps, IDS)).accepted).toBe(true);
    expect(sent).toHaveLength(2);
  });

  test.each([
    [504, {reason: 'status_timeout'}],
    [502, {reason: 'status_unavailable'}],
    [429, {reason: 'rate_limited'}],
    [400, {reason: 'invalid_vc_ids'}],
    [500, {reason: 'internal'}],
    [404, null],
  ])('HTTP %s is E2007 (never a pass)', async (status, body) => {
    const {deps} = client([{status, body}]);
    await expect(requestCredentialStatus(deps, IDS)).rejects.toMatchObject({code: 'E2007'});
  });

  test.each([
    ['not an object', []],
    ['no accepted', {vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}]}],
    ['too few items', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}]}],
    ['too many items', {accepted: true, vcs: Array.from({length: 3}, () => ({status: 'ACTIVE', accepted: true}))}],
    ['an item without status', {accepted: true, vcs: [{accepted: true}, {status: 'ACTIVE', accepted: true}]}],
    ['accepted as a string', {accepted: 'true', vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}]}],
    ['yes overall, no on an item', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}, {status: 'REMOVE', accepted: false}]}],
    ['null', null],
    ['accepted without a statement', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}]}],
    ['a statement short of a signature', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}], statement: {...STATEMENT, signatures: STATEMENT.signatures.slice(0, 1)}}],
    ['a statement with an ISO date', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}], statement: {...STATEMENT, notAfter: '2026-12-16'}}],
    ['a statement with a DER signature', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}], statement: {...STATEMENT, signatures: ['30440220' + 'ab'.repeat(32), 'cd'.repeat(64)]}}],
    ['a statement without a key id', {accepted: true, vcs: [{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}], statement: {...STATEMENT, keyId: 5}}],
  ])('a malformed answer (%s) is E2007', async (_label, body) => {
    const {deps} = client([{status: 200, body}]);
    const err = await requestCredentialStatus(deps, IDS).catch((e: unknown) => e as AppError);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('E2007');
  });

  test('an id list the server would refuse is never sent', async () => {
    for (const ids of [[], Array.from({length: MAX_VC_IDS + 1}, (_, i) => `vc-${i}`), ['vc-a', 'vc-a'], [''], ['a b'], ['신분증'], ['%']]) {
      const {deps, sent} = client([ok([])]);
      await expect(requestCredentialStatus(deps, ids)).rejects.toMatchObject({code: 'E2007'});
      expect(sent).toHaveLength(0);
    }
  });
});

describe('fetchStatusKey', () => {
  test('GET /sp/v1/status-key; the key id must be the key\'s own thumbprint', async () => {
    const {deps, sent} = client([{status: 200, body: {keyId: STATUS_KEY_ID, alg: 'ES256', publicKey: STATUS_PUBLIC}}]);
    expect(await fetchStatusKey(deps)).toEqual({keyId: STATUS_KEY_ID, publicKey: STATUS_PUBLIC});
    expect(sent[0].url).toBe(`${ORIGIN}/sp/v1/status-key`);
    expect(sent[0].init.method).toBe('GET');
  });

  test.each([
    ['another key id', {keyId: 'A'.repeat(43), alg: 'ES256', publicKey: STATUS_PUBLIC}],
    ['another algorithm', {keyId: STATUS_KEY_ID, alg: 'ES384', publicKey: STATUS_PUBLIC}],
    ['a compressed key', {keyId: STATUS_KEY_ID, alg: 'ES256', publicKey: `02${STATUS_PUBLIC.slice(2, 66)}`}],
    ['nothing', null],
  ])('%s is E2007', async (_label, body) => {
    const {deps} = client([{status: 200, body}]);
    await expect(fetchStatusKey(deps)).rejects.toMatchObject({code: 'E2007'});
  });

  test('no network after three tries, and a 502, are E2007', async () => {
    await expect(fetchStatusKey(client([new TypeError('Network request failed')]).deps)).rejects.toMatchObject({code: 'E2007'});
    await expect(fetchStatusKey(client([{status: 502, body: {reason: 'x'}}]).deps)).rejects.toMatchObject({code: 'E2007'});
  });
});

describe('isVcIdList', () => {
  test('1 and MAX_VC_IDS distinct ids pass; 0, MAX_VC_IDS + 1, duplicates and bad characters do not', () => {
    const ids = (n: number) => Array.from({length: n}, (_, i) => `vc-${i}`);
    expect(isVcIdList(ids(1))).toBe(true);
    expect(isVcIdList(ids(MAX_VC_IDS))).toBe(true);
    expect(isVcIdList(['urn:uuid:A-b_c.9', 'a'.repeat(128)])).toBe(true);
    for (const bad of [ids(0), ids(MAX_VC_IDS + 1), ['vc-a', 'vc-a'], ['a'.repeat(129)], [' '], ['a\nb'], ['<b>'], ['😀'], [1], [null], 'vc-a', null, undefined, {0: 'vc-a'}]) {
      expect(isVcIdList(bad)).toBe(false);
    }
  });
});
