/**
 * The SDK against the REAL GIWA Sepolia verifiers, with REAL proofs.
 *
 * fixtures/mdl_* are proofs of each mobile ID circuit written by
 * circuits/scripts/write-sdk-fixtures.sh with the toolchain.env pair (nargo
 * 1.0.0 / bb 6.0.0), the same build the verifiers were deployed from. They
 * are binary files exactly as bb writes them: `proof` raw bytes,
 * `public_inputs` 32-byte words.
 * The age fixture's Prover.toml sets age_threshold = 41 and current_year =
 * 2026, which pins the layout offsets against a real proof.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CIRCUITS, NETWORKS, type CircuitId } from '../src/circuits';
import { readBytes, regionSetHash, verifyAnswer, verifyOnChain } from '../src/verify';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES: Record<CircuitId, string> = {
  mdl_kr_ownership: 'mdl_ownership',
  mdl_kr_age: 'mdl_age',
  mdl_kr_region: 'mdl_region',
};

function load(id: CircuitId) {
  const dir = join(here, '..', 'fixtures', FIXTURES[id]);
  const proof = '0x' + readFileSync(join(dir, 'proof')).toString('hex');
  const raw = readFileSync(join(dir, 'public_inputs'));
  const words: string[] = [];
  for (let i = 0; i < raw.length; i += 32) words.push('0x' + raw.subarray(i, i + 32).toString('hex'));
  return { proof, words };
}

const { rpcUrl, verifiers } = NETWORKS.staging;

describe('real proofs on the deployed verifiers', () => {
  it.each(Object.keys(CIRCUITS) as CircuitId[])('%s: the real proof verifies and has the layout the SDK reads', async (id) => {
    const { proof, words } = load(id);
    expect(words).toHaveLength(CIRCUITS[id].publicInputs);
    const result = await verifyOnChain(rpcUrl, verifiers[id], proof, words);
    expect(result).toEqual({ ok: true, detail: 'verifier returned true' });
  });

  it.each(Object.keys(CIRCUITS) as CircuitId[])('%s: one changed public input is refused', async (id) => {
    const { proof, words } = load(id);
    const last = BigInt(words.at(-1)!);
    words[words.length - 1] = '0x' + (last ^ 1n).toString(16).padStart(64, '0');
    expect((await verifyOnChain(rpcUrl, verifiers[id], proof, words)).ok).toBe(false);
  });

  it('a proof sent to another circuit\'s verifier is refused', async () => {
    const { proof, words } = load('mdl_kr_age');
    expect((await verifyOnChain(rpcUrl, verifiers.mdl_kr_region, proof, words)).ok).toBe(false);
  });

  it('the age fixture carries the range 19850101..19851231 where the SDK reads it', () => {
    const { words } = load('mdl_kr_age');
    const { birthFrom, birthTo } = CIRCUITS.mdl_kr_age.extra;
    expect(BigInt(words[birthFrom!.offset]!)).toBe(19850101n);
    expect(BigInt(words[birthTo!.offset]!)).toBe(19851231n);
    expect(Array.from(readBytes(words, 0, 4))).toEqual([95, 31, 242, 61]); // Prover.toml scope[0..4]
  });

  it('the region fixture proves a building in a complex, the areas the SDK hashes', () => {
    const { words } = load('mdl_kr_region');
    const { regionSet } = CIRCUITS.mdl_kr_region.extra;
    const area = { area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을 아파트', building: '101동' };
    expect(Array.from(readBytes(words, regionSet!.offset, regionSet!.words))).toEqual(Array.from(regionSetHash([area])));
  });

  it('verifyAnswer runs the whole path on a real proof; only the scope it cannot know fails', async () => {
    const { proof, words } = load('mdl_kr_age');
    const out = await verifyAnswer(
      { circuitId: 'mdl_kr_age', inputs: { scope: 'not-the-fixture-scope', birthFrom: '19850101', birthTo: '19851231' } },
      { status: 'completed', circuit: 'mdl_kr_age', proof, publicInputs: words },
      { environment: 'staging' },
    );
    expect(out.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['scope']);
    expect(out.checks.find((c) => c.name === 'on_chain')).toMatchObject({ ok: true });
    expect(out.nullifier).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
