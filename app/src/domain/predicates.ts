/**
 * Can this card prove what the request asks? Checked BEFORE proving, with the
 * same arithmetic the circuits use, so a request the card cannot satisfy is
 * explained to the person instead of failing inside the prover.
 */
import type {RequestInputs} from './request';
import {addressPrefix, referenceFirstItem} from './regions';
import type {CardSecrets} from './mdlInputs';
import {identitySlot} from './ciSlot';
import type {IdentityGate} from './identityStatement';
import {importedHere, type StoredCard} from '../services/importCard';

/**
 * `why` is what the screen explains (in the person's language); `reason` is
 * the developer detail logged and sent to the relay, without personal data.
 */
export type Infeasible = 'noNullifierSource' | 'importAgain' | 'ageBelow' | 'noAddress' | 'noDong' | 'regionDiffers';
export type Feasibility = {ok: true} | {ok: false; why: Infeasible; reason: string};

/** Birth year from "YYYYMMDD", as `assert_age` reads the first four bytes. */
export function birthYear(birth: string): number {
  if (!/^\d{8}$/.test(birth)) throw new Error('birth must be eight digits (YYYYMMDD)');
  return Number(birth.slice(0, 4));
}

/**
 * What the feasibility check reads. `ciSlot` is absent when nothing can fill
 * the slot (domain/ciSlot.ts); `'identity'` means the phone identity
 * verification will fill it, which the prove button runs (or refuses, E7005)
 * before any proof.
 */
export type CardForCheck = Omit<CardSecrets, 'ciSlot'> & {ciSlot?: Uint8Array | 'identity'};

/**
 * The ci slot a request is checked with. Proving always passes the identity
 * gate first (services/answerFlow.ts), and the slot is then the verification's
 * material, never the card's own fields. So the check uses that material when
 * a valid verification of this card's holder exists, and otherwise defers to
 * the verification the button starts. Checking the card's own fields here
 * disabled the button for every real card (no registration number, no CI) in
 * production, where name + birth is not accepted, before the verification
 * could be reached (found on the production test, 2026-12-08).
 */
export function slotForRequestCheck(gate: IdentityGate): Uint8Array | 'identity' {
  if (gate.kind === 'ok') return identitySlot(gate.material);
  return 'identity';
}

export function canProve(card: CardForCheck, request: RequestInputs, currentYear: number): Feasibility {
  // Every circuit derives its one-per-person value from the ci slot; a card without one cannot answer any request.
  if (card.ciSlot === undefined) return {ok: false, why: 'noNullifierSource', reason: 'card has no ci slot material; it must be imported again'};
  switch (request.circuitId) {
    case 'mdl_kr_ownership':
      return {ok: true};
    case 'mdl_kr_age': {
      const year = birthYear(card.birth);
      if (currentYear < year || currentYear - year < request.ageThreshold) {
        return {ok: false, why: 'ageBelow', reason: `card is under the requested age ${request.ageThreshold}`};
      }
      return {ok: true};
    }
    case 'mdl_kr_region': {
      if (card.address === undefined || card.address.trim().length === 0) {
        return {ok: false, why: 'noAddress', reason: 'card has no address'};
      }
      // Exactly what the circuit compares: the address's leading words (as
      // many as the listed areas have) and, when the areas name a dong, the
      // first item of the address's trailing reference.
      const head = request.regions[0];
      const level = head.area.split(' ').length;
      const prefix = addressPrefix(card.address, level);
      let dong: string | undefined;
      if (head.dong !== undefined) {
        const item = referenceFirstItem(card.address);
        if (item === null) return {ok: false, why: 'noDong', reason: 'card address has no legal dong reference'};
        dong = item;
      }
      const inList = prefix !== null && request.regions.some((r) => r.area === prefix && r.dong === dong);
      if (!inList) return {ok: false, why: 'regionDiffers', reason: 'card address is not in any requested area'};
      return {ok: true};
    }
  }
}

/**
 * What the request screen shows before the prove button: a card imported
 * through another environment's server must be imported again (the proof
 * path refuses it too, services/answerFlow.ts); otherwise the card is checked
 * with the ci slot the identity verification will fill (slotForRequestCheck).
 */
export function requestFeasibility(card: StoredCard, gate: IdentityGate, importOrigin: string, request: RequestInputs, currentYear: number): Feasibility {
  if (!importedHere(card, importOrigin)) {
    return {ok: false, why: 'importAgain', reason: 'card imported through another server; it must be imported again'};
  }
  return canProve(
    {ciSlot: slotForRequestCheck(gate), name: card.fields.name, birth: card.fields.birth, address: card.fields.address},
    request,
    currentYear,
  );
}
