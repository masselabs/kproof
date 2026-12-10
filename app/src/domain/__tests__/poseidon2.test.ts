/**
 * Poseidon2 and the issuer-key tree against the numbers the circuits assert
 * (circuits/mdl/kr-issuer-sig/src/vectors.nr, `nargo test`) and that
 * circuits/mdl/scripts/signed-entries.mjs --self-test asserts against bb.js,
 * and the permutation against the independent vectors the Noir black-box
 * solver is tested with.
 */
import {p256} from '@noble/curves/nist';
import {fromHex, toHex} from '../bytes';
import {FIELD_MODULUS, poseidon2Hash, poseidon2Permutation} from '../poseidon2';
import {
  buildIssuerTree,
  issuerKeyLeaf,
  IssuerTreeError,
  keyPath,
  merkleRoot,
  parseIssuerTree,
  statusKeyHash,
  ISSUER_TREE_DEPTH,
} from '../issuerTree';

const ascii = (s: string) => toHex(new TextEncoder().encode(s));
/** The fixtures' throwaway keys (scalars are ASCII text; never real keys). */
const TEST_ISSUER_SCALAR = ascii('kproof-test-issuer-key-not-real!');
const TEST_STATUS_SCALAR = ascii('kproof-test-status-key-not-real!');
function point(scalarHex: string): {x: Uint8Array; y: Uint8Array} {
  const p = p256.getPublicKey(fromHex(scalarHex), false);
  return {x: p.subarray(1, 33), y: p.subarray(33, 65)};
}
const hexOf = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}`;
const leafJson = (index: number, k: {x: Uint8Array; y: Uint8Array}) => ({index, x: `0x${toHex(k.x)}`, y: `0x${toHex(k.y)}`, did: 'did:test:issuer', keyId: `k${index}`});

describe('Poseidon2', () => {
  test('the permutation matches the solver vectors (all zero; 0,1,2,3)', () => {
    expect(poseidon2Permutation([0n, 0n, 0n, 0n]).map(hexOf)).toEqual([
      '0x18dfb8dc9b82229cff974efefc8df78b1ce96d9d844236b496785c698bc6732e',
      '0x095c230d1d37a246e8d2d5a63b165fe0fade040d442f61e25f0590e5fb76f839',
      '0x0bb9545846e1afa4fa3c97414a60a20fc4949f537a68cceca34c5ce71e28aa59',
      '0x18a4f34c9c6f99335ff7638b82aeed9018026618358873c982bbdde265b2ed6d',
    ]);
    expect(poseidon2Permutation([0n, 1n, 2n, 3n]).map(hexOf)).toEqual([
      '0x01bd538c2ee014ed5141b29e9ae240bf8db3fe5b9a38629a9647cf8d76c01737',
      '0x239b62e7db98aa3a2a8f6a0d2fa1709e7a35959aa6c7034814d9daa90cbac662',
      '0x04cbb44c61d928ed06808456bf758cbf0c18d1e15a7b6dbc8245fa7515d5e3cb',
      '0x2e11c5cff2a22c64d01304b778d78f6998eff1ab73163a35603f54794c30847a',
    ]);
    const pm1 = FIELD_MODULUS - 1n;
    expect(hexOf(poseidon2Permutation([pm1, pm1, pm1, pm1])[0])).toBe('0x1b18e6ca21a1e9b15d65f0b5861ede5ff20db8fa3722531823d0c817d69d945d');
  });

  test('hash([4, 8]) is bb.js poseidon2Hash and the library vector', () => {
    expect(hexOf(poseidon2Hash([4n, 8n]))).toBe('0x2bcaeb6d58bb38baf753d58c3c96618fea82163345295eb40e88344eeb0ce2a1');
  });

  test('refuses an input that is not a field element', () => {
    expect(() => poseidon2Hash([FIELD_MODULUS])).toThrow(/field element/);
    expect(() => poseidon2Hash([-1n])).toThrow(/field element/);
    expect(() => poseidon2Permutation([0n, 0n, 0n])).toThrow(/4 field elements/);
  });

  test('the input length is part of the hash (n * 2^64 in the capacity)', () => {
    expect(poseidon2Hash([0n])).not.toBe(poseidon2Hash([0n, 0n]));
    expect(poseidon2Hash([1n, 2n, 3n])).not.toBe(poseidon2Hash([1n, 2n, 3n, 0n]));
  });
});

describe('issuer-key tree', () => {
  const testKey = point(TEST_ISSUER_SCALAR);

  test('the test key x, y are the vectors.nr bytes', () => {
    expect(toHex(testKey.x)).toBe('c0991aeeab70e0735a39de0dd78a37051a81f91d2310d818bd7962068658cef1');
    expect(toHex(testKey.y)).toBe('948454baeb808a916b08c13dd099fcf3388831dc9f6f1ced64d869ca21936614');
  });

  test('leaf, root of the key alone at index 9, status key hash: the circuit vectors', () => {
    expect(hexOf(issuerKeyLeaf(testKey.x, testKey.y))).toBe('0x07b8c22de1c5bf84d136c986c0dacfa9f44e18ba8355edaafaf632fbaebb3a9f');
    const tree = buildIssuerTree([{index: 9, ...testKey}]);
    expect(hexOf(tree.root)).toBe('0x1435c1af4ed6b3e09e2a6c5af4254b27ba09a01a7b1304dd5a26d3937c6b526d');
    const status = point(TEST_STATUS_SCALAR);
    expect(hexOf(statusKeyHash(status.x, status.y))).toBe('0x152941e93ddbb4116f3489c4e531ee12bf138e310412db5fce71d1d36370d457');
  });

  test('a path read from the tree recomputes its root for every leaf (sparse tree equals the full one)', () => {
    const keys = [3, 4, 9, 128, 255, 0].map((index, i) => ({index, ...point((BigInt(`0x${TEST_ISSUER_SCALAR}`) + BigInt(i)).toString(16))}));
    const tree = buildIssuerTree(keys);
    for (const k of keys) {
      const p = keyPath(tree, k.x, k.y)!;
      expect(p.index).toBe(k.index);
      expect(p.path).toHaveLength(ISSUER_TREE_DEPTH);
      expect(merkleRoot(issuerKeyLeaf(k.x, k.y), p.index, p.path)).toBe(tree.root);
    }
    // The full 256-leaf computation, as the reference generator does it.
    let level: bigint[] = Array.from({length: 256}, () => 0n);
    for (const k of keys) level[k.index] = issuerKeyLeaf(k.x, k.y);
    const node = (l: bigint, r: bigint) => poseidon2Hash([1n, l, r]);
    while (level.length > 1) level = Array.from({length: level.length / 2}, (_, i) => node(level[2 * i], level[2 * i + 1]));
    expect(level[0]).toBe(tree.root);
  });

  test('parseIssuerTree accepts the server shape and finds the key; an unknown key has no path', () => {
    const other = point((BigInt(`0x${TEST_ISSUER_SCALAR}`) + 7n).toString(16));
    const root = buildIssuerTree([{index: 9, ...testKey}]).root;
    const tree = parseIssuerTree({root: hexOf(root), depth: 8, leaves: [leafJson(9, testKey)]});
    expect(keyPath(tree, testKey.x, testKey.y)?.index).toBe(9);
    expect(keyPath(tree, other.x, other.y)).toBeNull();
    // Upper-case hex and a short root text are the same numbers.
    expect(() => parseIssuerTree({root: `0x${root.toString(16).toUpperCase()}`, depth: 8, leaves: [leafJson(9, testKey)]})).not.toThrow();
  });

  test('a root the leaves do not hash to is refused as root_mismatch', () => {
    const root = buildIssuerTree([{index: 9, ...testKey}]).root;
    for (const answer of [
      {root: hexOf(root + 1n), depth: 8, leaves: [leafJson(9, testKey)]},
      {root: hexOf(root), depth: 8, leaves: [leafJson(8, testKey)]},
      {root: hexOf(root), depth: 8, leaves: []},
    ]) {
      expect(() => parseIssuerTree(answer)).toThrow(expect.objectContaining({kind: 'root_mismatch'}));
    }
  });

  test('malformed answers are refused by name', () => {
    const good = {root: hexOf(buildIssuerTree([{index: 9, ...testKey}]).root), depth: 8, leaves: [leafJson(9, testKey)]};
    const cases: unknown[] = [
      null,
      [],
      'tree',
      {...good, depth: 7},
      {...good, depth: '8'},
      {...good, root: 'abc'},
      {...good, root: `0x${'f'.repeat(64)}`},
      {...good, root: `0x${'0'.repeat(65)}`},
      {...good, leaves: 'x'},
      {...good, leaves: [null]},
      {...good, leaves: [{...leafJson(9, testKey), index: 256}]},
      {...good, leaves: [{...leafJson(9, testKey), index: -1}]},
      {...good, leaves: [{...leafJson(9, testKey), index: 1.5}]},
      {...good, leaves: [{...leafJson(9, testKey), x: '0x00'}]},
      {...good, leaves: [{...leafJson(9, testKey), y: `0x${'00'.repeat(32)}`}]},
      {...good, leaves: [leafJson(9, testKey), leafJson(9, testKey)]},
      {...good, leaves: Array.from({length: 257}, (_, i) => leafJson(i % 256, testKey))},
      {...good, ['__proto__']: {depth: 8}, depth: undefined},
    ];
    for (const c of cases) {
      let caught: unknown;
      try {
        parseIssuerTree(c);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(IssuerTreeError);
      expect((caught as IssuerTreeError).kind).toBe('malformed');
    }
  });

  test('merkleRoot refuses an index past 8 bits and a short path', () => {
    expect(() => merkleRoot(1n, 256, Array(8).fill(0n))).toThrow(/8 bits/);
    expect(() => merkleRoot(1n, 0, Array(7).fill(0n))).toThrow(/8 siblings/);
  });
});
