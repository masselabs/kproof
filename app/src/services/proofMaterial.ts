/**
 * Everything a proof needs from a stored card, put together and checked the
 * way the circuit will check it, so a card the circuit would refuse is
 * refused here with the reason the person can act on, before the relay hears
 * anything:
 *
 * - no kept signed entries (a card imported before they were kept), entries
 *   that no longer match the card, or a signature that does not verify over
 *   its text: import again (E2005);
 * - an entry the circuit cannot read (longer than its buffer, a value that
 *   needs JSON escaping, another structure, name and birth from two
 *   credentials, two holders), an address with no signed entry, or an issuer
 *   key that is not in the accepted tree: this ID cannot prove (E2010);
 * - an entry that expired before today (KST): E2011.
 *
 * Region proves with the address entry the card's address came from: the
 * newest one (an address-update credential's, when the ID carries one).
 */
import {AppError} from '../errors';
import type {CircuitId} from '../config/circuits';
import {utf8Decode} from '../domain/bytes';
import {keyPath, statusKeyHash, type IssuerTree} from '../domain/issuerTree';
import type {ProofMaterial, ProvingEntry, ProvingStatus} from '../domain/mdlInputs';
import {readSignedEntry, SignedEntryError, type ClaimType, type SignedClaim} from '../domain/signedEntry';
import {kstDate, statusProofParts, StatusStatementError, type CardStatusStatement} from '../domain/statusStatement';
import type {StoredCard} from './importCard';

/** Entry failures that mean the kept data is damaged or stale rather than unusable by the circuit. */
const IMPORT_AGAIN: ReadonlySet<SignedEntryError['kind']> = new Set(['signature']);

function entryOf(claim: SignedClaim, type: ClaimType, field: string | undefined, tree: IssuerTree, validOn: number): ProvingEntry {
  let entry;
  try {
    entry = readSignedEntry(claim, type);
  } catch (err) {
    if (err instanceof SignedEntryError) throw new AppError(IMPORT_AGAIN.has(err.kind) ? 'E2005' : 'E2010', `${type} entry: ${err.message} (${err.kind})`);
    throw err;
  }
  // The card shows and checks the parsed value; the circuit reads the signed bytes. They must be one value.
  if (field === undefined || utf8Decode(entry.value) !== field) throw new AppError('E2005', `the kept ${type} entry does not hold the card's ${type}`);
  if (entry.expiry < validOn) throw new AppError('E2011', `the ${type} entry expired on ${entry.expiry}, before ${validOn}`);
  const key = keyPath(tree, entry.keyX, entry.keyY);
  if (key === null) throw new AppError('E2010', `the key that signed the ${type} entry is not in the accepted issuer tree`);
  return {entry, key};
}

function statusFor(statement: CardStatusStatement, vcIds: readonly string[], vcId: string, validOn: number): ProvingStatus & {keyX: Uint8Array; keyY: Uint8Array} {
  let parts;
  try {
    parts = statusProofParts(statement, vcIds, vcId);
  } catch (err) {
    if (err instanceof StatusStatementError) throw new AppError('E2005', `status statement: ${err.message}`);
    throw err;
  }
  if (parts.notBefore > validOn || validOn > parts.notAfter) {
    throw new AppError('E2007', `the status statement (${parts.notBefore}..${parts.notAfter}) does not cover ${validOn}`);
  }
  return {notBefore: parts.notBefore, notAfter: parts.notAfter, signature: parts.signature, keyX: parts.keyX, keyY: parts.keyY};
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The material for proving `circuit` with `card` on the KST day of `nowMs`.
 * The card's status statement must already be current (statusRefresh.ts).
 * Throws AppError.
 */
export function proofMaterial(card: StoredCard, circuit: CircuitId, tree: IssuerTree, nowMs: number): ProofMaterial {
  const claims = card.signedClaims;
  if (claims === undefined) throw new AppError('E2005', `the ${card.type} card keeps no signed entries`);
  if (card.vcIds === undefined || card.statusStatement === undefined) throw new AppError('E2008', `the ${card.type} card has no status statement`);
  const validOn = Number(kstDate(nowMs));
  const name = entryOf(claims.name, 'name', card.fields.name, tree, validOn);
  const birth = entryOf(claims.birth, 'birth', card.fields.birth, tree, validOn);
  if (name.entry.vcId !== birth.entry.vcId) throw new AppError('E2010', 'the name and birth entries come from two credentials');
  if (!same(name.entry.holder, birth.entry.holder)) throw new AppError('E2010', 'the name and birth entries name two holders');
  const status = statusFor(card.statusStatement, card.vcIds, name.entry.vcId, validOn);
  const material: ProofMaterial = {
    name,
    birth,
    issuerRoot: tree.root,
    validOn,
    statusKeyX: status.keyX,
    statusKeyY: status.keyY,
    statusKey: statusKeyHash(status.keyX, status.keyY),
    status: {notBefore: status.notBefore, notAfter: status.notAfter, signature: status.signature},
  };
  if (circuit !== 'mdl_kr_region') return material;
  // No address at all is the request's condition not being met: the proof is attempted and the
  // service is told so (answerFlow.ts). An address whose signed one-claim entry the ID did not
  // carry cannot be proved (signedClaims.ts keeps the card without it).
  if (card.fields.address === undefined && claims.address === undefined) return material;
  if (claims.address === undefined) throw new AppError('E2010', `the ${card.type} card keeps no signed address entry`);
  const address = entryOf(claims.address, 'address', card.fields.address, tree, validOn);
  if (!same(address.entry.holder, name.entry.holder)) throw new AppError('E2010', 'the address entry names another holder');
  const a = statusFor(card.statusStatement, card.vcIds, address.entry.vcId, validOn);
  return {...material, address, addressStatus: {notBefore: a.notBefore, notAfter: a.notAfter, signature: a.signature}};
}
