/**
 * The environment tables as shipped (no mock): the status keys each server
 * publishes, the issuer roots each accepts, and the lookups over them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CIRCUITS, NETWORKS, checkStatusKey, lookupIssuerRoot, lookupNetwork, type CircuitId, type Network } from '../circuits';
import { statusKeyHash } from '../statusKeyHash';
import { checkAnswer } from '../verify';

const BN254_R = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
const FIELD_WORD = /^0x[0-9a-f]{64}$/;
const isField = (w: string) => FIELD_WORD.test(w) && BigInt(w) < BN254_R;

// circuits/mdl/scripts/gen.mjs defaults: the test issuer key's tree root and
// the throwaway status key (scalar = ASCII "kproof-test-status-key-not-real!").
const FIXTURE_ROOT = '0x25aba412eb9c49efad92f67b57520e6b6d72d055d7b17d6bfa3298d5f0831e06';
const FIXTURE_STATUS_KEY = {
  x: '844b1a6f87d3f5a011ff2a6917cf484279c36ff5f8f00d3c3a5ed99f66b1a0e7',
  y: '0e9fe3194f2a751fb3611e45d215e0ffd39b40f88def14c0716e6b034b430ce1',
  // circuits/mdl/kr-issuer-sig/src/vectors.nr, status_key_and_message_match_the_generator
  hash: '0x152941e93ddbb4116f3489c4e531ee12bf138e310412db5fce71d1d36370d457',
};
const ENVS = Object.keys(NETWORKS) as (keyof typeof NETWORKS)[];

describe('status key hashes', () => {
  it("the hash function gives the circuits' vector for the fixtures' test key", async () => {
    expect(await statusKeyHash('04' + FIXTURE_STATUS_KEY.x + FIXTURE_STATUS_KEY.y)).toBe(FIXTURE_STATUS_KEY.hash);
    expect(await statusKeyHash('0x04' + FIXTURE_STATUS_KEY.x.toUpperCase() + FIXTURE_STATUS_KEY.y)).toBe(FIXTURE_STATUS_KEY.hash);
  }, 60_000);

  it.each(ENVS)('%s: the pinned hash is the hash of the pinned published key', async (env) => {
    const { publicKey, hash } = NETWORKS[env].statusKey;
    expect(await statusKeyHash(publicKey)).toBe(hash);
    expect(isField(hash)).toBe(true);
  }, 60_000);

  it('each environment has its own key, and none is the test key', () => {
    const hashes = ENVS.map((e) => NETWORKS[e].statusKey.hash);
    expect(new Set(hashes).size).toBe(ENVS.length);
    expect(hashes).not.toContain(FIXTURE_STATUS_KEY.hash);
  });

  it.each(['', '04', '03' + 'ab'.repeat(64), '04' + 'ab'.repeat(63), '04' + 'ab'.repeat(65), '04' + 'zz'.repeat(64), '<script>'])('refuses a key that is not 04 ‖ x ‖ y: %j', async (key) => {
    await expect(statusKeyHash(key)).rejects.toThrow(/a status public key is 04 ‖ x ‖ y/);
  });
});

describe('issuer roots', () => {
  // Fails until both servers publish their issuer tree and its root replaces
  // the placeholder in src/circuits.ts.
  it.each(ENVS)('%s: every accepted root is a field element, and there is at least one', (env) => {
    const roots = NETWORKS[env].issuerRoots as readonly string[];
    expect(roots.length).toBeGreaterThan(0);
    for (const root of roots) expect(isField(root), `${env} accepts '${root}', not a field element`).toBe(true);
  });

  it("no shipped environment accepts the fixtures' test tree", () => {
    for (const env of ENVS) expect(NETWORKS[env].issuerRoots as readonly string[]).not.toContain(FIXTURE_ROOT);
  });
});

describe('lookups throw on an unknown key, naming it', () => {
  const net: Network = { ...NETWORKS.staging, issuerRoots: ['0x' + '0a'.repeat(32), '0x' + '0b'.repeat(32)] };

  it('a known root, in any case, is returned in lowercase', () => {
    expect(lookupIssuerRoot('staging', net, '0x' + '0B'.repeat(32))).toBe('0x' + '0b'.repeat(32));
  });

  it.each(['0x' + '0c'.repeat(32), FIXTURE_ROOT, '0x' + '00'.repeat(32)])('an unknown root %s', (root) => {
    expect(() => lookupIssuerRoot('staging', net, root)).toThrow(`Unknown issuer root ${root} for KProof environment 'staging'. Accepted: ${net.issuerRoots.join(', ')}.`);
  });

  it.each(['', '0x', '0x0a', '0a'.repeat(32), '0x' + 'zz'.repeat(32), '0x' + '0a'.repeat(33), 'toString', '__proto__'])('a root that is not a word: %j', (root) => {
    expect(() => lookupIssuerRoot('staging', net, root)).toThrow(/is not a 32-byte hex word/);
  });

  it('a shipped placeholder matches no root', () => {
    for (const env of ENVS) {
      for (const root of NETWORKS[env].issuerRoots as readonly string[]) {
        if (!isField(root)) expect(() => lookupIssuerRoot(env, NETWORKS[env], root)).toThrow();
      }
    }
  });

  it('a status key other than the published one, and a malformed one', () => {
    expect(checkStatusKey('staging', NETWORKS.staging, NETWORKS.staging.statusKey.hash.toUpperCase().replace('0X', '0x'))).toBe(NETWORKS.staging.statusKey.hash);
    expect(() => checkStatusKey('staging', NETWORKS.staging, NETWORKS.production.statusKey.hash)).toThrow(`status key ${NETWORKS.production.statusKey.hash} is not the one KProof environment 'staging' publishes`);
    expect(() => checkStatusKey('staging', NETWORKS.staging, '0x01')).toThrow(/is not a 32-byte hex word/);
  });

  it.each(['prod', 'Production', '', 'local', 'toString', '__proto__', undefined, null, 1])('environment %j', (env) => {
    expect(() => lookupNetwork(env)).toThrow(/Unknown KProof environment .* Known: staging, production\./);
  });
});

describe("a real fixture proof against the shipped tables", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const FIXTURES: Record<CircuitId, string> = { mdl_kr_ownership: 'mdl_ownership', mdl_kr_age: 'mdl_age', mdl_kr_region: 'mdl_region' };
  const load = (id: CircuitId) => {
    const raw = readFileSync(join(here, '..', '..', 'fixtures', FIXTURES[id], 'public_inputs'));
    const words: string[] = [];
    for (let i = 0; i < raw.length; i += 32) words.push('0x' + raw.subarray(i, i + 32).toString('hex'));
    return words;
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(Object.keys(CIRCUITS) as CircuitId[])('%s: the fixture carries the test tree, the test status key, 20261210 and two different nullifiers', (id) => {
    const words = load(id);
    const l = CIRCUITS[id];
    expect(words).toHaveLength(l.publicInputs);
    expect(words[l.issuerRoot]).toBe(FIXTURE_ROOT);
    expect(words[l.statusKey]).toBe(FIXTURE_STATUS_KEY.hash);
    expect(BigInt(words[l.validOn]!)).toBe(20261210n);
    const a = words.slice(l.nullifier, l.nullifier + 32).join();
    const b = words.slice(l.nullifierHolder, l.nullifierHolder + 32).join();
    expect(a).not.toBe(b);
  });

  it.each(ENVS)('%s refuses its test tree and test status key', (environment) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T03:00:00Z'));
    // The age fixture's conditions (gen.mjs default): born in 1985.
    const inputs = { scope: 'x', label: '1985년생', conditions: [{ kind: 'range', digits: 'YYYYMMDD', from: '19850101', to: '19851231', group: 0 }] };
    const out = checkAnswer({ circuitId: 'mdl_kr_age', inputs }, { status: 'completed', circuit: 'mdl_kr_age', proof: '0x00', publicInputs: load('mdl_kr_age') }, { environment });
    expect(out.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['scope', 'issuer_root', 'status_key']);
    expect(out.checks.find((c) => c.name === 'issuer_root')!.detail).toMatch(new RegExp(`^Unknown issuer root ${FIXTURE_ROOT} for KProof environment '${environment}'`));
    expect(out.nullifier).toMatch(/^0x[0-9a-f]{64}$/);
    expect(out.nullifierHolder).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
