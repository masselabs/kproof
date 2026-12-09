import { describe, expect, it, vi } from 'vitest';
import { CIRCUITS, NETWORKS, type CircuitId } from '../circuits';
import { checkAnswer, encodeVerifyCall, readBytes, regionEntryHash, regionSetBytes, regionSetHash, scopeHash, verifyAnswer, verifyOnChain } from '../verify';
import type { RegionArea } from '../requests';
import { conditionSetHash, type BirthCondition } from '../conditions';

const word = (n: number | bigint) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const byteWords = (b: Uint8Array) => Array.from(b, (x) => word(x));
const PROOF = '0x' + 'ab'.repeat(200);
const NULLIFIER = new Uint8Array(32).map((_, i) => i + 1);

function rpc(result: string | { error: string }) {
  return vi.fn().mockResolvedValue(new Response(JSON.stringify(typeof result === 'string' ? { jsonrpc: '2.0', id: 1, result } : { jsonrpc: '2.0', id: 1, error: { message: result.error } }), { status: 200 }));
}
const TRUE = '0x' + '0'.repeat(63) + '1';
const FALSE = '0x' + '0'.repeat(64);

const BORN_1985: BirthCondition[] = [{ kind: 'range', digits: 'YYYYMMDD', from: '19850101', to: '19851231', group: 0 }];
function ageAnswer(over: { scope?: string; conditions?: BirthCondition[] } = {}) {
  return {
    status: 'completed', circuit: 'mdl_kr_age', proof: PROOF,
    publicInputs: [...byteWords(scopeHash(over.scope ?? 's')), ...byteWords(NULLIFIER), ...byteWords(conditionSetHash(over.conditions ?? BORN_1985))],
  };
}
function regionAnswer(regions: RegionArea[]) {
  return {
    status: 'completed', circuit: 'mdl_kr_region', proof: PROOF,
    publicInputs: [...byteWords(scopeHash('s')), ...byteWords(NULLIFIER), ...byteWords(regionSetHash(regions))],
  };
}
function ownershipAnswer() {
  return {
    status: 'completed', circuit: 'mdl_kr_ownership', proof: PROOF,
    publicInputs: [...byteWords(scopeHash('s')), ...byteWords(NULLIFIER), word(0), ...byteWords(new Uint8Array(32))],
  };
}
const ageRequest = { circuitId: 'mdl_kr_age' as CircuitId, inputs: { scope: 's', label: '1985년생', conditions: BORN_1985 } };
const failed = (o: { checks: { name: string; ok: boolean }[] }) => o.checks.filter((c) => !c.ok).map((c) => c.name);

describe('verifyAnswer: a correct answer', () => {
  it('passes every check, reads the nullifier, and asks the pinned verifier with the exact call', async () => {
    const fetchImpl = rpc(TRUE);
    const out = await verifyAnswer(ageRequest, ageAnswer(), { environment: 'staging', fetchImpl });
    expect(out.valid).toBe(true);
    expect(out.checks.map((c) => c.name)).toEqual(['status', 'circuit', 'public_input_count', 'public_input_format', 'scope', 'birth_conditions', 'on_chain']);
    expect(out.nullifier).toBe('0x' + Array.from(NULLIFIER, (x) => x.toString(16).padStart(2, '0')).join(''));
    expect(out.issuerVerified).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(NETWORKS.staging.rpcUrl);
    const body = JSON.parse(init.body);
    expect(body.method).toBe('eth_call');
    expect(body.params[0].to).toBe(NETWORKS.staging.verifiers.mdl_kr_age);
    expect(body.params[0].data).toBe(encodeVerifyCall(PROOF, ageAnswer().publicInputs));
  });

  it.each(['서울특별시', '전북특별자치도', '제주특별자치도'])('region %s verifies', async (region) => {
    const regions = [{ area: region }];
    const out = await verifyAnswer({ circuitId: 'mdl_kr_region', inputs: { scope: 's', regions } }, regionAnswer(regions), { environment: 'staging', fetchImpl: rpc(TRUE) });
    expect(out.valid).toBe(true);
  });

  it('a list of areas with dongs verifies, whatever order the service lists them in', async () => {
    const regions = [{ area: '서울특별시 강남구', dong: '역삼동' }, { area: '경기도 성남시', dong: '정자동' }];
    const reversed = [...regions].reverse();
    const out = await verifyAnswer({ circuitId: 'mdl_kr_region', inputs: { scope: 's', regions: reversed } }, regionAnswer(regions), { environment: 'staging', fetchImpl: rpc(TRUE) });
    expect(out.checks.filter((c) => !c.ok)).toEqual([]);
    expect(out.valid).toBe(true);
  });

  it('ownership verifies', async () => {
    const out = await verifyAnswer({ circuitId: 'mdl_kr_ownership', inputs: { scope: 's' } }, ownershipAnswer(), { environment: 'staging', fetchImpl: rpc(TRUE) });
    expect(out.valid).toBe(true);
    expect(out.checks.find((c) => c.name === 'anonymous')).toMatchObject({ ok: true });
  });

  describe('an ownership answer must be anonymous: no attribute compared, no commitment', () => {
    const ownershipRequest = { circuitId: 'mdl_kr_ownership' as CircuitId, inputs: { scope: 's' } };
    const withFlags = (flags: number) => {
      const a = ownershipAnswer();
      a.publicInputs[64] = word(flags);
      return a;
    };
    const withCommitByte = (i: number) => {
      const a = ownershipAnswer();
      a.publicInputs[65 + i] = word(1);
      return a;
    };
    it.each([1, 2, 4, 8, 15, 255])('attribute flags %i are refused, even with a true on-chain answer', async (flags) => {
      const out = await verifyAnswer(ownershipRequest, withFlags(flags), { environment: 'staging', fetchImpl: rpc(TRUE) });
      expect(out.valid).toBe(false);
      expect(failed(out)).toEqual(['anonymous']);
    });
    it.each([0, 31])('a non-zero commitment byte %i is refused', async (i) => {
      const out = await verifyAnswer(ownershipRequest, withCommitByte(i), { environment: 'staging', fetchImpl: rpc(TRUE) });
      expect(failed(out)).toEqual(['anonymous']);
    });
    it('checkAnswer makes the same check without the network', () => {
      expect(failed(checkAnswer(ownershipRequest, withFlags(1), { environment: 'staging' }))).toEqual(['anonymous']);
      expect(checkAnswer(ownershipRequest, ownershipAnswer(), { environment: 'staging' }).checks.map((c) => c.name)).toEqual([
        'status', 'circuit', 'public_input_count', 'public_input_format', 'scope', 'anonymous',
      ]);
    });
    it('age and region answers get no anonymous check', async () => {
      const out = await verifyAnswer(ageRequest, ageAnswer(), { environment: 'staging', fetchImpl: rpc(TRUE) });
      expect(out.checks.map((c) => c.name)).not.toContain('anonymous');
    });
  });

  it('a Korean/emoji scope hashes as UTF-8', async () => {
    const scope = '서비스-😀';
    const out = await verifyAnswer({ circuitId: 'mdl_kr_age', inputs: { scope, label: '1985년생', conditions: BORN_1985 } }, ageAnswer({ scope }), { environment: 'staging', fetchImpl: rpc(TRUE) });
    expect(out.valid).toBe(true);
  });
});

describe('verifyAnswer: refusals name the reason', () => {
  const run = (answer: object, req: { circuitId: CircuitId; inputs: Record<string, unknown> } = ageRequest, fetchImpl = rpc(TRUE)) =>
    verifyAnswer(req, answer as never, { environment: 'staging', fetchImpl });

  it('a different scope', async () => {
    const out = await run(ageAnswer({ scope: 'other' }));
    expect(out.valid).toBe(false);
    expect(failed(out)).toEqual(['scope']);
  });

  const age = (conditions: BirthCondition[], label: unknown) => ({ circuitId: 'mdl_kr_age' as CircuitId, inputs: { scope: 's', label, conditions } });
  const born = (from: string, to: string, group = 0): BirthCondition => ({ kind: 'range', digits: 'YYYYMMDD', from, to, group });

  it.each([
    ['an earlier start', [born('19800101', '19851231')]],
    ['a later end', [born('19850101', '19861231')]],
    ['an open start', [born('00000000', '19851231')]],
    ['another group number', [born('19850101', '19851231', 1)]],
    ['one condition more', [...BORN_1985, { kind: 'range', digits: 'MM', from: '01', to: '01', group: 0 } as BirthCondition]],
  ])('conditions with %s than the request asked', async (_label, conditions) => {
    expect(failed(await run(ageAnswer({ conditions }), ageRequest))).toEqual(['birth_conditions']);
  });

  it('the same conditions in another order are another request', async () => {
    const two: BirthCondition[] = [...BORN_1985, { kind: 'set', digits: '___Y', allowed: [5], group: 1 }];
    expect((await run(ageAnswer({ conditions: two }), age(two, '조건'))).valid).toBe(true);
    expect(failed(await run(ageAnswer({ conditions: [two[1]!, two[0]!] }), age(two, '조건')))).toEqual(['birth_conditions']);
  });

  it('a request without a label, or with malformed conditions, fails the check', async () => {
    expect(failed(await run(ageAnswer(), age(BORN_1985, '')))).toEqual(['birth_conditions']);
    expect(failed(await run(ageAnswer(), age(BORN_1985, undefined)))).toEqual(['birth_conditions']);
    expect(failed(await run(ageAnswer(), age([born('1985', '1986')], '조건')))).toEqual(['birth_conditions']);
    expect(failed(await run(ageAnswer(), age([], '조건')))).toEqual(['birth_conditions']);
  });

  it('a different region, a different list, a list one area short, and the retired name 전라북도', async () => {
    const req = (regions: unknown) => ({ circuitId: 'mdl_kr_region' as CircuitId, inputs: { scope: 's', regions } });
    expect(failed(await run(regionAnswer([{ area: '서울특별시' }]), req([{ area: '전북특별자치도' }])))).toEqual(['region']);
    const two = [{ area: '서울특별시 강남구' }, { area: '경기도 성남시' }];
    expect(failed(await run(regionAnswer(two), req(two.slice(0, 1))))).toEqual(['region']);
    expect(failed(await run(regionAnswer([{ area: '경기도 성남시', dong: '정자동' }]), req([{ area: '경기도 성남시' }])))).toEqual(['region']);
    expect(failed(await run(regionAnswer([{ area: '서울특별시' }]), req([{ area: '전라북도' }])))).toEqual(['region']);
  });

  it('an answer for another circuit', async () => {
    expect(failed(await run({ ...ageAnswer(), circuit: 'mdl_kr_region' }))).toContain('circuit');
  });

  it.each(['error', 'cancelled', 'expired', 'pending'])('status %s stops before anything else', async (status) => {
    const fetchImpl = rpc(TRUE);
    const out = await run({ ...ageAnswer(), status }, ageRequest, fetchImpl);
    expect(out.valid).toBe(false);
    expect(out.checks.map((c) => c.name)).toEqual(['status']);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([0, 65, 67, 1000])('%s public inputs', async (n) => {
    const words = Array.from({ length: n }, () => word(0));
    const out = await run({ ...ageAnswer(), publicInputs: words });
    expect(failed(out)).toEqual(['public_input_count']);
  });

  it('missing public inputs', async () => {
    expect(failed(await run({ ...ageAnswer(), publicInputs: undefined }))).toEqual(['public_input_count']);
  });

  it.each([
    ['short word', (w: string[]) => { w[3] = '0x1'; }],
    ['not hex', (w: string[]) => { w[3] = '0x' + 'zz'.repeat(32); }],
    ['no 0x', (w: string[]) => { w[3] = '00'.repeat(32); }],
  ])('a malformed word (%s)', async (_label, mutate) => {
    const a = ageAnswer();
    mutate(a.publicInputs);
    expect(failed(await run(a))).toEqual(['public_input_format']);
  });

  it('a scope word that is not a single byte', async () => {
    const a = ageAnswer();
    a.publicInputs[0] = word(256);
    expect(failed(await run(a))).toEqual(['scope']);
  });

  it.each(['', '0x', 'abcd', '0xabc', '<script>'])('a malformed proof %j', async (proof) => {
    expect(failed(await run({ ...ageAnswer(), proof }))).toEqual(['public_input_format']);
  });

  it('the verifier returns false', async () => {
    expect(failed(await run(ageAnswer(), ageRequest, rpc(FALSE)))).toEqual(['on_chain']);
  });

  it('the verifier reverts', async () => {
    const out = await run(ageAnswer(), ageRequest, rpc({ error: 'execution reverted' }));
    expect(out.checks.at(-1)).toMatchObject({ name: 'on_chain', ok: false, detail: expect.stringMatching(/reverted/) });
  });

  it('the RPC is down', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const out = await run(ageAnswer(), ageRequest, fetchImpl);
    expect(out.checks.at(-1)).toMatchObject({ name: 'on_chain', ok: false, detail: expect.stringMatching(/could not ask the verifier: fetch failed/) });
  });

  it('the RPC answers HTTP 429', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('slow down', { status: 429 }));
    expect(failed(await run(ageAnswer(), ageRequest, fetchImpl))).toEqual(['on_chain']);
  });

  it('a request whose own inputs are invalid fails that check, not silently passes', async () => {
    const req = { circuitId: 'mdl_kr_age' as CircuitId, inputs: { scope: '', label: '1985년생', conditions: BORN_1985 } };
    expect(failed(await run(ageAnswer({ scope: '' }), req))).toEqual(['scope']);
  });
});

describe('verifyAnswer: unknown keys throw by name', () => {
  it.each(['prod', 'Production', '', 'toString', '__proto__'])('environment %j', async (environment) => {
    await expect(verifyAnswer(ageRequest, ageAnswer(), { environment: environment as never, fetchImpl: rpc(TRUE) })).rejects.toThrow(/Unknown KProof environment .* Known: staging, production\./);
  });

  it('production has its own relay and, for the open beta, the staging chain and verifiers', async () => {
    expect(NETWORKS.production.relayUrl).toBe('https://api.koreanproof.com');
    expect(NETWORKS.production.relayUrl).not.toBe(NETWORKS.staging.relayUrl);
    expect({ ...NETWORKS.production, relayUrl: '' }).toEqual({ ...NETWORKS.staging, relayUrl: '' });
    const fetchImpl = rpc(TRUE);
    const out = await verifyAnswer(ageRequest, ageAnswer(), { environment: 'production', fetchImpl });
    expect(out.valid).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(NETWORKS.production.rpcUrl);
    expect(JSON.parse(init.body).params[0].to).toBe(NETWORKS.production.verifiers.mdl_kr_age);
  });

  it.each(['coinbase_attestation', 'mdl_kr', 'toString', '__proto__'])('circuit %j', async (circuitId) => {
    await expect(verifyAnswer({ circuitId: circuitId as never, inputs: {} }, ageAnswer(), { environment: 'staging', fetchImpl: rpc(TRUE) })).rejects.toThrow(/Unknown circuit/);
  });
});

describe('encoding helpers', () => {
  it('lays out verify(bytes,bytes32[]) as the deployed contracts expect', () => {
    const data = encodeVerifyCall('0x' + 'ff'.repeat(33), [word(1), word(2)]);
    expect(data.slice(0, 10)).toBe('0xea50d0e4');
    const body = data.slice(10);
    const at = (i: number) => body.slice(i * 64, (i + 1) * 64);
    expect(BigInt('0x' + at(0))).toBe(64n);           // offset of proof
    expect(BigInt('0x' + at(1))).toBe(64n + 32n * 3n); // after proof length + 2 padded words
    expect(BigInt('0x' + at(2))).toBe(33n);           // proof length
    expect(at(3)).toBe('ff'.repeat(32));
    expect(at(4)).toBe('ff' + '00'.repeat(31));       // padded
    expect(BigInt('0x' + at(5))).toBe(2n);            // array length
    expect(at(6)).toBe(word(1).slice(2));
  });

  it('region hashes match the circuit generator (circuits/mdl/scripts/gen.mjs, js-sha3)', () => {
    // gen.mjs --regions ... --out-dir <scratch>, 2026-12-08 (v6).
    const hex = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    // v6 entries: area64 || dong64 || complex64 (spaces removed) || building32.
    expect(hex(regionSetHash([{ area: '경기도' }]))).toBe('0xce59d519fd9fa2e62e9bf815b9187486dfefea1d4d3b563b6bed27496c9f0c37');
    expect(hex(regionSetHash([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '101동' }]))).toBe('0x08267afb4db2856214ba788bb4058321f8489325a6b01a89ec54e8ce517aad45');
    expect(hex(regionSetHash([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을아파트', building: '101동' }]))).toBe('0x08267afb4db2856214ba788bb4058321f8489325a6b01a89ec54e8ce517aad45');
    expect(hex(regionSetHash([{ area: '경기도 가상군 다른읍', complex: '가상아파트' }, { area: '경기도 가상군 가상읍', complex: '가상아파트2' }]))).toBe('0xaf87eb250317c35e8fedd43c6898f11ad2b1e06ec21e2cef86563cb1753d9813');
    expect(hex(regionSetHash([{ area: '경기도 성남시 분당구', complex: '가상마을아파트' }]))).toBe('0x11eaf31bed383a132f128b6c449904ab9f25e484451121de6fa3f6ecfc010928');
  });

  it('the set is sorted entries padded with zeros to 16; 0 or 17 areas and names over 64 bytes are refused', () => {
    const a = { area: '경기도' };
    const b = { area: '서울특별시' };
    expect(regionSetBytes([a, b])).toEqual(regionSetBytes([b, a]));
    const flat = regionSetBytes([a]);
    expect(flat).toHaveLength(512);
    expect(flat.slice(0, 32)).toEqual(regionEntryHash(a));
    expect(flat.slice(32).every((x) => x === 0)).toBe(true);
    expect(() => regionSetHash([])).toThrow(/1 to 16/);
    expect(() => regionSetHash(Array.from({ length: 17 }, (_, i) => ({ area: `서울특별시 구${i}` })))).toThrow(/1 to 16/);
    expect(() => regionEntryHash({ area: '가'.repeat(22) })).toThrow(/66 bytes, more than 64/);
    expect(regionEntryHash({ area: '가'.repeat(21) })).toHaveLength(32);
    expect(regionEntryHash({ area: '경기도 성남시' })).not.toEqual(regionEntryHash({ area: '경기도 성남시', dong: '정자동' }));
  });

  it('readBytes reports a missing word', () => {
    expect(() => readBytes([word(1)], 0, 2)).toThrow(/public input 1 is missing/);
  });

  it('every circuit layout adds up to its public input count', () => {
    for (const layout of Object.values(CIRCUITS)) {
      const end = Math.max(layout.nullifier + 32, ...Object.values(layout.extra).map((f) => f.offset + f.words));
      expect(end).toBe(layout.publicInputs);
    }
  });

  it('verifyOnChain treats anything but exactly true as false', async () => {
    for (const result of ['0x', '0x02', FALSE, '0x' + '1'.repeat(64)]) {
      expect((await verifyOnChain('https://rpc', '0x1', PROOF, [], rpc(result))).ok).toBe(false);
    }
    expect((await verifyOnChain('https://rpc', '0x1', PROOF, [], rpc(TRUE))).ok).toBe(true);
  });
});

describe('checkAnswer: every check but the proof, with no network', () => {
  it('passes a matching answer with the same checks as verifyAnswer, minus on_chain', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const out = checkAnswer(ageRequest, ageAnswer(), { environment: 'staging' });
    expect(out.valid).toBe(true);
    expect(out.checks.map((c) => c.name)).toEqual(['status', 'circuit', 'public_input_count', 'public_input_format', 'scope', 'birth_conditions']);
    expect(out.network).toEqual({ chainId: NETWORKS.staging.chainId, verifier: NETWORKS.staging.verifiers.mdl_kr_age });
    expect(out.nullifier).toMatch(/^0x0102/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it.each([
    ['scope', ageAnswer({ scope: 'other' })],
    ['birth_conditions', ageAnswer({ conditions: [{ kind: 'range', digits: 'YYYYMMDD', from: '19850101', to: '19860101', group: 0 }] })],
    ['circuit', { ...ageAnswer(), circuit: 'mdl_kr_ownership' }],
  ] as const)('refuses an answer whose %s differs from the request', (name, answer) => {
    const out = checkAnswer(ageRequest, answer, { environment: 'staging' });
    expect(out.valid).toBe(false);
    expect(failed(out)).toEqual([name]);
  });

  it('stops at a malformed answer exactly where verifyAnswer does', async () => {
    const malformed = { ...ageAnswer(), publicInputs: ['0x01'] };
    const out = checkAnswer(ageRequest, malformed, { environment: 'staging' });
    expect(out.valid).toBe(false);
    const fetchImpl = rpc(TRUE);
    expect((await verifyAnswer(ageRequest, malformed, { environment: 'staging', fetchImpl })).checks).toEqual(out.checks);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a pending answer fails on status alone', () => {
    expect(checkAnswer(ageRequest, { status: 'pending' }, { environment: 'staging' }).checks.map((c) => c.name)).toEqual(['status']);
  });

  it('throws on an unknown environment or circuit, by name', () => {
    expect(() => checkAnswer(ageRequest, ageAnswer(), { environment: 'prod' as never })).toThrow(/Unknown KProof environment 'prod'/);
    expect(() => checkAnswer({ circuitId: 'coinbase_attestation' as never, inputs: {} }, ageAnswer(), { environment: 'staging' })).toThrow(/coinbase_attestation/);
  });
});
