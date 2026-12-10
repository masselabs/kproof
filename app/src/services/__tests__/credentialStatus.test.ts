import {AppError} from '../../errors';
import {checkCredentialStatus, isVcIdList, MAX_VC_IDS, CREDENTIAL_STATUS_RETRY_DELAYS_MS} from '../credentialStatus';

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

const ok = (vcs: Array<{status: string; accepted: boolean}>) => ({status: 200, body: {accepted: vcs.every((v) => v.accepted), vcs}});

describe('checkCredentialStatus', () => {
  test('sends the ids and nothing else to the session-less route; answers each status in order', async () => {
    const {deps, sent} = client([ok([{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}])]);
    expect(await checkCredentialStatus(deps, IDS)).toEqual({accepted: true, statuses: ['ACTIVE', 'ACTIVE']});
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${ORIGIN}/sp/v1/credential-status`);
    expect(sent[0].init.method).toBe('POST');
    expect(JSON.parse(String(sent[0].init.body))).toEqual({vcIds: IDS});
  });

  test('one credential not accepted is not accepted', async () => {
    const {deps} = client([ok([{status: 'ACTIVE', accepted: true}, {status: 'SUSPEND', accepted: false}])]);
    expect(await checkCredentialStatus(deps, IDS)).toEqual({accepted: false, statuses: ['ACTIVE', 'SUSPEND']});
  });

  test('a network failure is tried three times, then E2007', async () => {
    const {deps, sent, sleeps} = client([new TypeError('Network request failed')]);
    await expect(checkCredentialStatus(deps, IDS)).rejects.toMatchObject({code: 'E2007'});
    expect(sent).toHaveLength(CREDENTIAL_STATUS_RETRY_DELAYS_MS.length + 1);
    expect(sleeps).toEqual([...CREDENTIAL_STATUS_RETRY_DELAYS_MS]);
  });

  test('a dropped connection followed by an answer succeeds', async () => {
    const {deps, sent} = client([new TypeError('Network request failed'), ok([{status: 'ACTIVE', accepted: true}, {status: 'ACTIVE', accepted: true}])]);
    expect((await checkCredentialStatus(deps, IDS)).accepted).toBe(true);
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
    await expect(checkCredentialStatus(deps, IDS)).rejects.toMatchObject({code: 'E2007'});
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
  ])('a malformed answer (%s) is E2007', async (_label, body) => {
    const {deps} = client([{status: 200, body}]);
    const err = await checkCredentialStatus(deps, IDS).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('E2007');
  });

  test('an id list the server would refuse is never sent', async () => {
    for (const ids of [[], Array.from({length: MAX_VC_IDS + 1}, (_, i) => `vc-${i}`), ['vc-a', 'vc-a'], [''], ['a b'], ['신분증'], ['%']]) {
      const {deps, sent} = client([ok([])]);
      await expect(checkCredentialStatus(deps, ids)).rejects.toMatchObject({code: 'E2007'});
      expect(sent).toHaveLength(0);
    }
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
