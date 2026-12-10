/**
 * The circuits' own reference inputs, for checking the app's builder against
 * them: fixtures/reference-{age,ownership,region}.toml were written by
 * circuits/mdl/scripts/gen.mjs (`--envelope 870`, ownership `--flags 0x00`;
 * a made-up holder, entries signed by the throwaway test key at tree index 9,
 * the library vectors' key at index 5). Each is flattened here in the order
 * of the circuit's committed ABI (circuits/mdl/kr-*\/target/*.json), the order
 * mopro hands the witness to the prover.
 */
import * as fs from 'fs';
import * as path from 'path';
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {fromHex, toHex, utf8Decode, utf8Encode} from '../bytes';
import {buildIssuerTree, type IssuerTree} from '../issuerTree';
import {statusKeyId, type CardStatusStatement} from '../statusStatement';
import type {SignedClaim, SignedClaims} from '../signedEntry';
import type {StoredCard} from '../../services/importCard';
import type {RequestInputs} from '../request';

export type RefCircuit = 'age' | 'ownership' | 'region';
export const CIRCUIT_ID = {age: 'mdl_kr_age', ownership: 'mdl_kr_ownership', region: 'mdl_kr_region'} as const;
const DIR = {age: 'kr-age', ownership: 'kr-ownership', region: 'kr-region'} as const;
const CIRCUITS_ROOT = path.resolve(__dirname, '../../../../circuits/mdl');

/** The reference holder's values (gen.mjs defaults). */
export const REF_SCOPE = 'openstoa:login:v1';
/** gen.mjs's default valid_on, 20261210, at noon KST. */
export const REF_NOW_MS = Date.parse('2026-12-10T03:00:00.000Z');
/** The throwaway test issuer key's scalar (ASCII "kproof-test-issuer-key-not-real!"), as in signed-entries.mjs. */
export const TEST_ISSUER_SECRET = fromHex('6b70726f6f662d746573742d6973737565722d6b65792d6e6f742d7265616c21');
const LIBRARY_KEY = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/issuer-signature-vectors.json'), 'utf8')).publicKeyUncompressedHex as string;

export type Toml = Record<string, unknown>;

/** gen.mjs's Prover.toml: `key = <JSON value>` lines, `[table]` headers, `#` comments. */
export function readToml(circuit: RefCircuit): Toml {
  const text = fs.readFileSync(path.join(__dirname, `fixtures/reference-${circuit}.toml`), 'utf8');
  const out: Toml = {};
  let table: Toml = out;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const head = /^\[([a-z_]+)\]$/.exec(line);
    if (head) {
      table = {};
      out[head[1]] = table;
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) throw new Error(`not a TOML line: ${line}`);
    table[line.slice(0, eq).trim()] = JSON.parse(line.slice(eq + 1).trim());
  }
  return out;
}

interface AbiType {
  kind: string;
  length?: number;
  type?: AbiType;
  fields?: Array<{name: string; type: AbiType}>;
}
interface AbiParam {
  name: string;
  type: AbiType;
  visibility: string;
}

export function abiOf(circuit: RefCircuit): AbiParam[] {
  const file = path.join(CIRCUITS_ROOT, DIR[circuit], 'target', `${CIRCUIT_ID[circuit]}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')).abi.parameters;
}

function flatOne(type: AbiType, v: unknown, where: string): string[] {
  switch (type.kind) {
    case 'field':
    case 'integer':
      if (typeof v !== 'number' && typeof v !== 'string') throw new Error(`${where}: not a number`);
      return [BigInt(v).toString()];
    case 'boolean':
      if (typeof v !== 'boolean') throw new Error(`${where}: not a boolean`);
      return [v ? '1' : '0'];
    case 'array':
      if (!Array.isArray(v) || v.length !== type.length) throw new Error(`${where}: not an array of ${type.length}`);
      return v.flatMap((x, i) => flatOne(type.type!, x, `${where}[${i}]`));
    case 'struct': {
      const o = v as Record<string, unknown>;
      return type.fields!.flatMap((f) => flatOne(f.type, o[f.name], `${where}.${f.name}`));
    }
    default:
      throw new Error(`${where}: unknown ABI kind '${type.kind}'`);
  }
}

/** Every input in ABI order, as decimal strings. */
export function flatten(circuit: RefCircuit, toml: Toml): string[] {
  return abiOf(circuit).flatMap((p) => flatOne(p.type, toml[p.name], p.name));
}

/** How many inputs the ABI takes in all, and how many of them are public. */
export function abiCounts(circuit: RefCircuit): {all: number; public: number} {
  const width = (t: AbiType): number => {
    switch (t.kind) {
      case 'array':
        return t.length! * width(t.type!);
      case 'struct':
        return t.fields!.reduce((n, f) => n + width(f.type), 0);
      default:
        return 1;
    }
  };
  const params = abiOf(circuit);
  return {
    all: params.reduce((n, p) => n + width(p.type), 0),
    public: params.filter((p) => p.visibility === 'public').reduce((n, p) => n + width(p.type), 0),
  };
}

const bytes = (v: unknown) => Uint8Array.from(v as number[]);

/** One entry table back to what a card keeps. */
export function claimOf(table: unknown): SignedClaim {
  const t = table as Record<string, unknown>;
  const text = bytes(t.text).subarray(0, t.len as number);
  return {
    text: utf8Decode(text) as string,
    signature: toHex(bytes(t.signature)),
    publicKey: `04${toHex(bytes(t.key_x))}${toHex(bytes(t.key_y))}`,
  };
}

/** The value a kept entry holds (the card's field). */
export function valueOf(claim: SignedClaim): string {
  const m = /"value":"([^"]*)"\}\]\}/.exec(claim.text);
  if (m === null) throw new Error('no value');
  return m[1];
}

export const REF_VC_ID = 'a1b2c3d4-0000-4000-8000-0000000000a1';

/** The issuer tree gen.mjs builds: the library key at 5, the test key at 9. */
export function referenceTree(withTestKey = true): IssuerTree {
  const leaf = (index: number, pub: string) => ({index, x: fromHex(pub.slice(2, 66)), y: fromHex(pub.slice(66, 130))});
  const test = toHex(p256.getPublicKey(TEST_ISSUER_SECRET, false));
  return buildIssuerTree([leaf(5, LIBRARY_KEY), ...(withTestKey ? [leaf(9, test)] : [])]);
}

/** The status statement in `toml` as the card keeps it (one credential id). */
export function statementOf(toml: Toml, table = 'status'): CardStatusStatement {
  const s = toml[table] as Record<string, unknown>;
  const publicKey = `04${toHex(bytes(toml.status_key_x))}${toHex(bytes(toml.status_key_y))}`;
  return {
    keyId: statusKeyId(publicKey),
    publicKey,
    notBefore: String(s.not_before),
    notAfter: String(s.not_after),
    signatures: [toHex(bytes(s.signature))],
  };
}

/** The card the reference inputs come from. */
export function referenceCard(circuit: RefCircuit): StoredCard {
  const toml = readToml(circuit);
  const name = claimOf(toml.name_entry);
  const birth = claimOf(toml.birth_entry);
  const address = toml.address_entry === undefined ? undefined : claimOf(toml.address_entry);
  return {
    type: 'comdl_v1_5',
    importedAt: '2026-12-10T00:00:00.000Z',
    importedFrom: 'https://api.example.test',
    vcIds: [REF_VC_ID],
    statusStatement: statementOf(toml),
    fields: {
      name: valueOf(name),
      birth: valueOf(birth),
      ...(address !== undefined && {address: valueOf(address)}),
    },
    signedClaims: {name, birth, ...(address !== undefined && {address})},
  } as StoredCard;
}

/** The request gen.mjs's defaults answer. */
export function referenceRequest(circuit: RefCircuit): RequestInputs {
  switch (circuit) {
    case 'age':
      return {circuitId: 'mdl_kr_age', scope: REF_SCOPE, label: '1985', conditions: [{kind: 'range', digits: 'YYYYMMDD', from: '19850101', to: '19851231', group: 0}]};
    case 'ownership':
      return {circuitId: 'mdl_kr_ownership', scope: REF_SCOPE};
    case 'region':
      return {circuitId: 'mdl_kr_region', scope: REF_SCOPE, regions: [{area: '경기도'}]};
  }
}

/** Sorted-key JSON without spaces: the serialization the issuer signs (signed-entries.mjs sortedJson). */
export function sortedJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(sortedJson).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${sortedJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** A claim over `text`, signed by the test issuer key (s low unless `highS`). */
export function signClaim(text: string, highS = false): SignedClaim {
  const sig = p256.sign(sha256(utf8Encode(text)), TEST_ISSUER_SECRET, {prehash: false, lowS: true});
  const n = p256.Point.CURVE().n;
  const s = highS ? n - sig.s : sig.s;
  return {
    text,
    signature: `${sig.r.toString(16).padStart(64, '0')}${s.toString(16).padStart(64, '0')}`,
    publicKey: toHex(p256.getPublicKey(TEST_ISSUER_SECRET, false)),
  };
}

/** Re-signs `claim` after `edit` changes its parsed entry. */
export function edited(claim: SignedClaim, edit: (entry: Record<string, any>) => void, highS = false): SignedClaim {
  const entry = JSON.parse(claim.text);
  edit(entry);
  return signClaim(sortedJson(entry), highS);
}

/** What GET /sp/v1/issuer-tree answers for referenceTree (synthetic DIDs and key ids). */
export function issuerTreeAnswer(withTestKey = true): {root: string; depth: number; leaves: Array<{index: number; x: string; y: string; did: string; keyId: string}>} {
  const tree = referenceTree(withTestKey);
  return {
    root: `0x${tree.root.toString(16).padStart(64, '0')}`,
    depth: 8,
    leaves: tree.leaves.map((l) => ({index: l.index, x: `0x${toHex(l.x)}`, y: `0x${toHex(l.y)}`, did: `did:example:issuer-${l.index}`, keyId: `key-${l.index}`})),
  };
}

/** The reference entries re-signed with other values (the test key is in the tree, so they prove). */
export function keptFor(f: {name: string; birth: string; address?: string}): SignedClaims {
  const ref = referenceCard('region').signedClaims!;
  const set = (c: SignedClaim, v: string) => edited(c, (e) => void (e.credentialSubject.privacy[0].value = v));
  return {name: set(ref.name, f.name), birth: set(ref.birth, f.birth), ...(f.address !== undefined && {address: set(ref.address!, f.address)})};
}
