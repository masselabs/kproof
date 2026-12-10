import {createStatusCheck, type StatusCheckDeps} from '../statusCheck';
import type {Vault} from '../../services/vault';
import type {StoredCard} from '../../services/importCard';
import type {StatusCheckState} from '../../state/session';
import {fakeStatusServer, statementFor} from '../../services/__tests__/statusFixtures';

const ORIGIN = 'https://api.example.test';
const NOW = Date.UTC(2026, 11, 10, 5, 0, 0);
const IDS = ['vc-synthetic-0001', 'vc-synthetic-0002'];
const card = (over: Partial<StoredCard> = {}): StoredCard => ({
  type: 'comrc_v1_5',
  importedAt: '2026-12-01T00:00:00.000Z',
  importedFrom: ORIGIN,
  vcIds: IDS,
  fields: {name: '홍길동', birth: '19900101'},
  ...over,
});

function setup(initial: Vault | null) {
  const server = fakeStatusServer(ORIGIN, () => NOW);
  let vault = initial;
  const saved: Vault[] = [];
  const states: StatusCheckState[] = [];
  const errors: Array<{code: string; detail: string}> = [];
  let saveFails = false;
  const deps: StatusCheckDeps = {
    refresh: {fetch: server.fetch, serverOrigin: ORIGIN, sleep: async () => undefined, now: () => NOW, log: () => undefined},
    vault: () => vault,
    save: async (v) => {
      if (saveFails) throw new Error('keychain write failed');
      saved.push(v);
      vault = v;
    },
    setState: (s) => void states.push(s),
    showError: (code, detail) => void errors.push({code, detail}),
    log: () => undefined,
  };
  return {
    check: createStatusCheck(deps),
    server,
    saved,
    states,
    errors,
    current: () => vault,
    setVault: (v: Vault | null) => void (vault = v),
    failSaves: () => void (saveFails = true),
  };
}

const posts = (s: ReturnType<typeof setup>) => s.server.sent.filter((r) => r.path === '/sp/v1/credential-status');

describe('the status check at launch, foreground and links', () => {
  test('an expired card is refreshed: spinner on, then off; the statement stored; no error', async () => {
    const s = setup({v: 1, cards: [card()]});
    await s.check.run('unlock');
    expect(s.states).toEqual([{checking: true, failed: []}, {checking: false, failed: [], result: 'valid'}]);
    expect(s.saved).toHaveLength(1);
    expect(s.current()!.cards[0].statusStatement).toMatchObject({notBefore: '20261210', notAfter: '20261216'});
    expect(s.errors).toEqual([]);
  });

  test('every card current: nothing is sent, nothing saved, no spinner', async () => {
    const s = setup({v: 1, cards: [card({statusStatement: statementFor(IDS, NOW)})]});
    for (const reason of ['unlock', 'foreground', 'link'] as const) await s.check.run(reason);
    expect(s.server.sent).toEqual([]);
    expect(s.saved).toEqual([]);
    expect(s.states.every((st) => !st.checking)).toBe(true);
  });

  test('locked (no vault in memory): nothing is checked', async () => {
    const s = setup(null);
    await s.check.run('foreground');
    expect(s.server.sent).toEqual([]);
    expect(s.states).toEqual([]);
  });

  test('a revoked ID is deleted and E2006 is shown once; the other card is kept', async () => {
    const dl = card({type: 'comdl_v1_5', vcIds: ['vc-synthetic-dl-1'], importedAt: '2026-12-02T00:00:00.000Z', statusStatement: statementFor(['vc-synthetic-dl-1'], NOW)});
    const s = setup({v: 1, cards: [card(), dl]});
    s.server.statuses.set(IDS[0], 'REMOVE');
    await s.check.run('unlock');
    expect(s.current()!.cards.map((c) => c.type)).toEqual(['comdl_v1_5']);
    expect(s.errors).toHaveLength(1);
    expect(s.errors[0].code).toBe('E2006');
    expect(s.errors[0].detail).not.toMatch(/vc-synthetic|홍길동/);
  });

  test('network down: the card is kept, recorded as needing a check, no error sheet', async () => {
    const s = setup({v: 1, cards: [card()]});
    s.server.offline = true;
    await s.check.run('foreground');
    expect(s.current()!.cards).toHaveLength(1);
    expect(s.saved).toEqual([]);
    expect(s.states.at(-1)).toEqual({checking: false, failed: ['comrc_v1_5'], result: 'failed'});
    expect(s.errors).toEqual([]);
    // back online: the next trigger refreshes it
    s.server.offline = false;
    await s.check.run('foreground');
    expect(s.current()!.cards[0].statusStatement).toBeDefined();
    expect(s.states.at(-1)).toEqual({checking: false, failed: [], result: 'valid'});
  });

  test('triggers during a check do not overlap; one more check follows and finds the card current', async () => {
    const s = setup({v: 1, cards: [card()]});
    const a = s.check.run('unlock');
    const b = s.check.run('link');
    const c = s.check.run('foreground');
    await Promise.all([a, b, c]);
    expect(posts(s)).toHaveLength(1);
    expect(s.saved).toHaveLength(1);
  });

  test('a card imported during a check is checked right after it', async () => {
    const s = setup({v: 1, cards: [card()]});
    const first = s.check.run('unlock');
    s.setVault({v: 1, cards: [card(), card({type: 'comdl_v1_5', vcIds: ['vc-synthetic-dl-1'], importedAt: '2026-12-10T05:00:00.000Z'})]});
    const second = s.check.run('import');
    await Promise.all([first, second]);
    expect(posts(s).map((p) => p.body)).toEqual([{vcIds: IDS}, {vcIds: ['vc-synthetic-dl-1']}]);
    expect(s.current()!.cards.every((x) => x.statusStatement !== undefined)).toBe(true);
  });

  test('a save that fails shows the storage error and leaves the vault as it was', async () => {
    const s = setup({v: 1, cards: [card()]});
    s.failSaves();
    await s.check.run('unlock');
    expect(s.errors.map((e) => e.code)).toEqual(['E5001']);
    expect(s.current()!.cards[0].statusStatement).toBeUndefined();
  });

  test('only credential ids are ever sent', async () => {
    const s = setup({v: 1, cards: [card()]});
    await s.check.run('unlock');
    expect(posts(s)[0].body).toEqual({vcIds: IDS});
    expect(JSON.stringify(s.server.sent)).not.toMatch(/홍길동|19900101/);
  });
});
