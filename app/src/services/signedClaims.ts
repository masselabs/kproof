/**
 * Which government-signed entries a card keeps for the circuits
 * (domain/signedEntry.ts), chosen at import from the entries whose signature
 * verified (issuerSignatureCheck.ts):
 *
 * - name and birth: the identity credential's one-claim entries holding the
 *   card's name and birth. Every circuit needs both, so an ID without them is
 *   refused (E6006);
 * - address, when the card shows one: the entry the card's address came from
 *   -- an address-update credential's before the identity credential's, the
 *   newest by issuance date among equals (decision: the app always proves
 *   with the newest address). When there is none, the card is kept without
 *   it and cannot prove a region (E2010 at proof time).
 *
 * No value is logged here.
 */
import {AppError} from '../errors';
import type {SignedClaim, SignedClaims} from '../domain/signedEntry';
import type {CheckedEntry} from './issuerSignatureCheck';
import {CREDENTIAL_TYPES} from './submission';
import type {StoredCard} from './importCard';

interface Candidate {
  type: string;
  value: string;
  role: 'identity' | 'address';
  vcId: string;
  issued: string;
  claim: SignedClaim;
}

function candidateOf({entry, match}: CheckedEntry): Candidate | null {
  const subject = entry.credentialSubject as Record<string, unknown> | undefined;
  const privacy = subject && typeof subject === 'object' ? subject.privacy : undefined;
  // The circuits read an entry of exactly one claim.
  if (!Array.isArray(privacy) || privacy.length !== 1) return null;
  const item = privacy[0] as Record<string, unknown> | null;
  if (!item || typeof item.type !== 'string' || typeof item.value !== 'string') return null;
  const assertion = entry.assertion as Record<string, unknown> | undefined;
  const code = assertion && typeof assertion === 'object' ? assertion.code : undefined;
  if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(CREDENTIAL_TYPES, code)) return null;
  return {
    type: item.type,
    value: item.value,
    role: CREDENTIAL_TYPES[code].role,
    vcId: typeof entry.id === 'string' ? entry.id : '',
    issued: typeof entry.issuanceDate === 'string' ? entry.issuanceDate : '',
    claim: {text: match.text, signature: match.signature, publicKey: match.publicKey},
  };
}

/** An address-update credential's entry first, then the later issuance date (ISO text sorts by time). */
function newerFirst(a: Candidate, b: Candidate): number {
  if (a.role !== b.role) return a.role === 'address' ? -1 : 1;
  if (a.issued === b.issued) return 0;
  return a.issued > b.issued ? -1 : 1;
}

/** The entries `card` keeps. Throws AppError E6006 when the name or birth entry is missing. */
export function keptSignedClaims(matched: readonly CheckedEntry[], card: StoredCard, log: (m: string) => void): SignedClaims {
  const all = matched.map(candidateOf).filter((c): c is Candidate => c !== null);
  const identity = (type: 'name' | 'birth') => {
    const c = all.find((x) => x.type === type && x.role === 'identity' && x.value === card.fields[type]);
    if (c === undefined) throw new AppError('E6006', `the ID has no signed one-claim '${type}' entry for the card's ${type}`);
    return c;
  };
  const name = identity('name');
  const birth = identity('birth');
  // Design open item: the circuits require one credential id for the name and birth entries.
  log(`mobile ID import: name and birth entries ${name.vcId === birth.vcId ? 'share one credential id' : 'carry two credential ids'}`);
  const kept: SignedClaims = {name: name.claim, birth: birth.claim};
  const address = card.fields.address;
  if (address === undefined) return kept;
  const newest = all.filter((c) => c.type === 'address' && c.value === address).sort(newerFirst)[0];
  if (newest === undefined) {
    log('mobile ID import: no signed one-claim address entry holds the card address; region proofs will refuse');
    return kept;
  }
  log(`mobile ID import: address entry from ${newest.role === 'address' ? 'the address-update credential' : 'the identity credential'}`);
  return {...kept, address: newest.claim};
}
