/**
 * The card KProof stores after an import, and the checks shared by the
 * import path (services/submission.ts builds the card).
 */
import {FIRST_BIRTH_DAY} from '@kproof/sdk';
import {AppError} from '../errors';
import type {CardTypeKey} from '../config/cardTypes';
import type {IssuerSignatureRecord} from './issuerSignatureCheck';
import type {CardStatusStatement} from '../domain/statusStatement';
import type {SignedClaims} from '../domain/signedEntry';

/** The mobile ID app sent a card of another type than the person chose. */
export class CardMismatchError extends AppError {
  constructor(
    readonly chose: CardTypeKey,
    readonly received: CardTypeKey,
    receivedCode: string,
  ) {
    super('E6007', `chose ${chose}, received ${received} (${receivedCode})`);
    this.name = 'CardMismatchError';
  }
}

export interface StoredCard {
  type: CardTypeKey;
  /** ISO time the card was imported. */
  importedAt: string;
  /**
   * The KProof server the card was imported through (config/env.ts
   * idImport.serverOrigin); its credential status was checked against that
   * environment's chain. A build for another environment, or a card stored
   * before this was kept (absent), must import it again (E2005).
   */
  importedFrom?: string;
  /**
   * What the phone keeps, as strings: name, birth (YYYYMMDD), and when the ID
   * carries them address, rrn (resident registration number), photo (base64),
   * holderDid, issuerDid, credentialType, issuanceDate, expirationDate;
   * ciSource and ci, recorded at import (domain/ciSlot.ts) and no longer
   * read by any proof: the circuits derive both nullifiers from the signed
   * entries (signedClaims). Cards imported before the direct import hold ci,
   * telno, sex and no signed entries.
   */
  fields: Record<string, string>;
  /**
   * The government signature check made at import (issuerSignatureCheck.ts):
   * claim TYPE names, outcomes and hashes, no claim value. Absent on cards
   * imported before the check existed.
   */
  issuerSignature?: IssuerSignatureRecord;
  /**
   * The government-signed entries the circuits read (name, birth, and the
   * address the card shows when it has one): each one's exact signed text,
   * its signature (r || low s) and the issuer key that made it
   * (domain/signedEntry.ts). A card imported before they were kept has none
   * and must be imported again before it can prove (E2005).
   */
  signedClaims?: SignedClaims;
  /**
   * The ids of the credentials the card was built from, and nothing else
   * about them: they are what the server is asked about for a status
   * statement (services/statusRefresh.ts). A card stored before the ids were
   * kept has none and must be imported again before it can prove (E2008).
   */
  vcIds?: string[];
  /**
   * The server's signed statement that every credential was accepted, valid
   * for a window of KST days (domain/statusStatement.ts). Absent until the
   * first check; a card proves only while it covers today.
   */
  statusStatement?: CardStatusStatement;
}

/** Whether a card was imported through this build's import server (exact origin match; absent is no). */
export function importedHere(card: StoredCard, importOrigin: string): boolean {
  return card.importedFrom === importOrigin;
}

export function isRealDate(yyyymmdd: string): boolean {
  if (!/^\d{8}$/.test(yyyymmdd)) return false;
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  if (yyyymmdd < FIRST_BIRTH_DAY || m < 1 || m > 12 || d < 1) return false;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= days;
}
