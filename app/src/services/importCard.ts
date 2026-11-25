/**
 * The card KProof stores after an import, and the checks shared by the
 * import path (services/submission.ts builds the card).
 */
import {AppError} from '../errors';
import type {CardTypeKey} from '../config/cardTypes';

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
   * What the phone keeps, as strings: name, birth (YYYYMMDD), and when the ID
   * carries them address, rrn (resident registration number), photo (base64),
   * holderDid, issuerDid, credentialType, issuanceDate, expirationDate;
   * ciSource, the material of the circuits' ci input (domain/ciSlot.ts:
   * `name_birth_rrn`, `ci`, or in test environments `name_birth_test`), and
   * ci when that material is CI. A card whose ID carried none of the
   * materials its environment accepts has no ciSource: it is shown, and it
   * must be imported again before it can prove (E2005). So must
   * cards imported before the direct import, which hold ci, telno, sex and no
   * ciSource.
   */
  fields: Record<string, string>;
}

export function isRealDate(yyyymmdd: string): boolean {
  if (!/^\d{8}$/.test(yyyymmdd)) return false;
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  if (y < 1900 || m < 1 || m > 12 || d < 1) return false;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= days;
}
