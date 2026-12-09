/**
 * Can this card prove what the request asks? The same arithmetic the circuits
 * use. A request's condition (birth range, area) is NOT checked before
 * proving: the person approves, the circuit decides, and the service is told
 * either way. These predicates name the cause after a proof fails
 * (services/answerFlow.ts: an unmet condition answers E2002), and they decide
 * the flows that do have to come first: a card that must be imported again.
 */
import type {RequestInputs} from './request';
import {addressPrefix, detailFirstWord, referenceFirstItem, referenceLastItemCompact} from './regions';
import {compactComplex, conditionsHold} from '@kproof/sdk';
import type {CardSecrets} from './mdlInputs';
import {identitySlot} from './ciSlot';
import type {IdentityGate} from './identityStatement';
import {importedHere, type StoredCard} from '../services/importCard';

/**
 * `why` is what the screen explains (in the person's language); `reason` is
 * the developer detail logged and sent to the relay, without personal data.
 */
export type Infeasible = 'noNullifierSource' | 'importAgain' | 'birthOutside' | 'noAddress' | 'noDong' | 'noComplex' | 'noBuilding' | 'regionDiffers';
export type Feasibility = {ok: true} | {ok: false; why: Infeasible; reason: string};

/** The reasons that are the request's condition not being met, rather than a step the person still has to take. */
const UNMET_CONDITIONS: ReadonlySet<Infeasible> = new Set<Infeasible>(['birthOutside', 'noAddress', 'noDong', 'noComplex', 'noBuilding', 'regionDiffers']);

/** True when the card cannot answer only because it does not meet the request's condition. */
export function isUnmetCondition(f: Feasibility): boolean {
  return !f.ok && UNMET_CONDITIONS.has(f.why);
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

export function canProve(card: CardForCheck, request: RequestInputs): Feasibility {
  // Every circuit derives its one-per-person value from the ci slot; a card without one cannot answer any request.
  if (card.ciSlot === undefined) return {ok: false, why: 'noNullifierSource', reason: 'card has no ci slot material; it must be imported again'};
  switch (request.circuitId) {
    case 'mdl_kr_ownership':
      return {ok: true};
    case 'mdl_kr_age': {
      // The circuit reads the 8 digits YYYYMMDD and holds when some group's
      // conditions all hold: the SDK's conditionsHold is that same rule.
      if (!/^\d{8}$/.test(card.birth)) return {ok: false, why: 'birthOutside', reason: 'card birth date is not eight digits'};
      if (!conditionsHold(card.birth, request.conditions)) {
        return {ok: false, why: 'birthOutside', reason: 'card birth date meets none of the requested condition groups'};
      }
      return {ok: true};
    }
    case 'mdl_kr_region': {
      if (card.address === undefined || card.address.trim().length === 0) {
        return {ok: false, why: 'noAddress', reason: 'card has no address'};
      }
      // Exactly what the circuit compares: the address's leading words (as
      // many as the listed areas have) and, when the areas name them, the
      // trailing reference's first item (dong) and last item without spaces
      // (complex), and the detail's first word (building).
      const head = request.regions[0];
      const level = head.area.split(' ').length;
      const prefix = addressPrefix(card.address, level);
      let dong: string | undefined;
      if (head.dong !== undefined) {
        const item = referenceFirstItem(card.address);
        if (item === null) return {ok: false, why: 'noDong', reason: 'card address has no legal dong reference'};
        dong = item;
      }
      let complex: string | undefined;
      if (head.complex !== undefined) {
        const item = referenceLastItemCompact(card.address, head.dong !== undefined);
        if (item === null) return {ok: false, why: 'noComplex', reason: 'card address has no complex in its reference'};
        complex = item;
      }
      let building: string | undefined;
      if (head.building !== undefined) {
        const word = detailFirstWord(card.address);
        if (word === null) return {ok: false, why: 'noBuilding', reason: 'card address has no detail before its reference'};
        building = word;
      }
      const inList = prefix !== null && request.regions.some((r) =>
        r.area === prefix && r.dong === dong && r.building === building
        && (r.complex === undefined ? complex === undefined : compactComplex(r.complex) === complex));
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
export function requestFeasibility(card: StoredCard, gate: IdentityGate, importOrigin: string, request: RequestInputs): Feasibility {
  if (!importedHere(card, importOrigin)) {
    return {ok: false, why: 'importAgain', reason: 'card imported through another server; it must be imported again'};
  }
  return canProve(
    {ciSlot: slotForRequestCheck(gate), name: card.fields.name, birth: card.fields.birth, address: card.fields.address},
    request,
  );
}
