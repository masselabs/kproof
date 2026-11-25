import {AppError} from '../../errors';
import {PACKAGED_CIRCUIT_FILES} from '../../config/circuits';
import type {ProofRequest} from '../../domain/request';
import {approveAndProve, decline, type AnswerFlowDeps} from '../answerFlow';
import {readHistory} from '../history';
import {createAnsweredStore} from '../answeredStore';
import {resetClaimsForTests} from '../relayAnswer';
import type {CircuitStorage} from '../circuitFiles';
import type {Vault} from '../vault';
import {memoryKv} from '../../testing/memoryKv';

const request: ProofRequest = {
  requestId: '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b',
  circuitId: 'mdl_kr_age',
  inputs: {circuitId: 'mdl_kr_age', scope: 'demo', ageThreshold: 19},
  callbackUrl: 'https://stg-api.koreanproof.com/api/v1/proof/callback',
  dappName: '데모',
  createdAt: '2026-10-27T00:00:00.000Z',
};

const vault: Vault = {
  v: 1,
  cards: [{type: 'comrc_v1_5', importedAt: 'x', fields: {name: '홍길동', birth: '19900101', address: '경기도 성남시', rrn: '9001011234567', ciSource: 'name_birth_rrn'}}],
};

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
    // A row for real users; the test row is set where a test needs it.
    ciSlotPrecedence: ['name_birth_rrn', 'ci'],
    ...over,
  };
  return {deps, posts, kv, order};
}

beforeEach(() => resetClaimsForTests());

describe('approveAndProve', () => {
  test('re-authenticates before proving; sends generating then completed', async () => {
    const {deps, posts, order, kv} = setup();
    const steps: string[] = [];
    const r = await approveAndProve(deps, request, 'comrc_v1_5', (s) => steps.push(s));
    expect(r.ok).toBe(true);
    expect(order).toEqual(['auth', 'post:generating', 'prove:162', 'verify:68', 'post:completed']);
    expect(steps).toEqual(['files', 'inputs', 'prove', 'verify', 'send']);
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

  test('a card that cannot satisfy the request sends nothing (E2002)', async () => {
    const {deps, posts} = setup();
    const r = await approveAndProve(deps, {...request, inputs: {circuitId: 'mdl_kr_age', scope: 'd', ageThreshold: 40}}, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({answered: false, code: 'E2002'});
    expect(posts).toHaveLength(0);
  });

  test('a card whose ci-slot material is missing, unknown or no longer selected must be imported again: nothing is sent (E2005)', async () => {
    const base = {name: '홍길동', birth: '19900101', address: '경기도 성남시'};
    const CI = `${'C'.repeat(86)}==`;
    const cards: Array<Record<string, string>> = [
      {...base, rrn: '9001011234567'}, // no recorded material
      {...base, ci: CI}, // an older card: CI, no recorded material
      {...base, rrn: '9001011234567', ciSource: '__proto__'},
      {...base, rrn: '9001011234567', ciSource: 'name_birth'}, // a material that does not exist
      {...base, rrn: '9001011234567', ci: CI, ciSource: 'ci'}, // recorded CI, fields now select the registration number
      {...base, ciSource: 'name_birth_rrn'}, // recorded registration number, none stored
      {...base, ciSource: 'ci'}, // recorded CI, none stored
      {...base, rrn: '9001021234567', ciSource: 'name_birth_rrn'}, // registration number for another birth date
    ];
    for (const fields of cards) {
      for (const inputs of [
        {circuitId: 'mdl_kr_ownership' as const, scope: 'd'},
        {circuitId: 'mdl_kr_age' as const, scope: 'd', ageThreshold: 19},
        {circuitId: 'mdl_kr_region' as const, scope: 'd', targetRegion: '경기도'},
      ]) {
        const {deps, posts} = setup({openVault: async () => ({v: 1, cards: [{type: 'comrc_v1_5', importedAt: 'x', fields}]})});
        const r = await approveAndProve(deps, {...request, circuitId: inputs.circuitId, inputs} as ProofRequest, 'comrc_v1_5', () => undefined);
        expect(r).toMatchObject({answered: false, code: 'E2005'});
        expect(posts).toHaveLength(0);
        if (!r.ok) for (const v of ['홍길동', '9001011234567', '9001021234567', CI]) expect(r.detail).not.toContain(v);
      }
    }
  });

  test('a name + birth card proves in a test environment, with the tagged hash in the ci input', async () => {
    const fields = {name: '홍길동', birth: '19900101', address: '경기도 성남시', ciSource: 'name_birth_test'};
    const {deps, posts} = setup({
      ciSlotPrecedence: ['name_birth_rrn', 'ci', 'name_birth_test'],
      openVault: async () => ({v: 1, cards: [{type: 'comrc_v1_5', importedAt: 'x', fields}]}),
    });
    const seen: string[][] = [];
    const generate = deps.prover.generate;
    deps.prover.generate = (json, srs, flat, vk) => {
      seen.push(flat);
      return generate(json, srs, flat, vk);
    };
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
    const slot = seen[0].slice(66, 154).map(Number);
    // domain/__tests__/ciSlot.test.ts holds the independently computed vector for this name and birth.
    expect(Buffer.from(slot).toString('hex')).toBe(`024b900a7324c9c73cf4e785a079776399869af3af8c0e16562fe09c7cbe6088ef${'00'.repeat(55)}`);
    expect(posts.map((p) => p.status)).toContain('completed');
  });

  test('the same name + birth card in an environment that does not accept it: E2005, nothing sent', async () => {
    const fields = {name: '홍길동', birth: '19900101', address: '경기도 성남시', ciSource: 'name_birth_test'};
    const {deps, posts} = setup({openVault: async () => ({v: 1, cards: [{type: 'comrc_v1_5', importedAt: 'x', fields}]})});
    const r = await approveAndProve(deps, request, 'comrc_v1_5', () => undefined);
    expect(r).toMatchObject({answered: false, code: 'E2005'});
    expect(posts).toHaveLength(0);
    if (!r.ok) expect(r.detail).not.toContain('홍길동');
  });

  test('a CI card proves with the CI itself in the ci input', async () => {
    const CI = `${'C'.repeat(86)}==`;
    const {deps} = setup({openVault: async () => ({v: 1, cards: [{type: 'comrc_v1_5', importedAt: 'x', fields: {name: '홍길동', birth: '19900101', ci: CI, ciSource: 'ci'}}]})});
    const seen: string[][] = [];
    const generate = deps.prover.generate;
    deps.prover.generate = (json, srs, flat, vk) => {
      seen.push(flat);
      return generate(json, srs, flat, vk);
    };
    expect(await approveAndProve(deps, request, 'comrc_v1_5', () => undefined)).toMatchObject({ok: true});
    expect(String.fromCharCode(...seen[0].slice(66, 154).map(Number))).toBe(CI);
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
