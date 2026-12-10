/**
 * The government (issuer) signature on every credential entry of a mobile ID
 * submission, checked on the phone at import (domain/issuerSignature.ts for
 * the bytes and the key; services/issuerKeys.ts for the issuer's keys).
 *
 * The result is kept on the card -- claim TYPE names, which serialisation
 * matched, whether the key is the issuer's, the issuer DID and a hash of the
 * signed bytes; never a claim value -- and logged.
 *
 * Whether a failure stops the import is ONE flag, REJECT_ON_SIGNATURE_FAILURE.
 * Off, the import goes on and the card shows the result. On, a signature that
 * does not verify is E6012 and keys that could not be fetched are E6013
 * (try again), and nothing is stored.
 */
import {AppError} from '../errors';
import {CANDIDATE_NAMES, itemOf, ITEM_FAILURES, matchEntry, type CandidateName, type IssuerKey, type ItemFailure, type ItemSignatureResult, type SignedMatch} from '../domain/issuerSignature';
import {fetchIssuerKeys, IssuerKeysError, type IssuerKeysDeps, type IssuerKeysFailure} from './issuerKeys';

/**
 * The policy. `false` while the signed bytes are being confirmed on real IDs:
 * measure and show, never block. Set to `true` to refuse an ID whose
 * government signature does not verify.
 */
export const REJECT_ON_SIGNATURE_FAILURE = true;

export const SIGNATURE_OUTCOMES = ['verified', 'failed', 'unchecked', 'error'] as const;
export type SignatureOutcome = (typeof SIGNATURE_OUTCOMES)[number];

export interface IssuerSignatureRecord {
  /** ISO time of the check. */
  checkedAt: string;
  /**
   * `verified`: every entry's signature recovers a current issuer key;
   * `failed`: at least one does not;
   * `unchecked`: the issuer's keys could not be fetched (and nothing failed);
   * `error`: the check itself broke (a bug, logged).
   */
  outcome: SignatureOutcome;
  items: ItemSignatureResult[];
}

/** Failures that say the signature is wrong, as against keys that could not be had. */
const HARD: ReadonlySet<ItemFailure> = new Set(['no_signature', 'bad_signature', 'no_candidate', 'revoked_key', 'no_issuer', 'unknown_issuer']);

const KEY_FAILURES: Readonly<Record<IssuerKeysFailure, ItemFailure>> = {
  network: 'network',
  unknown_did: 'unknown_issuer',
  malformed: 'keys_unavailable',
  http: 'keys_unavailable',
};

function outcomeOf(items: readonly ItemSignatureResult[]): SignatureOutcome {
  if (items.length === 0) return 'failed';
  if (items.some((i) => i.failure !== undefined && HARD.has(i.failure))) return 'failed';
  if (items.some((i) => !i.keyMatches)) return 'unchecked';
  return 'verified';
}

/** A verified entry and what it gives the circuits (services/signedClaims.ts picks the ones a card keeps). */
export interface CheckedEntry {
  entry: Record<string, unknown>;
  match: SignedMatch;
}

/** Checks every entry. Issuer keys are fetched once per issuer DID. Throws only on a bug, never on the submission's contents or the network. */
export async function checkIssuerSignatures(deps: IssuerKeysDeps, entries: unknown, now: Date, signal?: AbortSignal): Promise<IssuerSignatureRecord> {
  return (await checkIssuerSignaturesWithEntries(deps, entries, now, signal)).record;
}

/** checkIssuerSignatures, plus every entry that verified with its signed text, signature and key. */
export async function checkIssuerSignaturesWithEntries(
  deps: IssuerKeysDeps,
  entries: unknown,
  now: Date,
  signal?: AbortSignal,
): Promise<{record: IssuerSignatureRecord; matched: CheckedEntry[]}> {
  const list = Array.isArray(entries) ? entries.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && !Array.isArray(e)) : [];
  const keysByDid = new Map<string, Promise<IssuerKey[] | ItemFailure>>();
  const keysFor = (did: string) => {
    let p = keysByDid.get(did);
    if (!p) {
      p = fetchIssuerKeys(deps, did, signal).catch((e: unknown) => {
        if (e instanceof IssuerKeysError) return KEY_FAILURES[e.kind];
        throw e;
      });
      keysByDid.set(did, p);
    }
    return p;
  };
  const items: ItemSignatureResult[] = [];
  const matched: CheckedEntry[] = [];
  for (const entry of list) {
    const {issuerDid} = itemOf(entry);
    if (issuerDid === null) {
      items.push({...itemOf(entry), candidate: 'none', keyMatches: false, failure: 'no_issuer'});
      continue;
    }
    const keys = await keysFor(issuerDid);
    if (typeof keys === 'string') {
      items.push({...itemOf(entry), candidate: 'none', keyMatches: false, failure: keys});
      continue;
    }
    const {result, match} = matchEntry(entry, keys);
    items.push(result);
    if (match !== null) matched.push({entry, match});
  }
  return {record: {checkedAt: now.toISOString(), outcome: outcomeOf(items), items}, matched};
}

/** One line per import for the device log: types, candidates, failures, issuer DIDs. No value, no hash. */
export function describeSignatures(record: IssuerSignatureRecord): string {
  const items = record.items.map((i) => `${i.credential}/${i.item}=${i.keyMatches ? i.candidate : `none(${i.failure ?? '?'})`}`);
  const issuers = [...new Set(record.items.map((i) => i.issuerDid ?? 'none'))];
  return `issuer signatures ${record.outcome}: ${items.join(' | ') || 'no entries'}; issuer ${issuers.join(', ')}`;
}

/** Applies the policy: in reject mode, a failed check is E6012 and an unchecked one E6013. Measure mode passes everything. */
export function enforceSignaturePolicy(record: IssuerSignatureRecord, reject: boolean): void {
  if (!reject) return;
  const failures = record.items.filter((i) => !i.keyMatches).map((i) => `${i.item}: ${i.failure ?? '?'}`).join(', ');
  if (record.outcome === 'verified') return;
  if (record.outcome === 'unchecked') throw new AppError('E6013', `issuer keys could not be fetched (${failures})`);
  if (record.outcome === 'failed') throw new AppError('E6012', `issuer signature did not verify (${failures || 'no entries'})`);
  if (record.outcome === 'error') throw new AppError('E6013', 'the issuer signature check broke');
  throw new Error(`Unknown signature outcome '${String(record.outcome)}'. Known: ${SIGNATURE_OUTCOMES.join(', ')}.`);
}

const ITEM_NAME_RE = /^(\?|[A-Za-z0-9_.-]{1,48})(\+(\?|[A-Za-z0-9_.-]{1,48}))*$/;
const CODE_RE = /^(\?|[A-Za-z0-9_.-]{1,48})$/;
const STORED_DID_RE = /^(?=.{8,200}$)did:[a-z0-9]+(?::[A-Za-z0-9._-]+)+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MAX_ITEMS = 64;

/**
 * A stored record as read back from the vault; null when it is not one this
 * build wrote (the card is kept, without the record). Only the fields above
 * are kept, so nothing else can ride along on a card.
 */
export function parseSignatureRecord(v: unknown): IssuerSignatureRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.checkedAt !== 'string' || Number.isNaN(Date.parse(o.checkedAt))) return null;
  if (!SIGNATURE_OUTCOMES.includes(o.outcome as SignatureOutcome)) return null;
  if (!Array.isArray(o.items) || o.items.length > MAX_ITEMS) return null;
  const items: ItemSignatureResult[] = [];
  for (const raw of o.items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const i = raw as Record<string, unknown>;
    if (typeof i.item !== 'string' || !ITEM_NAME_RE.test(i.item)) return null;
    if (typeof i.credential !== 'string' || !CODE_RE.test(i.credential)) return null;
    if (i.issuerDid !== null && (typeof i.issuerDid !== 'string' || !STORED_DID_RE.test(i.issuerDid))) return null;
    if (i.candidate !== 'none' && !CANDIDATE_NAMES.includes(i.candidate as CandidateName)) return null;
    if (typeof i.keyMatches !== 'boolean') return null;
    if (i.signedSha256 !== undefined && (typeof i.signedSha256 !== 'string' || !SHA256_RE.test(i.signedSha256))) return null;
    if (i.failure !== undefined && !ITEM_FAILURES.includes(i.failure as ItemFailure)) return null;
    for (const k of ['signedBytes', 'envelopeBytes'] as const) if (i[k] !== undefined && !(Number.isInteger(i[k]) && (i[k] as number) >= 0 && (i[k] as number) <= 1_000_000)) return null;
    items.push({
      item: i.item,
      credential: i.credential,
      issuerDid: i.issuerDid as string | null,
      candidate: i.candidate as CandidateName | 'none',
      keyMatches: i.keyMatches,
      ...(i.signedSha256 !== undefined && {signedSha256: i.signedSha256 as string}),
      ...(i.signedBytes !== undefined && {signedBytes: i.signedBytes as number}),
      ...(i.envelopeBytes !== undefined && {envelopeBytes: i.envelopeBytes as number}),
      ...(i.failure !== undefined && {failure: i.failure as ItemFailure}),
    });
  }
  return {checkedAt: o.checkedAt, outcome: o.outcome as SignatureOutcome, items};
}
