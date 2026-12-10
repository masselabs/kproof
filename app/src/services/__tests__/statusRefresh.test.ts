import type {StoredCard} from '../importCard';
import type {Vault} from '../vault';
import {applyRefresh, cardStatusState, refreshCardStatus, refreshExpiredCards, type StatusRefreshDeps} from '../statusRefresh';
import {fakeStatusServer, signStatus, statementFor, STATUS_KEY_ID} from './statusFixtures';
import {p256} from '@noble/curves/nist';

const ORIGIN = 'https://api.example.test';
const kstMidnight = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - 9 * 3600_000;
/** 2026-12-10 14:00 KST. */
const NOW = kstMidnight(2026, 12, 10) + 14 * 3600_000;
const IDS = ['vc-synthetic-0001', 'vc-synthetic-0002'];

const card = (over: Partial<StoredCard> = {}): StoredCard => ({
  type: 'comrc_v1_5',
  importedAt: '2026-12-01T00:00:00.000Z',
  importedFrom: ORIGIN,
  vcIds: IDS,
  fields: {name: '홍길동', birth: '19900101', address: '경기도 성남시', rrn: '9001011234567', ciSource: 'name_birth_rrn'},
  ...over,
});

function setup(now = NOW) {
  let clock = now;
  const server = fakeStatusServer(ORIGIN, () => clock);
  const logs: string[] = [];
  const deps: StatusRefreshDeps = {fetch: server.fetch, serverOrigin: ORIGIN, sleep: async () => undefined, now: () => clock, log: (m) => void logs.push(m)};
  return {deps, server, logs, setNow: (t: number) => void (clock = t)};
}

describe('cardStatusState', () => {
  test('valid on the first and last day of the window, expired the day after, no_ids without credential ids', () => {
    const st = statementFor(IDS, kstMidnight(2026, 12, 10));
    expect(cardStatusState(card({statusStatement: st}), kstMidnight(2026, 12, 10))).toBe('valid');
    expect(cardStatusState(card({statusStatement: st}), kstMidnight(2026, 12, 17) - 1)).toBe('valid');
    expect(cardStatusState(card({statusStatement: st}), kstMidnight(2026, 12, 17))).toBe('expired');
    expect(cardStatusState(card({statusStatement: st}), kstMidnight(2026, 12, 10) - 1)).toBe('expired');
    expect(cardStatusState(card(), NOW)).toBe('expired');
    const {vcIds: _drop, ...legacy} = card();
    expect(cardStatusState(legacy, NOW)).toBe('no_ids');
  });
});

describe('refreshCardStatus', () => {
  test('all accepted: the statement is verified and kept on the card; only the ids were sent', async () => {
    const {deps, server} = setup();
    const r = await refreshCardStatus(deps, card());
    expect(r.kind).toBe('valid');
    if (r.kind !== 'valid') return;
    expect(r.card.statusStatement).toMatchObject({keyId: STATUS_KEY_ID, notBefore: '20261210', notAfter: '20261216'});
    expect(cardStatusState(r.card, NOW)).toBe('valid');
    expect(server.sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /sp/v1/credential-status', 'GET /sp/v1/status-key']);
    expect(server.sent[0].body).toEqual({vcIds: IDS});
    expect(JSON.stringify(server.sent)).not.toMatch(/홍길동|19900101|9001011234567|성남/);
  });

  test.each([['REMOVE'], ['PAUSE'], ['NEED_RENEW'], ['NOT_EXIST']])('one credential %s: revoked, no key fetched', async (status) => {
    const {deps, server} = setup();
    server.statuses.set(IDS[1], status);
    expect(await refreshCardStatus(deps, card())).toEqual({kind: 'revoked', statuses: ['ACTIVE', status]});
    expect(server.sent).toHaveLength(1);
  });

  test('a statement that does not verify, names another key, or misses today is E2007, never stored', async () => {
    const bad = setup();
    const other = p256.utils.randomPrivateKey();
    bad.server.override = (ids) => ({
      status: 200,
      body: {accepted: true, vcs: ids.map(() => ({status: 'ACTIVE', accepted: true})), statement: {keyId: STATUS_KEY_ID, notBefore: '20261210', notAfter: '20261216', signatures: ids.map((id) => signStatus(id, '20261210', '20261216', other))}},
    });
    await expect(refreshCardStatus(bad.deps, card())).rejects.toMatchObject({code: 'E2007', detail: expect.stringMatching(/does not verify/)});

    const wrongKey = setup();
    wrongKey.server.override = (ids) => ({status: 200, body: {accepted: true, vcs: ids.map(() => ({status: 'ACTIVE', accepted: true})), statement: {...statementFor(ids, NOW), publicKey: undefined, keyId: 'B'.repeat(43)}}});
    await expect(refreshCardStatus(wrongKey.deps, card())).rejects.toMatchObject({code: 'E2007', detail: expect.stringMatching(/names key/)});

    // A phone whose clock is a day past the server's window.
    const skew = setup();
    skew.server.override = (ids) => {
      const {keyId, notBefore, notAfter, signatures} = statementFor(ids, NOW - 7 * 86_400_000);
      return {status: 200, body: {accepted: true, vcs: ids.map(() => ({status: 'ACTIVE', accepted: true})), statement: {keyId, notBefore, notAfter, signatures}}};
    };
    await expect(refreshCardStatus(skew.deps, card())).rejects.toMatchObject({code: 'E2007', detail: expect.stringMatching(/does not cover this phone's date 20261210/)});
  });

  test('no network: E2007 after three tries of the status call', async () => {
    const {deps, server} = setup();
    server.offline = true;
    await expect(refreshCardStatus(deps, card())).rejects.toMatchObject({code: 'E2007'});
    expect(server.sent).toHaveLength(3);
  });

  test('a card without ids: E2008, nothing sent', async () => {
    const {deps, server} = setup();
    const {vcIds: _drop, ...legacy} = card();
    await expect(refreshCardStatus(deps, legacy)).rejects.toMatchObject({code: 'E2008'});
    expect(server.sent).toEqual([]);
  });
});

describe('refreshExpiredCards and applyRefresh', () => {
  const dl = (over: Partial<StoredCard> = {}) => card({type: 'comdl_v1_5', vcIds: ['vc-synthetic-dl-1'], importedAt: '2026-12-02T00:00:00.000Z', ...over});

  test('only expired cards are asked about; the status key is fetched once', async () => {
    const {deps, server} = setup();
    const fresh = card({statusStatement: statementFor(IDS, NOW)});
    const vault: Vault = {v: 1, cards: [fresh, dl()]};
    const out = await refreshExpiredCards(deps, vault);
    expect(out.refreshed.map((c) => c.type)).toEqual(['comdl_v1_5']);
    expect(server.sent.filter((s) => s.path === '/sp/v1/credential-status').map((s) => s.body)).toEqual([{vcIds: ['vc-synthetic-dl-1']}]);

    const both = setup();
    const out2 = await refreshExpiredCards(both.deps, {v: 1, cards: [card(), dl()]});
    expect(out2.refreshed).toHaveLength(2);
    expect(both.server.sent.filter((s) => s.path === '/sp/v1/status-key')).toHaveLength(1);
  });

  test('a revoked card is deleted, a failed one kept, a refreshed one updated; the identity verification stays', async () => {
    const {deps, server} = setup();
    server.statuses.set('vc-synthetic-dl-1', 'REMOVE');
    const identity = {statement: {v: 1}, signature: 'x', origin: ORIGIN} as unknown as Vault['identity'];
    const vault: Vault = {v: 1, cards: [card(), dl()], identity};
    const out = await refreshExpiredCards(deps, vault);
    expect(out.revoked).toEqual([{type: 'comdl_v1_5', importedAt: '2026-12-02T00:00:00.000Z', statuses: ['REMOVE']}]);
    const {vault: next, deleted} = applyRefresh(vault, out);
    expect(deleted).toEqual(['comdl_v1_5']);
    expect(next.cards.map((c) => c.type)).toEqual(['comrc_v1_5']);
    expect(next.cards[0].statusStatement).toBeDefined();
    expect(next.identity).toBe(identity);
  });

  test('network down: every card kept, recorded as failed', async () => {
    const {deps, server} = setup();
    server.offline = true;
    const vault: Vault = {v: 1, cards: [card(), dl()]};
    const out = await refreshExpiredCards(deps, vault);
    expect(out.failed.map((f) => [f.type, f.code])).toEqual([['comrc_v1_5', 'E2007'], ['comdl_v1_5', 'E2007']]);
    expect(applyRefresh(vault, out)).toEqual({vault, deleted: []});
  });

  test('a card deleted or re-imported while the check ran is not touched', async () => {
    const {deps, server} = setup();
    server.statuses.set('vc-synthetic-dl-1', 'REMOVE');
    const out = await refreshExpiredCards(deps, {v: 1, cards: [card(), dl()]});
    // meanwhile: the resident card was deleted, the licence re-imported
    const now: Vault = {v: 1, cards: [dl({importedAt: '2026-12-10T05:00:00.000Z'})]};
    expect(applyRefresh(now, out)).toEqual({vault: now, deleted: []});
  });
});
