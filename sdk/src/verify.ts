/**
 * Verifies a KProof answer against the request that asked for it.
 *
 * Every check is listed in the outcome, passed or not, so a caller can show
 * exactly why an answer was refused. An answer is `valid` only when every
 * check passes.
 *
 * What this does NOT establish yet: that the ID data inside the proof came
 * from the government. The mobile ID circuits do not check an issuer
 * signature today (the KOMSCO message spec is not read yet), so `issuerVerified`
 * is always false and a proof shows that the prover KNEW data satisfying the
 * statement, not that a government issued it.
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { lookupCircuit, lookupNetwork, type CircuitId, type CircuitLayout, type Environment } from './circuits.js';
import { MAX_BUILDING_BYTES, MAX_REGIONS, checkRegions, checkText, compactComplex, regionLabel, type RegionArea } from './requests.js';
import { checkConditions, checkLabel, conditionSetHash, describeConditionsText } from './conditions.js';

export interface VerifyRequest {
  circuitId: CircuitId;
  /** The `inputs` the request was created with (`buildInputs`). */
  inputs: Record<string, unknown>;
}

export interface VerifyAnswer {
  status: string;
  circuit?: string;
  proof?: string;
  publicInputs?: string[];
}

export interface Check {
  name: 'status' | 'circuit' | 'public_input_count' | 'public_input_format' | 'scope' | 'anonymous' | 'birth_conditions' | 'region' | 'on_chain';
  ok: boolean;
  detail: string;
}

export interface VerifyOutcome {
  valid: boolean;
  checks: Check[];
  /** 0x-prefixed 32-byte nullifier, present when the public inputs could be read. */
  nullifier?: string;
  issuerVerified: false;
  network: { chainId: number; verifier: string };
}

export interface CheckOptions {
  environment: Environment;
}

export interface VerifyOptions extends CheckOptions {
  fetchImpl?: typeof fetch;
}

const WORD_RE = /^0x[0-9a-fA-F]{64}$/;
const HEX_RE = /^0x(?:[0-9a-fA-F]{2})*$/;
/** keccak256("verify(bytes,bytes32[])")[:4] — the same selector circuits/scripts/verify-onchain.sh uses. */
const VERIFY_SELECTOR = 'ea50d0e4';
const REGION_BYTES = 64;
const BUILDING_BYTES = MAX_BUILDING_BYTES;
const padRegion = (text: string) => padTo(text, REGION_BYTES);

const utf8 = (s: string) => new TextEncoder().encode(s);
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** keccak256 of the UTF-8 scope string: what the app puts in the `scope` public input. */
export function scopeHash(scope: string): Uint8Array {
  return keccak_256(utf8(scope));
}

function padTo(text: string, size: number): Uint8Array {
  const bytes = utf8(text);
  if (bytes.length > size) throw new Error(`'${text}' is ${bytes.length} bytes, more than ${size}`);
  const padded = new Uint8Array(size);
  padded.set(bytes);
  return padded;
}

/**
 * One area's entry, as the circuit computes it from the address:
 * keccak256(area64 || dong64 || complex64 || building32), each zero-padded,
 * a part the area does not name all zero, the complex with its spaces removed.
 */
export function regionEntryHash(region: RegionArea): Uint8Array {
  const pre = new Uint8Array(REGION_BYTES * 3 + BUILDING_BYTES);
  pre.set(padRegion(region.area), 0);
  if (region.dong !== undefined) pre.set(padRegion(region.dong), REGION_BYTES);
  if (region.complex !== undefined) pre.set(padRegion(compactComplex(region.complex)), REGION_BYTES * 2);
  if (region.building !== undefined) pre.set(padTo(region.building, BUILDING_BYTES), REGION_BYTES * 3);
  return keccak_256(pre);
}

/**
 * The `region_set` public input: keccak256 of the areas' entries sorted
 * ascending, padded with all-zero entries to 16. The app builds the same list
 * from the same request, so the order is fixed by the entries, not by how the
 * service listed them.
 */
export function regionSetHash(regions: readonly RegionArea[]): Uint8Array {
  if (regions.length === 0 || regions.length > MAX_REGIONS) throw new Error(`1 to ${MAX_REGIONS} regions, got ${regions.length}`);
  return keccak_256(regionSetBytes(regions));
}

/** The 16 entries the circuit hashes into `region_set` (and takes as its private list), 512 bytes. */
export function regionSetBytes(regions: readonly RegionArea[]): Uint8Array {
  const entries = regions.map(regionEntryHash).sort(compareBytes);
  const flat = new Uint8Array(MAX_REGIONS * 32);
  entries.forEach((e, i) => flat.set(e, i * 32));
  return flat;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - b[i]!;
    if (d !== 0) return d;
  }
  return 0;
}

/** The calendar year in Korea (UTC+9, no daylight saving) at `date`. */
export function koreanYear(date: Date): number {
  return new Date(date.getTime() + 9 * 3600_000).getUTCFullYear();
}

function wordValue(word: string): bigint {
  return BigInt(word);
}

/** `count` one-byte words starting at `offset`, as bytes; throws when a word is not a byte. */
export function readBytes(words: readonly string[], offset: number, count: number): Uint8Array {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const word = words.at(offset + i);
    if (word === undefined) throw new Error(`public input ${offset + i} is missing`);
    const v = wordValue(word);
    if (v > 255n) throw new Error(`public input ${offset + i} is ${word}, not a single byte`);
    out[i] = Number(v);
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** ABI-encodes verify(bytes proof, bytes32[] publicInputs). */
export function encodeVerifyCall(proofHex: string, publicInputs: readonly string[]): string {
  const proof = proofHex.slice(2);
  const word = (n: number) => n.toString(16).padStart(64, '0');
  const proofLen = proof.length / 2;
  const proofPadded = proof + '0'.repeat((64 - (proof.length % 64)) % 64);
  const proofPart = word(proofLen) + proofPadded;
  const inputsPart = word(publicInputs.length) + publicInputs.map((w) => w.slice(2).toLowerCase()).join('');
  const head = word(64) + word(64 + proofPart.length / 2);
  return `0x${VERIFY_SELECTOR}${head}${proofPart}${inputsPart}`;
}

/** eth_call to the circuit's verifier. True only for an explicit `true` return. */
export async function verifyOnChain(
  rpcUrl: string,
  verifier: string,
  proofHex: string,
  publicInputs: readonly string[],
  fetchImpl: typeof fetch = fetch.bind(globalThis),
): Promise<{ ok: boolean; detail: string }> {
  const res = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: verifier, data: encodeVerifyCall(proofHex, publicInputs) }, 'latest'] }),
  });
  if (!res.ok) throw new Error(`RPC ${rpcUrl} answered HTTP ${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: { message?: unknown } };
  if (body.error) return { ok: false, detail: `verifier reverted: ${String(body.error.message)}` };
  if (typeof body.result !== 'string') throw new Error(`RPC ${rpcUrl} returned no result`);
  const ok = /^0x0*1$/.test(body.result);
  return { ok, detail: ok ? 'verifier returned true' : `verifier returned ${body.result}` };
}

function check(checks: Check[], name: Check['name'], fn: () => string): boolean {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail });
    return true;
  } catch (err) {
    checks.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

function circuitChecks(checks: Check[], id: CircuitId, layout: CircuitLayout, words: string[], inputs: Record<string, unknown>): void {
  check(checks, 'scope', () => {
    const expected = scopeHash(checkText('scope', inputs.scope));
    if (!sameBytes(readBytes(words, layout.scope, 32), expected)) throw new Error('the proof was made for a different scope');
    return 'matches the request';
  });
  if (id === 'mdl_kr_ownership') {
    const flags = layout.extra.discloseFlags!;
    const commit = layout.extra.ownerCommit!;
    check(checks, 'anonymous', () => {
      // An ownership request asks for nothing about the holder, and the app
      // answers anonymously: no attribute compared, the commitment all zero.
      // A proof carrying a commitment to the holder's attributes answers a
      // question the request did not ask.
      if (BigInt(words[flags.offset]!) !== 0n) throw new Error('the proof compares attributes of the holder; the request asked for none');
      if (readBytes(words, commit.offset, commit.words).some((b) => b !== 0)) throw new Error('the proof carries an attribute commitment; the request asked for none');
      return 'no attribute compared';
    });
  }
  if (id === 'mdl_kr_age') {
    const field = layout.extra.conditionSet!;
    check(checks, 'birth_conditions', () => {
      // The request's own conditions and label, checked as the SDK built them,
      // hashed as the circuit hashes its 16 slots.
      checkLabel(inputs.label);
      const conditions = checkConditions(inputs.conditions);
      if (!sameBytes(readBytes(words, field.offset, field.words), conditionSetHash(conditions))) throw new Error('the proof is not for the requested birth-date conditions');
      return describeConditionsText(conditions, 'en').replace(/\n/g, ' ');
    });
  }
  if (id === 'mdl_kr_region') {
    const field = layout.extra.regionSet!;
    check(checks, 'region', () => {
      const regions = checkRegions(inputs.regions);
      if (!sameBytes(readBytes(words, field.offset, field.words), regionSetHash(regions))) throw new Error('the proof is not for the requested areas');
      return regions.map(regionLabel).join(' | ');
    });
  }
}

interface Checked {
  checks: Check[];
  nullifier?: string;
  network: VerifyOutcome['network'];
  /** Set only when the answer got far enough for its proof to be checked: shape and format passed. */
  proof?: { hex: string; words: string[] };
}

function outcomeOf({ checks, nullifier, network }: Checked): VerifyOutcome {
  return {
    valid: checks.length > 0 && checks.every((c) => c.ok),
    checks,
    ...(nullifier !== undefined && { nullifier }),
    issuerVerified: false,
    network,
  };
}

function runChecks(request: VerifyRequest, answer: VerifyAnswer, options: CheckOptions): Checked {
  const network = lookupNetwork(options.environment);
  const { id, layout } = lookupCircuit(request.circuitId);
  const verifier = network.verifiers[id];
  const checks: Check[] = [];
  const net = { chainId: network.chainId, verifier };

  if (!check(checks, 'status', () => {
    if (answer.status !== 'completed') throw new Error(`the answer is '${answer.status}', not 'completed'`);
    return 'completed';
  })) return { checks, network: net };
  check(checks, 'circuit', () => {
    if (answer.circuit !== id) throw new Error(`the answer is for '${String(answer.circuit)}', the request asked '${id}'`);
    return id;
  });
  const words = answer.publicInputs;
  if (!check(checks, 'public_input_count', () => {
    if (!Array.isArray(words)) throw new Error('the answer has no public inputs');
    if (words.length !== layout.publicInputs) throw new Error(`${words.length} public inputs, ${id} has ${layout.publicInputs}`);
    return `${words.length}`;
  }) || !words) return { checks, network: net };
  if (!check(checks, 'public_input_format', () => {
    const bad = words.findIndex((w) => typeof w !== 'string' || !WORD_RE.test(w));
    if (bad !== -1) throw new Error(`public input ${bad} is not a 32-byte hex word`);
    if (typeof answer.proof !== 'string' || !HEX_RE.test(answer.proof) || answer.proof.length <= 2) throw new Error('the proof is not 0x-prefixed hex');
    return 'ok';
  })) return { checks, network: net };

  let nullifier: string | undefined;
  try {
    nullifier = `0x${toHex(readBytes(words, layout.nullifier, 32))}`;
  } catch {
    nullifier = undefined;
  }
  circuitChecks(checks, id, layout, words, request.inputs);
  return { checks, nullifier, network: net, proof: { hex: answer.proof!, words } };
}

/**
 * Every check `verifyAnswer` makes EXCEPT the proof itself: the answer's
 * status, circuit, public-input shape, and that the public inputs say what the
 * request asked (scope, age or region, year). No network call. `valid` here
 * means the answer is for this request; it says nothing about the proof.
 *
 * For a caller that checks the proof another way (off-chain, with
 * `@kproof/sdk/offchain`) and wants to refuse an answer for another request
 * before spending a verifier call on it.
 */
export function checkAnswer(request: VerifyRequest, answer: VerifyAnswer, options: CheckOptions): VerifyOutcome {
  return outcomeOf(runChecks(request, answer, options));
}

export async function verifyAnswer(request: VerifyRequest, answer: VerifyAnswer, options: VerifyOptions): Promise<VerifyOutcome> {
  const checked = runChecks(request, answer, options);
  const { proof } = checked;
  if (!proof) return outcomeOf(checked);
  try {
    const result = await verifyOnChain(lookupNetwork(options.environment).rpcUrl, checked.network.verifier, proof.hex, proof.words, options.fetchImpl);
    checked.checks.push({ name: 'on_chain', ok: result.ok, detail: result.detail });
  } catch (err) {
    checked.checks.push({ name: 'on_chain', ok: false, detail: `could not ask the verifier: ${err instanceof Error ? err.message : String(err)}` });
  }
  return outcomeOf(checked);
}
