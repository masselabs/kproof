import {AppError} from '../../errors';
import {PACKAGED_CIRCUIT_FILES} from '../../config/circuits';
import type {ProofRequest} from '../../domain/request';
import {approveAndProve, decline, UNMET_CONDITION_TEXT, type AnswerFlowDeps} from '../answerFlow';
import {readHistory} from '../history';
import {createAnsweredStore} from '../answeredStore';
import {resetClaimsForTests} from '../relayAnswer';
import type {CircuitStorage} from '../circuitFiles';
import type {Vault} from '../vault';
import {memoryKv} from '../../testing/memoryKv';
import type {IdentityRecord} from '../../domain/identityStatement';
import {fakeStatusServer, statementFor, STATUS_KEY_ID, STATUS_PUBLIC, STATUS_SECRET} from './statusFixtures';
import {edited, issuerTreeAnswer, keptFor, REF_VC_ID} from '../../domain/__tests__/referenceInputs';
import {statusMessage} from '../../domain/statusStatement';
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';

/** The test clock (setup's now) is 2026-10-27T12:00:00Z. */
const NOW_MS = Date.parse('2026-10-27T12:00:00.000Z');
const MATERIAL = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

/**
 * A stored verification of 홍길동 / 19900101. Its signature was checked when it
 * was stored (identityVerification.test.ts); the proof path reads the vault
 * the prompt just opened and does not check it again.
 */
const IMPORT_ORIGIN = 'https://api.example.test';
/** Synthetic credential ids kept with a card; the first is the signed entries' (domain/__tests__/referenceInputs.ts). */
const VC_IDS = [REF_VC_ID, 'vc-synthetic-0002'];
/** The card's signed entries, re-signed by the test issuer key over this card's values. */
const KEPT = keptFor({name: '홍길동', birth: '19900101', address: '경기도 성남시'});
const IDENTITY_ORIGIN = 'https://api.example.test';

function identity(over: Partial<IdentityRecord['statement']> = {}): IdentityRecord {
  return {
    statement: {
      v: 1,
      keyId: 'identity-1',
      material: MATERIAL,
      name: '홍길동',
      birth: '19900101',
      nationality: 'LOCAL',
      issuedAt: '2026-10-27T11:00:00.000Z',
      expiresAt: '2026-10-28T11:00:00.000Z',
      ...over,
    },
    signature: 'A'.repeat(86),
    origin: IDENTITY_ORIGIN,
  };
}

/** A vault of these cards with a valid verification of 홍길동 / 19900101. */
function verified(cards: Vault['cards']): Vault {
  return {v: 1, cards, identity: identity()};
}

const request: ProofRequest = {
  requestId: '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b',
  circuitId: 'mdl_kr_age',
  inputs: {circuitId: 'mdl_kr_age', scope: 'demo', label: '조건', conditions: [{kind: 'range' as const, digits: 'YYYYMMDD', from: '00000000', to: '20071027', group: 0}]},
  callbackUrl: 'https://stg-api.koreanproof.com/api/v1/proof/callback',
  dappName: '데모',
  createdAt: '2026-10-27T00:00:00.000Z',
};

const vault: Vault = verified([
  {type: 'comrc_v1_5', importedAt: 'x', importedFrom: IMPORT_ORIGIN, vcIds: VC_IDS, statusStatement: statementFor(VC_IDS, NOW_MS), fields: {name: '홍길동', birth: '19900101', address: '경기도 성남시', rrn: '9001011234567', ciSource: 'name_birth_rrn'}, signedClaims: KEPT},
]);

/** An Android-shaped package (every file copied out) whose files all match the pinned digests. */
function okStorage(pkg = new Map(PACKAGED_CIRCUIT_FILES.map((f) => [f.name, f.sha256]))): CircuitStorage {
  const files = new Map<string, string>();
  return {
    fs: {
      exists: async (p) => files.has(p),
      mkdir: async () => undefined,
      unlink: async (p) => void files.delete(p),
      move: async (a, b) => {
        files.set(b, files.get(a)!);
        files.delete(a);
      },
      sha256: async (p) => files.get(p)!,
    },
    packaged: {
      root: null,
      exists: async (name) => pkg.has(name),
      copyTo: async (name, dest) => void files.set(dest, pkg.get(name)!),
    },
    copyDir: '/d/circuit-files',
    legacyDirs: ['/d/circuits'],
  };
}

function setup(over: Partial<AnswerFlowDeps> = {}, replies: number[] = [200]) {
  const posts: Array<Record<string, unknown>> = [];
  const kv = memoryKv();
  const order: string[] = [];
  /** Every status server call, with how many relay posts had been made by then. */
  const statusServer = fakeStatusServer(IMPORT_ORIGIN, () => NOW_MS);
  const statusCalls: Array<{method: string; path: string; body: unknown; postsBefore: number}> = [];
  /** GET /sp/v1/issuer-tree: every call with the relay posts made by then; `answer` replaces the reply, `offline` drops it. */
  const treeServer = {calls: [] as number[], offline: false, answer: (): {status: number; body: unknown} => ({status: 200, body: issuerTreeAnswer()})};
  const serverFetch = statusServer.fetch;
  const statusFetch = (async (url: string, init?: RequestInit) => {
    if (url === `${IMPORT_ORIGIN}/sp/v1/issuer-tree`) {
      treeServer.calls.push(posts.length);
      if (treeServer.offline) throw new TypeError('Network request failed');
      const a = treeServer.answer();
      return {status: a.status, ok: a.status < 300, json: async () => a.body} as Response;
    }
    const r = await serverFetch(url, init);
    const last = statusServer.sent[statusServer.sent.length - 1];
    statusCalls.push({...last, postsBefore: posts.length});
    return r;
  }) as unknown as typeof fetch;
  const saved: Vault[] = [];
  const deps: AnswerFlowDeps = {
    relay: {
      fetch: (async (_u: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        posts.push(body);
        order.push(`post:${body.status}`);
        const status = replies.length > 1 ? replies.shift()! : replies[0];
        return {ok: status < 300, status, text: async () => ''} as Response;
      }) as unknown as typeof fetch,
      answered: createAnsweredStore(kv, () => Date.now()),
      log: () => undefined,
    },
    openVault: async () => {
      order.push('auth');
      return vault;
    },
    circuitFiles: okStorage(),
    prover: {
      generate: (_c, _s, inputs) => {
        order.push(`prove:${inputs.length}`);
        return new Uint8Array(64 + 4).buffer;
      },
      numPublicInputs: () => 2,
      split: () => ({proof: Uint8Array.from([0xab, 0xcd]).buffer, publicInputs: [Uint8Array.from([1]).buffer, Uint8Array.from([2]).buffer]}),
      readFile: async () => new ArrayBuffer(8),
      verify: (_c, full) => {
        order.push(`verify:${full.byteLength}`);
        return true;
      },
    },
    history: kv,
    now: () => new Date('2026-10-27T12:00:00Z'),
    yieldFrame: async () => undefined,
    log: () => undefined,
    importOrigin: IMPORT_ORIGIN,
    identityOrigin: IDENTITY_ORIGIN,
    statusRefresh: {fetch: statusFetch, serverOrigin: IMPORT_ORIGIN, sleep: async () => undefined, now: () => NOW_MS, log: () => undefined},
    saveVault: async (v) => void saved.push(v),
    ...over,
  };
  return {deps, posts, kv, order, statusCalls, saved, statusServer, treeServer};
}

beforeEach(() => resetClaimsForTests());

describe('approveAndProve', () => {
  test('re-authenticates before proving; sends generating then completed', async () => {
    const {deps, posts, order, kv} = setup();
    const steps: string[] = [];
    const r = await approveAndProve(deps, request, 'comrc_v1_5', (s) => steps.push(s));
    expect(r.ok).toBe(true);
    expect(order).toEqual(['auth', 'post:generating', 'prove:2917', 'verify:68', 'post:completed']);
    expect(steps).toEqual(['status', 'files', 'inputs', 'prove', 'verify', 'send']);
    expect(posts[1]).toEqual({
      requestId: request.requestId,
      circuit: 'mdl_kr_age',
      status: 'completed',
      proof: '0xabcd',
      publicInputs: ['0x01', '0x02'],
    });
    const h = await readHistory(kv);
    expect(h[0]).toMatchObject({requestId: request.requestId, result: 'sent', card: 'comrc_v1_5'});
    expect(JSON.stringify(h)).not.toContain('홍길동');
  });

  test('a cancelled prompt sends nothing', async () => {
    const {deps, posts} = setup({openVault: async () => Promise.reject(new AppError('E4001', 'cancel'))});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: false, code: 'E4001'});
    expect(posts).toHaveLength(0);
  });

  test('no card for the chosen type sends nothing (E2001)', async () => {
    const {deps, posts} = setup();
    expect(await approveAndProve(deps, request, 'comdl_v1_5', () => undefined)).toMatchObject({answered: false, code: 'E2001'});
    expect(posts).toHaveLength(0);
  });

  // The request's condition is the circuit's to decide: the card is proved
  // with, and the service is told when the condition is not met.
  describe('a card that does not meet the request\'s condition', () => {
    // Born 19900101: a range ending 1986 excludes it; the card's address is 경기도 성남시.
    const tooYoung = {...request, inputs: {circuitId: 'mdl_kr_age' as const, scope: 'd', label: '조건', conditions: [{kind: 'range' as const, digits: 'YYYYMMDD', from: '00000000', to: '19861027', group: 0}]}};
    // A birthday on 01.30 or an even birth year, in two groups: 1990-01-01 meets neither.
    const notBirthday = {
      ...request,
      inputs: {
        circuitId: 'mdl_kr_age' as const,
        scope: 'd',
        label: '1월 30일 생일 또는 짝수 해',
        conditions: [
          {kind: 'range' as const, digits: 'MMDD', from: '0130', to: '0130', group: 0},
          {kind: 'set' as const, digits: '___Y', allowed: [1, 3, 5, 7, 9], group: 1},
        ],
      },
    };
    const elsewhere = {...request, circuitId: 'mdl_kr_region' as const, inputs: {circuitId: 'mdl_kr_region' as const, scope: 'd', regions: [{area: '서울특별시'}]}};
    // No address on the card at all: the region request's condition is not met, and the service is told so.
    const noAddress = {...elsewhere, inputs: {...elsewhere.inputs, regions: [{area: '경기도'}]}};
    const failingProver = (deps: AnswerFlowDeps) => {
      deps.prover.generate = () => {
        throw new Error('Cannot satisfy constraint');
      };
    };

    test.each([['age', tooYoung], ['birthday or odd year', notBirthday], ['region', elsewhere]])('%s: proves, and the failure answers error E2002 with fixed text', async (_name, req) => {
      const {deps, posts, kv, order} = setup();
      failingProver(deps);
      const r = await approveAndProve(deps, req, 'comrc_v1_5', () => undefined);
      expect(r).toMatchObject({ok: false, answered: true, code: 'E2002'});
      expect(order).toContain('auth');
      expect(posts.map((p) => p.status)).toEqual(['generating', 'error']);
      expect(posts[1]).toMatchObject({status: 'error', errorCode: 'E2002', error: UNMET_CONDITION_TEXT});
      // Neither the birth date nor the address reaches the relay.
      const sent = JSON.stringify(posts);
      for (const secret of ['19900101', '경기도', '성남시', '홍길동']) expect(sent).not.toContain(secret);
      expect((await readHistory(kv))[0]).toMatchObject({result: 'failed', errorCode: 'E2002'});
    });

    test('a prover failure on a card that does meet the condition stays E2004', async () => {
      const {deps, posts} = setup();
      failingProver(deps);
      const meets = {...request, inputs: {circuitId: 'mdl_kr_age' as const, scope: 'd', label: '조건', conditions: [{kind: 'range' as const, digits: 'YYYYMMDD', from: '00000000', to: '20071208', group: 0}]}};
      const r = await approveAndProve(deps, meets, 'comrc_v1_5', () => undefined);
      expect(r).toMatchObject({answered: true, code: 'E2004'});
      expect(posts[1]).toMatchObject({status: 'error', errorCode: 'E2004'});
    });

    test('the circuit has the last word: a proof that does verify is sent as completed', async () => {
      const {deps, posts} = setup();
      const r = await approveAndProve(deps, tooYoung, 'comrc_v1_5', () => undefined);
      expect(r).toMatchObject({ok: true});
      expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
    });

    test('a card with no address asked for a region: answered E2002, the prover never runs', async () => {
      const {address: _a, ...fields} = vault.cards[0].fields;
      const {address: _c, ...claims} = KEPT;
      const {deps, posts, order} = setup({openVault: async () => verified([{...vault.cards[0], fields, signedClaims: claims}])});
      const r = await approveAndProve(deps, noAddress, 'comrc_v1_5', () => undefined);
      expect(r).toMatchObject({ok: false, answered: true, code: 'E2002'});
      expect(order.some((o) => o.startsWith('prove'))).toBe(false);
      expect(posts[1]).toMatchObject({status: 'error', errorCode: 'E2002', error: UNMET_CONDITION_TEXT});
    });

    test('decline still answers cancelled', async () => {
      const {deps, posts} = setup();
      await decline(deps, tooYoung, 'The person declined the request', 'comrc_v1_5');
      expect(posts.map((p) => p.status)).toEqual(['cancelled']);
    });
  });

  test('a proof the phone does not verify is never sent: error E2004 instead', async () => {
    for (const verify of [() => false, () => { throw new Error('VerifyError'); }]) {
      resetClaimsForTests();
      const {deps, posts} = setup();
      deps.prover.verify = verify;
      const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
      expect(r).toMatchObject({ok: false, answered: true, code: 'E2004'});
      expect(posts.map((p) => p.status)).toEqual(['generating', 'error']);
      expect(posts.some((p) => 'proof' in p)).toBe(false);
    }
  });

  test('prover failure answers error E2004 exactly once', async () => {
    const {deps, posts, kv} = setup();
    deps.prover.generate = () => {
      throw new Error('NoirError');
    };
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: true, code: 'E2004'});
    expect(posts.map((p) => p.status)).toEqual(['generating', 'error']);
    expect(posts[1]).toMatchObject({errorCode: 'E2004'});
    expect((await readHistory(kv))[0]).toMatchObject({result: 'failed', errorCode: 'E2004'});
  });

  test('a circuit file that does not match its pinned digest answers error E2003 and is never proved with', async () => {
    const pkg = new Map(PACKAGED_CIRCUIT_FILES.map((f) => [f.name, f.sha256]));
    pkg.set('mdl_kr_age.json', 'f'.repeat(64));
    const {deps, posts, order} = setup({circuitFiles: okStorage(pkg)});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({answered: true, code: 'E2003'});
    expect(r.ok === false && r.detail).toMatch(/^mdl_kr_age\.json: copied digest f{64} is not the pinned [0-9a-f]{64}$/);
    expect(posts[1]).toMatchObject({status: 'error', errorCode: 'E2003'});
    expect(order.filter((o) => o.startsWith('prove') || o.startsWith('verify'))).toEqual([]);
  });

  test('a circuit file missing from the app package answers error E2003 naming it', async () => {
    const pkg = new Map(PACKAGED_CIRCUIT_FILES.map((f) => [f.name, f.sha256]));
    pkg.delete('mdl_kr_ownership_age.srs');
    const {deps, posts, order} = setup({circuitFiles: okStorage(pkg)});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({answered: true, code: 'E2003', detail: 'circuit file mdl_kr_ownership_age.srs is not in the app package'});
    expect(posts[1]).toMatchObject({status: 'error', errorCode: 'E2003'});
    expect(order.filter((o) => o.startsWith('prove'))).toEqual([]);
  });

  test('relay refuses the proof: the person sees why', async () => {
    const expired = setup({}, [200, 409]);
    expect(await approveAndProve(expired.deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({answered: true, code: 'E1007'});
    resetClaimsForTests();
    const down = setup({}, [500]);
    expect(await approveAndProve(down.deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({answered: true, code: 'E3003'});
  });

  test('decline sends cancelled once and records it', async () => {
    const {deps, posts, kv} = setup();
    await decline(deps, request, 'The person declined the request', 'comrc_v1_5');
    await decline(deps, request, 'again', 'comrc_v1_5');
    expect(posts).toEqual([{requestId: request.requestId, circuit: 'mdl_kr_age', status: 'cancelled', error: 'The person declined the request'}]);
    expect(await readHistory(kv)).toHaveLength(1);
  });
});

describe('one approval per request', () => {
  test('a double approve sends one generating and one completed answer', async () => {
    const {deps, posts, order} = setup();
    const [a, b] = await Promise.all([
      approveAndProve(deps, request, 'comrc_v1_5', () => undefined),
      approveAndProve(deps, request, 'comrc_v1_5', () => undefined),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(b).toMatchObject({ok: false, inProgress: true, code: 'E1007'});
    expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
    expect(order.filter((o) => o === 'auth')).toHaveLength(1);
  });

  test('after an approval ends, approving the answered request again sends nothing new', async () => {
    const {deps, posts, order} = setup();
    await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    order.length = 0;
    const again = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(again).toMatchObject({ok: false, answered: true, code: 'E1007'});
    expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
    expect(order).toEqual([]);
  });
});

describe('a card and a verification from another environment', () => {
  const card = {type: 'comrc_v1_5' as const, importedAt: 'x', importedFrom: IMPORT_ORIGIN, vcIds: VC_IDS, fields: {name: '홍길동', birth: '19900101', address: '경기도 성남시', rrn: '9001011234567', ciSource: 'name_birth_rrn'}, signedClaims: KEPT};

  test.each([
    ['another server', 'https://stg-api.example.test'],
    ['the same host on http', 'http://api.example.test'],
    ['a trailing slash', `${IMPORT_ORIGIN}/`],
    ['upper case', IMPORT_ORIGIN.toUpperCase()],
  ])('card imported through %s: E2005 after the prompt, nothing sent, nothing proved', async (_label, from) => {
    const {deps, posts, order} = setup({openVault: async () => verified([{...card, importedFrom: from}])});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: false, code: 'E2005'});
    expect(posts).toHaveLength(0);
    expect(order).toEqual([]);
  });

  test('a card stored before the server was recorded: E2005', async () => {
    const {importedFrom: _drop, ...legacy} = card;
    const {deps, posts} = setup({openVault: async () => verified([legacy])});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2005'});
    expect(posts).toHaveLength(0);
  });

  test('a verification from another server, or with no server recorded, counts as none: E7006', async () => {
    const {origin: _drop, ...noOrigin} = identity();
    for (const record of [{...identity(), origin: 'https://stg-api.example.test'}, noOrigin]) {
      const {deps, posts} = setup({openVault: async () => ({v: 1, cards: [card], identity: record})});
      expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E7006'});
      expect(posts).toHaveLength(0);
    }
  });

  test('the card and the verification from this build\'s servers prove', async () => {
    const {deps} = setup({openVault: async () => verified([card])});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
  });
});

describe('phone identity verification before any proof', () => {
  const card = {type: 'comrc_v1_5' as const, importedAt: 'x', importedFrom: IMPORT_ORIGIN, vcIds: VC_IDS, fields: {name: '홍길동', birth: '19900101', address: '경기도 성남시', rrn: '9001011234567', ciSource: 'name_birth_rrn'}, signedClaims: KEPT};
  const at = (ms: number) => new Date(ms).toISOString();

  test('no verification: E7006 after the prompt, nothing sent, nothing proved', async () => {
    const {deps, posts, order} = setup({openVault: async () => ({v: 1, cards: [card]})});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: false, code: 'E7006'});
    expect(posts).toHaveLength(0);
    expect(order).toEqual([]);
  });

  test.each([
    ['expired 1 s ago', NOW_MS - 1000, 'E7006'],
    ['expiresAt exactly now', NOW_MS, 'E7006'],
    ['1 ms left', NOW_MS + 1, null],
    ['1 s left', NOW_MS + 1000, null],
  ])('%s', async (_label, expiresMs, code) => {
    const record = identity({issuedAt: at(NOW_MS - 3600_000), expiresAt: at(expiresMs)});
    const {deps, posts} = setup({openVault: async () => ({v: 1, cards: [card], identity: record})});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    if (code === null) {
      expect(r).toMatchObject({ok: true});
    } else {
      expect(r).toMatchObject({ok: false, answered: false, code});
      expect(posts).toHaveLength(0);
    }
  });

  test.each([
    ['another name', {name: '김철수'}],
    ['another birth date', {birth: '19900102'}],
    ['the same name with a space', {name: '홍 길동'}],
    ['the same name with a trailing space', {name: '홍길동 '}],
    ['an emoji added', {name: '홍길동😀'}],
  ])('a verification of another person (%s): E7005, nothing sent, no field value in the detail', async (_label, over) => {
    const {deps, posts} = setup({openVault: async () => ({v: 1, cards: [card], identity: identity(over)})});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: false, code: 'E7005'});
    expect(posts).toHaveLength(0);
    if (!r.ok) for (const v of ['홍길동', '김철수', '19900101', '19900102']) expect(r.detail).not.toContain(v);
  });

  test('the card name decomposed (NFD) and the verification composed (NFC) are the same person', async () => {
    const name = '홍길동'.normalize('NFD');
    const nfd = {...card, fields: {...card.fields, name}, signedClaims: keptFor({...card.fields, name})};
    const {deps} = setup({openVault: async () => ({v: 1, cards: [nfd], identity: identity()})});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
  });

  test('Korean, Latin with spaces and emoji names match exactly', async () => {
    for (const name of ['HONG GIL DONG', 'Kim 😀 김', '남궁 민수']) {
      resetClaimsForTests();
      const c = {...card, fields: {...card.fields, name}, signedClaims: keptFor({...card.fields, name})};
      const {deps} = setup({openVault: async () => ({v: 1, cards: [c], identity: identity({name})})});
      expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
    }
  });

  test('the check reads the vault the prompt just opened, not an earlier one', async () => {
    let reads = 0;
    const {deps} = setup({
      openVault: async () => {
        reads++;
        return {v: 1, cards: [card]};
      },
    });
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({code: 'E7006'});
    expect(reads).toBe(1);
  });
});

describe('the status statement at proof time', () => {
  const card = {type: 'comrc_v1_5' as const, importedAt: 'x', importedFrom: IMPORT_ORIGIN, vcIds: VC_IDS, fields: {name: '홍길동', birth: '19900101', address: '경기도 성남시', rrn: '9001011234567', ciSource: 'name_birth_rrn'}, signedClaims: KEPT};
  const credentialCalls = (calls: Array<{path: string}>) => calls.filter((c) => c.path === '/sp/v1/credential-status');

  test('a statement valid today: no status call at all, the proof proceeds (the status step fetches only the issuer keys)', async () => {
    const steps: string[] = [];
    const {deps, posts, statusCalls, saved, treeServer} = setup({openVault: async () => verified([{...card, statusStatement: statementFor(VC_IDS, NOW_MS)}])});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', (s) => void steps.push(s))).toMatchObject({ok: true});
    expect(statusCalls).toEqual([]);
    expect(treeServer.calls).toEqual([0]);
    expect(steps.slice(0, 2)).toEqual(['status', 'files']);
    expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
    expect(saved).toEqual([]);
  });

  test('two proofs on one valid statement make no calls (never one per proof)', async () => {
    const {deps, statusCalls} = setup({openVault: async () => verified([{...card, statusStatement: statementFor(VC_IDS, NOW_MS)}])});
    await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    resetClaimsForTests();
    await approveAndProve(deps, {...request, requestId: '4f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5c'}, 'comrc_v1_5', () => undefined);
    expect(statusCalls).toEqual([]);
  });

  test.each([
    ['missing', undefined],
    ['expired yesterday', statementFor(VC_IDS, NOW_MS - 7 * 86_400_000)],
    ['not yet valid', statementFor(VC_IDS, NOW_MS + 86_400_000)],
  ])('a statement %s: refreshed first (status step), stored, then proved; ids only, before the relay hears anything', async (_label, statusStatement) => {
    const steps: string[] = [];
    const {deps, posts, statusCalls, saved} = setup({openVault: async () => verified([{...card, ...(statusStatement && {statusStatement})}])});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', (s) => void steps.push(s))).toMatchObject({ok: true});
    expect(steps.slice(0, 2)).toEqual(['status', 'files']);
    expect(credentialCalls(statusCalls)).toEqual([{method: 'POST', path: '/sp/v1/credential-status', body: {vcIds: VC_IDS}, postsBefore: 0}]);
    expect(JSON.stringify(statusCalls)).not.toMatch(/홍길동|19900101|9001011234567|성남/);
    expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
    expect(saved).toHaveLength(1);
    expect(saved[0].cards[0].statusStatement).toMatchObject({notBefore: '20261027', notAfter: '20261102'});
    expect(saved[0].identity).toBeDefined();
  });

  test('revoked: E2006, the card is DELETED, nothing sent, nothing proved', async () => {
    const {deps, posts, order, saved, statusServer} = setup({openVault: async () => verified([card])});
    statusServer.statuses.set(VC_IDS[1], 'SUSPEND');
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: false, code: 'E2006'});
    expect(posts).toHaveLength(0);
    expect(order).toEqual([]);
    expect(saved).toHaveLength(1);
    expect(saved[0].cards).toEqual([]);
    // the identity verification is kept
    expect(saved[0].identity).toBeDefined();
  });

  test('a deletion that fails to save still stops the proof with E2006', async () => {
    const {deps, posts, statusServer} = setup({openVault: async () => verified([card]), saveVault: async () => Promise.reject(new Error('keychain write failed'))});
    statusServer.statuses.set(VC_IDS[0], 'REMOVE');
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2006'});
    expect(posts).toHaveLength(0);
  });

  test('a new statement that fails to save does not stop the proof (it is fetched again next time)', async () => {
    const {deps, posts} = setup({openVault: async () => verified([card]), saveVault: async () => Promise.reject(new Error('keychain write failed'))});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
    expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
  });

  test.each([
    ['no network', (s: ReturnType<typeof fakeStatusServer>) => void (s.offline = true)],
    ['the server cannot sign (502)', (s: ReturnType<typeof fakeStatusServer>) => void (s.override = () => ({status: 502, body: {reason: 'status_unavailable'}}))],
    ['a malformed answer', (s: ReturnType<typeof fakeStatusServer>) => void (s.override = () => ({status: 200, body: {accepted: true}}))],
  ])('%s: E2007, retryable, the card kept, nothing sent, nothing proved', async (_label, breakIt) => {
    const {deps, posts, order, saved, statusServer} = setup({openVault: async () => verified([card])});
    breakIt(statusServer);
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({ok: false, answered: false, code: 'E2007'});
    expect(posts).toHaveLength(0);
    expect(order).toEqual([]);
    expect(saved).toEqual([]);
    // the same request, retried once the server answers, proves
    statusServer.offline = false;
    statusServer.override = null;
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
  });

  test('a card without credential ids: E2008 (import again), no call, nothing sent', async () => {
    const {vcIds: _drop, ...legacy} = card;
    const {deps, posts, statusCalls} = setup({openVault: async () => verified([legacy])});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2008'});
    expect(statusCalls).toEqual([]);
    expect(posts).toHaveLength(0);
  });

  test('a card refused earlier (another environment) is never checked', async () => {
    const {deps, statusCalls} = setup({openVault: async () => verified([{...card, importedFrom: 'https://stg-api.example.test'}])});
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({code: 'E2005'});
    expect(statusCalls).toEqual([]);
  });
});

describe('the signed entries and the accepted issuer keys at proof time', () => {
  const card = vault.cards[0];
  const age = request;
  const region = {...request, circuitId: 'mdl_kr_region' as const, inputs: {circuitId: 'mdl_kr_region' as const, scope: 'd', regions: [{area: '경기도'}]}};
  const ownership = {...request, circuitId: 'mdl_kr_ownership' as const, inputs: {circuitId: 'mdl_kr_ownership' as const, scope: 'd'}};

  test.each([['age', age, 2917], ['ownership', ownership, 2743], ['region', region, 4731]])(
    '%s: the issuer keys are fetched once, before the relay hears anything, and the inputs have the circuit\'s length',
    async (_l, req, length) => {
      const {deps, posts, order, treeServer} = setup();
      expect(await approveAndProve(deps, req as ProofRequest, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
      expect(treeServer.calls).toEqual([0]);
      expect(order).toContain(`prove:${length}`);
      expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
    },
  );

  test('a card imported before entries were kept: E2005 (import again), no call, nothing sent', async () => {
    const {signedClaims: _drop, ...old} = card;
    const {deps, posts, order, treeServer, statusCalls} = setup({openVault: async () => verified([old])});
    expect(await approveAndProve(deps, age, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2005'});
    expect(treeServer.calls).toEqual([]);
    expect(statusCalls).toEqual([]);
    expect(posts).toHaveLength(0);
    expect(order).toEqual([]);
  });

  test.each([
    ['no network (three tries)', (t: {offline: boolean}) => void (t.offline = true), 3],
    ['an HTTP error', (t: {answer: () => unknown}) => void (t.answer = () => ({status: 503, body: {reason: 'unavailable'}})), 1],
    ['a malformed answer', (t: {answer: () => unknown}) => void (t.answer = () => ({status: 200, body: {root: '0x1', depth: 9, leaves: []}})), 1],
    ['leaves that do not hash to the root', (t: {answer: () => unknown}) => void (t.answer = () => ({status: 200, body: {...issuerTreeAnswer(), root: issuerTreeAnswer(false).root}})), 1],
  ])('%s: E2009, retryable, nothing sent, nothing proved', async (_l, breakIt, calls) => {
    const {deps, posts, order, treeServer} = setup();
    breakIt(treeServer as never);
    expect(await approveAndProve(deps, age, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2009'});
    expect(treeServer.calls).toHaveLength(calls);
    expect(posts).toHaveLength(0);
    expect(order).toEqual(['auth']);
    treeServer.offline = false;
    treeServer.answer = () => ({status: 200, body: issuerTreeAnswer()});
    expect(await approveAndProve(deps, age, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
  });

  test('an issuer key that is not in the accepted tree: E2010, nothing sent', async () => {
    const {deps, posts, treeServer} = setup();
    treeServer.answer = () => ({status: 200, body: issuerTreeAnswer(false)});
    expect(await approveAndProve(deps, age, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2010'});
    expect(posts).toHaveLength(0);
  });

  test('an entry that expired: E2011, nothing sent', async () => {
    const expired = keptFor({name: '홍길동', birth: '19900101', address: '경기도 성남시'});
    const birth = edited(expired.birth, (e) => void (e.expirationDate = '2026-10-26T23:59:59'));
    const {deps, posts} = setup({openVault: async () => verified([{...card, signedClaims: {...expired, birth}}])});
    expect(await approveAndProve(deps, age, 'comrc_v1_5', () => undefined)).toMatchObject({ok: false, answered: false, code: 'E2011'});
    expect(posts).toHaveLength(0);
  });

  test('a cached statement signed over the earlier layout fails local verification and is fetched again, then proved', async () => {
    const nb = '20261027';
    const na = '20261102';
    const oldSig = (id: string) => {
      const msg = Uint8Array.from([...statusMessage(id, nb, na).subarray(0, 48), ...new TextEncoder().encode(nb + na)]);
      const sig = p256.sign(sha256(msg), STATUS_SECRET, {prehash: false, lowS: true});
      return `${sig.r.toString(16).padStart(64, '0')}${sig.s.toString(16).padStart(64, '0')}`;
    };
    const stale = {keyId: STATUS_KEY_ID, publicKey: STATUS_PUBLIC, notBefore: nb, notAfter: na, signatures: VC_IDS.map(oldSig)};
    const {deps, posts, statusCalls, saved} = setup({openVault: async () => verified([{...card, statusStatement: stale}])});
    expect(await approveAndProve(deps, age, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
    expect(statusCalls.filter((c) => c.path === '/sp/v1/credential-status')).toHaveLength(1);
    expect(saved[0].cards[0].statusStatement!.signatures).not.toEqual(stale.signatures);
    expect(posts.map((p) => p.status)).toEqual(['generating', 'completed']);
  });

  test('nothing from the card reaches the issuer-key request or the relay', async () => {
    const {deps, posts} = setup();
    const urls: string[] = [];
    const f = deps.statusRefresh.fetch;
    deps.statusRefresh = {...deps.statusRefresh, fetch: (async (u: string, init?: RequestInit) => {
      urls.push(`${u} ${init?.body ?? ''}`);
      return f(u, init);
    }) as unknown as typeof fetch};
    await approveAndProve(deps, age, 'comrc_v1_5', () => undefined);
    expect(urls).toEqual([`${IMPORT_ORIGIN}/sp/v1/issuer-tree `]);
    expect(JSON.stringify(posts)).not.toMatch(/홍길동|19900101|성남|did:kr/);
  });
});
