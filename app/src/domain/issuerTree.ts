/**
 * The accepted-issuer-key tree the circuits check every signed entry's key
 * against (circuits/mdl/kr-issuer-sig/src/lib.nr):
 *
 *   leaf  = Poseidon2([0, x_hi, x_lo, y_hi, y_lo])   x, y: 32-byte big-endian
 *                                                    coordinates, split into
 *                                                    128-bit halves
 *   node  = Poseidon2([1, left, right])
 *   empty = 0; depth 8 (256 keys); bit i of the index = 1 means the running
 *   node is the right child at level i.
 *
 * The server publishes the leaves and the root (GET /sp/v1/issuer-tree). The
 * app recomputes the root from the leaves and refuses a tree whose root does
 * not come out, then reads its key's index and sibling path from it: only
 * public keys travel, and the server never learns which key the phone needs.
 *
 * The status key the server signs statements with is named in the circuits
 * by Poseidon2([2, x_hi, x_lo, y_hi, y_lo]) (tag 2: never a leaf or a node).
 */
import {fromHex, toHex} from './bytes';
import {FIELD_MODULUS, poseidon2Hash} from './poseidon2';
import {p256} from '@noble/curves/nist';

export const ISSUER_TREE_DEPTH = 8;
export const ISSUER_TREE_LEAVES = 2 ** ISSUER_TREE_DEPTH;

const LEAF_TAG = 0n;
const NODE_TAG = 1n;
const STATUS_KEY_TAG = 2n;

export type IssuerTreeFailure = 'malformed' | 'root_mismatch';

/** A tree this app cannot use; `kind` says whether it was malformed or did not hash to its root. */
export class IssuerTreeError extends Error {
  constructor(
    readonly kind: IssuerTreeFailure,
    message: string,
  ) {
    super(message);
    this.name = 'IssuerTreeError';
  }
}

function bigOf(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt(`0x${toHex(bytes)}`);
}

function halves(coordinate: Uint8Array): [bigint, bigint] {
  if (coordinate.length !== 32) throw new Error(`a key coordinate is ${coordinate.length} bytes, not 32`);
  return [bigOf(coordinate.subarray(0, 16)), bigOf(coordinate.subarray(16, 32))];
}

export function issuerKeyLeaf(x: Uint8Array, y: Uint8Array): bigint {
  return poseidon2Hash([LEAF_TAG, ...halves(x), ...halves(y)]);
}

export function issuerTreeNode(left: bigint, right: bigint): bigint {
  return poseidon2Hash([NODE_TAG, left, right]);
}

/** The public `status_key` value of a status key. */
export function statusKeyHash(x: Uint8Array, y: Uint8Array): bigint {
  return poseidon2Hash([STATUS_KEY_TAG, ...halves(x), ...halves(y)]);
}

/** The root of a depth-8 tree with `leaf` at `index` and these siblings (what the circuit computes). */
export function merkleRoot(leaf: bigint, index: number, path: readonly bigint[]): bigint {
  if (!Number.isInteger(index) || index < 0 || index >= ISSUER_TREE_LEAVES) throw new Error(`index ${index} does not fit ${ISSUER_TREE_DEPTH} bits`);
  if (path.length !== ISSUER_TREE_DEPTH) throw new Error(`a path has ${ISSUER_TREE_DEPTH} siblings, got ${path.length}`);
  let node = leaf;
  for (let level = 0; level < ISSUER_TREE_DEPTH; level++) {
    node = (index >> level) & 1 ? issuerTreeNode(path[level], node) : issuerTreeNode(node, path[level]);
  }
  return node;
}

export interface IssuerTreeLeaf {
  index: number;
  /** Uncompressed point coordinates, 32 bytes each. */
  x: Uint8Array;
  y: Uint8Array;
}

export interface IssuerTree {
  root: bigint;
  leaves: readonly IssuerTreeLeaf[];
  /** Level d maps a node index to its value; an index not present is the empty subtree of that level. */
  levels: ReadonlyArray<ReadonlyMap<number, bigint>>;
  /** The empty subtree's value at each level (empty leaf = 0). */
  empty: readonly bigint[];
}

/** Where a key sits in the tree (`did` / `keyId` in the server's answer are labels; only the point decides). */
export interface KeyPath {
  index: number;
  path: bigint[];
}

const HEX32_RE = /^0x[0-9a-fA-F]{64}$/;
const FIELD_RE = /^0x[0-9a-fA-F]{1,64}$/;
const MAX_FIELD_TEXT = 70;

function own(o: Record<string, unknown>, k: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

let EMPTY: bigint[] | null = null;
function emptyLevels(): bigint[] {
  if (EMPTY === null) {
    const e = [0n];
    for (let d = 1; d <= ISSUER_TREE_DEPTH; d++) e.push(issuerTreeNode(e[d - 1], e[d - 1]));
    EMPTY = e;
  }
  return EMPTY;
}

/** The tree over these leaves, computed only along occupied paths. */
export function buildIssuerTree(leaves: readonly IssuerTreeLeaf[]): IssuerTree {
  const empty = emptyLevels();
  const levels: Map<number, bigint>[] = [new Map()];
  for (const leaf of leaves) {
    if (levels[0].has(leaf.index)) throw new IssuerTreeError('malformed', `issuer-tree: two leaves at index ${leaf.index}`);
    levels[0].set(leaf.index, issuerKeyLeaf(leaf.x, leaf.y));
  }
  for (let d = 0; d < ISSUER_TREE_DEPTH; d++) {
    const next = new Map<number, bigint>();
    for (const i of new Set([...levels[d].keys()].map((k) => k >> 1))) {
      // A position no leaf reaches IS the empty subtree (empty leaf = 0): the tree's definition, not a stand-in.
      const l = levels[d].get(2 * i) ?? empty[d];
      const r = levels[d].get(2 * i + 1) ?? empty[d];
      next.set(i, issuerTreeNode(l, r));
    }
    levels.push(next);
  }
  const root = levels[ISSUER_TREE_DEPTH].get(0) ?? empty[ISSUER_TREE_DEPTH];
  return {root, leaves, levels, empty};
}

/**
 * The server's answer `{root, depth, leaves: [{index, x, y, did, keyId}]}`
 * (0x-hex), checked: depth 8, indices 0..255 once each, points on P-256, and
 * the root recomputed from the leaves. Throws IssuerTreeError.
 */
export function parseIssuerTree(json: unknown): IssuerTree {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new IssuerTreeError('malformed', 'issuer-tree: the answer is not an object');
  const o = json as Record<string, unknown>;
  const depth = own(o, 'depth');
  if (depth !== ISSUER_TREE_DEPTH) throw new IssuerTreeError('malformed', `issuer-tree: depth ${String(depth)}, the circuits take ${ISSUER_TREE_DEPTH}`);
  const rootText = own(o, 'root');
  if (typeof rootText !== 'string' || rootText.length > MAX_FIELD_TEXT || !FIELD_RE.test(rootText)) throw new IssuerTreeError('malformed', 'issuer-tree: the root is not 0x-hex');
  const root = BigInt(rootText);
  if (root >= FIELD_MODULUS) throw new IssuerTreeError('malformed', 'issuer-tree: the root is not a field element');
  const raw = own(o, 'leaves');
  if (!Array.isArray(raw) || raw.length > ISSUER_TREE_LEAVES) throw new IssuerTreeError('malformed', 'issuer-tree: no leaf list of at most 256');
  const leaves: IssuerTreeLeaf[] = raw.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new IssuerTreeError('malformed', `issuer-tree: leaf ${i} is not an object`);
    const l = item as Record<string, unknown>;
    const index = own(l, 'index');
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= ISSUER_TREE_LEAVES) {
      throw new IssuerTreeError('malformed', `issuer-tree: leaf ${i} has index ${String(index)}, not 0..${ISSUER_TREE_LEAVES - 1}`);
    }
    const x = own(l, 'x');
    const y = own(l, 'y');
    if (typeof x !== 'string' || !HEX32_RE.test(x) || typeof y !== 'string' || !HEX32_RE.test(y)) {
      throw new IssuerTreeError('malformed', `issuer-tree: leaf ${i} coordinates are not 32 bytes of 0x-hex`);
    }
    const xb = fromHex(x.slice(2).toLowerCase());
    const yb = fromHex(y.slice(2).toLowerCase());
    try {
      p256.Point.fromHex(`04${toHex(xb)}${toHex(yb)}`).assertValidity();
    } catch {
      throw new IssuerTreeError('malformed', `issuer-tree: leaf ${i} is not a point on P-256`);
    }
    return {index, x: xb, y: yb};
  });
  const tree = buildIssuerTree(leaves);
  if (tree.root !== root) {
    throw new IssuerTreeError('root_mismatch', `issuer-tree: the leaves hash to 0x${tree.root.toString(16)}, the answer says ${rootText}`);
  }
  return tree;
}

/** The key's index and sibling path, or null when the key is not a leaf of the tree. */
export function keyPath(tree: IssuerTree, x: Uint8Array, y: Uint8Array): KeyPath | null {
  const leaf = tree.leaves.find((l) => toHex(l.x) === toHex(x) && toHex(l.y) === toHex(y));
  if (leaf === undefined) return null;
  const path: bigint[] = [];
  for (let d = 0; d < ISSUER_TREE_DEPTH; d++) {
    const sibling = (leaf.index >> d) ^ 1;
    // An unoccupied sibling is the empty subtree of that level, by the tree's definition.
    path.push(tree.levels[d].get(sibling) ?? tree.empty[d]);
  }
  return {index: leaf.index, path};
}
