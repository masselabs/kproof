/**
 * Off-chain verification against REAL proofs (fixtures/, the proofs the
 * on-chain e2e suite verifies on the deployed contracts) with the real
 * verifier module and the verification keys this package ships. No network.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CIRCUITS, type CircuitId } from '../circuits';
import { MAX_PROOF_BYTES, SRS_G2, decodeVerificationKey, resetOffChainVerifier, verifyOffChain, type VerifierModule } from '../offchain';
import { VERIFICATION_KEYS } from '../verificationKeys';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const FIXTURES: Record<CircuitId, string> = { mdl_kr_ownership: 'mdl_ownership', mdl_kr_age: 'mdl_age', mdl_kr_region: 'mdl_region' };
const IDS = Object.keys(CIRCUITS) as CircuitId[];

function load(id: CircuitId) {
  const dir = join(here, '..', '..', 'fixtures', FIXTURES[id]);
  const proof = '0x' + readFileSync(join(dir, 'proof')).toString('hex');
  const raw = readFileSync(join(dir, 'public_inputs'));
  const words: string[] = [];
  for (let i = 0; i < raw.length; i += 32) words.push('0x' + raw.subarray(i, i + 32).toString('hex'));
  return { proof, words };
}
const keyFile = (id: CircuitId) => readFileSync(join(repo, 'circuits', CIRCUITS[id].dir, 'target', 'vk', 'vk'));

const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

afterEach(() => resetOffChainVerifier());

describe('verifyOffChain with real proofs', () => {
  it.each(IDS)('%s: the real proof verifies against the pinned key', async (id) => {
    const { proof, words } = load(id);
    const out = await verifyOffChain(id, proof, words);
    expect(out.valid).toBe(true);
    expect(out.ms).toBeGreaterThanOrEqual(0);
  }, 60_000);

  it.each(IDS)('%s: one flipped public input is rejected', async (id) => {
    const { proof, words } = load(id);
    const flipped = [...words];
    flipped[0] = word(BigInt(words[0]!) === 7n ? 8 : 7);
    expect((await verifyOffChain(id, proof, flipped)).valid).toBe(false);
  }, 60_000);

  const flipByte = (proof: string, at: number) => {
    const i = 2 + 2 * at;
    return proof.slice(0, i) + (parseInt(proof.slice(i, i + 2), 16) ^ 0xff).toString(16).padStart(2, '0') + proof.slice(i + 2);
  };

  // Byte 7775 is the last byte of libraEvaluation (a scalar at 7744..7775 in
  // the v8 age proof, LOG_N 19, 9920 bytes, by the layout
  // circuits/scripts/verify-onchain.sh TAMPER_FIELDS reads from the verifier): the
  // value stays below the field modulus, so the verifier parses it and must
  // answer false. A byte in a point's coordinates is refused before that.
  it('a proof with one byte changed does not verify', async () => {
    const { proof, words } = load('mdl_kr_age');
    expect((await verifyOffChain('mdl_kr_age', flipByte(proof, 7775), words)).valid).toBe(false);
  }, 60_000);

  it('a proof the verifier cannot parse is refused with the reason, and the next good proof still verifies', async () => {
    const { proof, words } = load('mdl_kr_age');
    await expect(verifyOffChain('mdl_kr_age', flipByte(proof, 9919), words)).rejects.toThrow(/the verifier could not check this proof: .*not on the curve/);
    expect((await verifyOffChain('mdl_kr_age', proof, words)).valid).toBe(true);
  }, 60_000);

  it("a proof checked with another circuit's key does not verify", async () => {
    const { proof, words } = load('mdl_kr_age');
    // Ownership has 132 public inputs, the age proof 131: one more word, so the
    // count passes and it is the key that refuses (not the count check).
    const ownershipWords = [...words, word(0)];
    expect(ownershipWords).toHaveLength(CIRCUITS.mdl_kr_ownership.publicInputs);
    const out = await verifyOffChain('mdl_kr_ownership', proof, ownershipWords).then((r) => r.valid, () => false);
    expect(out).toBe(false);
  }, 60_000);

  it('makes no network request and loads the verifier once for repeated checks', async () => {
    const { proof, words } = load('mdl_kr_age');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const bb = await import('@aztec-foundation/bb.js');
    const loadVerifier = vi.fn(async () => bb as unknown as VerifierModule);
    expect((await verifyOffChain('mdl_kr_age', proof, words, { loadVerifier })).valid).toBe(true);
    expect((await verifyOffChain('mdl_kr_age', proof, words, { loadVerifier })).valid).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(loadVerifier).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  }, 60_000);
});

describe('verifyOffChain refuses what it cannot check', () => {
  const { proof, words } = load('mdl_kr_age');
  const noLoad = vi.fn(async (): Promise<VerifierModule> => {
    throw new Error('must not load');
  });

  it.each([undefined, null, '', 'nope', 'coinbase_attestation', '__proto__', 'toString', 'constructor'])('unknown circuit %s throws naming the known ones', async (id) => {
    await expect(verifyOffChain(id, proof, words, { loadVerifier: noLoad })).rejects.toThrow(/Unknown circuit .* Known: mdl_kr_ownership, mdl_kr_age, mdl_kr_region\./);
    expect(noLoad).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, unknown, RegExp]>([
    ['no proof', undefined, words, /not 0x-prefixed hex/],
    ['an empty proof', '0x', words, /not 0x-prefixed hex/],
    ['a non-hex proof', '0x' + 'zz'.repeat(32), words, /not 0x-prefixed hex/],
    ['a proof without 0x', proof.slice(2), words, /not 0x-prefixed hex/],
    ['an odd-length proof', proof + 'a', words, /not 0x-prefixed hex/],
    ['a markup proof', '<script>alert(1)</script>', words, /not 0x-prefixed hex/],
    ['an oversized proof', '0x' + '00'.repeat(MAX_PROOF_BYTES + 32), words, /more than 65536/],
    ['a proof that is not whole fields', '0x' + '00'.repeat(33), words, /not a whole number of 32-byte fields/],
    ['no public inputs', proof, undefined, /not a list/],
    ['zero public inputs', proof, [], /0 public inputs, mdl_kr_age has 131/],
    ['one public input too few', proof, words.slice(1), /130 public inputs/],
    ['one public input too many', proof, [...words, word(0)], /132 public inputs/],
    ['a short public input', proof, ['0x01', ...words.slice(1)], /public input 0 is not a 32-byte hex word/],
    ['a number as public input', proof, [1, ...words.slice(1)], /public input 0 is not/],
    ['a non-hex public input', proof, [...words.slice(0, 130), '0x' + 'g'.repeat(64)], /public input 130 is not/],
  ])('%s', async (_name, p, w, message) => {
    await expect(verifyOffChain('mdl_kr_age', p, w, { loadVerifier: noLoad })).rejects.toThrow(message);
    expect(noLoad).not.toHaveBeenCalled();
  });

  it("refuses a shipped key whose digest is not the pinned one (another circuit's key)", () => {
    expect(() => decodeVerificationKey('mdl_kr_age', VERIFICATION_KEYS.mdl_kr_region, CIRCUITS.mdl_kr_age.vkSha256)).toThrow(
      new RegExp(`shipped for mdl_kr_age has sha256 ${CIRCUITS.mdl_kr_region.vkSha256}, expected ${CIRCUITS.mdl_kr_age.vkSha256}`),
    );
  });

  it('refuses a shipped key with one byte changed', () => {
    const key = Buffer.from(VERIFICATION_KEYS.mdl_kr_age, 'base64');
    key[100] = key[100]! ^ 0x01;
    expect(() => decodeVerificationKey('mdl_kr_age', key.toString('base64'), CIRCUITS.mdl_kr_age.vkSha256)).toThrow(/has sha256 [0-9a-f]{64}, expected/);
  });

  it.each([undefined, ''])('refuses a missing shipped key (%s)', (encoded) => {
    expect(() => decodeVerificationKey('mdl_kr_age', encoded, CIRCUITS.mdl_kr_age.vkSha256)).toThrow('no verification key is shipped for mdl_kr_age');
  });

  it('reports a verifier that cannot load, and loads it on the next call', async () => {
    const broken = vi.fn(async (): Promise<VerifierModule> => {
      throw new Error('chunk failed');
    });
    await expect(verifyOffChain('mdl_kr_age', proof, words, { loadVerifier: broken })).rejects.toThrow('could not load the proof verifier: chunk failed');
    expect((await verifyOffChain('mdl_kr_age', proof, words)).valid).toBe(true);
  }, 60_000);

  it('accepts only an explicit true from the verifier', async () => {
    const fake = (answer: unknown): VerifierModule => ({
      BarretenbergSync: { new: async () => ({ srsInitSrs: () => undefined }) },
      BackendType: { Wasm: 'wasm' },
      UltraHonkVerifierBackend: class {
        async verifyProof() {
          return answer as boolean;
        }
      },
    });
    for (const answer of [1, 'true', {}, undefined]) {
      resetOffChainVerifier();
      expect((await verifyOffChain('mdl_kr_age', proof, words, { loadVerifier: async () => fake(answer) })).valid).toBe(false);
    }
  });
});

describe('the pinned material is what the circuits in this repository use', () => {
  it.each(IDS)("%s: the pinned digest is the sha256 of the circuit's key", (id) => {
    expect(Buffer.from(sha256(keyFile(id))).toString('hex')).toBe(CIRCUITS[id].vkSha256);
  });

  it.each(IDS)("%s: the shipped key is the circuit's committed key, byte for byte", (id) => {
    expect(Buffer.from(VERIFICATION_KEYS[id], 'base64').equals(keyFile(id))).toBe(true);
  });

  it('the shipped keys file is what scripts/write-verification-keys.mjs writes', () => {
    const run = spawnSync(process.execPath, [join(here, '..', '..', 'scripts', 'write-verification-keys.mjs'), '--check'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it.each(['kr-age/target/MdlKrAge.sol', 'kr-ownership/target/MdlKrOwnership.sol', 'kr-region/target/MdlKrRegion.sol'])('the G2 point is the one %s pairs with', (sol) => {
    const source = readFileSync(join(repo, 'circuits', 'mdl', sol), 'utf8').toLowerCase();
    for (let i = 0; i < 4; i++) expect(source).toContain(`0x${SRS_G2.slice(i * 64, (i + 1) * 64)}`);
  });
});
