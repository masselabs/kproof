/** How a request, a card, a region and a biometry kind read on screen, in the current language. */
import i18n from '../i18n';
import {cardType, isCardTypeKey, type CardTypeKey} from '../config/cardTypes';
import {isSiDo, SI_DO} from '../domain/regions';
import type {Infeasible} from '../domain/predicates';
import type {RequestInputs} from '../domain/request';
import {birthRangeForAge, type RegionArea} from '@kproof/sdk';
import {IN_APP_DAPP_NAME} from '../services/inAppProof';

const t = i18n.t.bind(i18n);

/**
 * A si/do as the person reads it: the Korean name in Korean, its official
 * English name in English. Display only — circuits and request inputs keep the
 * Korean name.
 */
export function regionName(region: string): string {
  if (!isSiDo(region)) throw new Error(`Unknown region '${region}'. Known: ${SI_DO.join(', ')}.`);
  return t(`regions.${region}`);
}

/**
 * The areas a region request lists, as one phrase: a lone si/do by its
 * display name, deeper areas by their Korean names (proper names, with the
 * dong, complex and building after them), several as "one of ...".
 */
export function regionsPhrase(regions: readonly RegionArea[]): string {
  const one = (r: RegionArea) => {
    const area = isSiDo(r.area) ? regionName(r.area) : r.area;
    return [area, r.dong, r.complex, r.building].filter((x): x is string => x !== undefined).join(' ');
  };
  if (regions.length === 0) throw new Error('a region request lists at least one area');
  if (regions.length === 1) return one(regions[0]);
  return t('regionsAny', {list: regions.map(one).join(', ')});
}

const dots = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;

/** Does `ymd` equal what the SDK computes for this international-age bound on `now`? */
function sameAs(ages: {minAge?: number; maxAge?: number}, key: 'birthFrom' | 'birthTo', ymd: string, now: Date): boolean {
  if ((ages.minAge ?? 0) < 0 || (ages.maxAge ?? 0) < 0 || (ages.minAge ?? 0) > 150 || (ages.maxAge ?? 0) > 150) return false;
  return birthRangeForAge(ages, now)[key] === ymd;
}

/**
 * A birth-date range as the person reads it. A range that is exactly an
 * international age today (만 나이) reads as that age; a whole calendar year
 * as "born in"; anything else as dates. Only wording: the proof is the range.
 */
export function birthRangePhrase(range: {birthFrom?: string; birthTo?: string}, now: Date): string {
  const {birthFrom: from, birthTo: to} = range;
  if (from !== undefined && to !== undefined && from.slice(4) === '0101' && to.slice(4) === '1231' && from.slice(0, 4) === to.slice(0, 4)) {
    return t('birthRange.year', {year: from.slice(0, 4)});
  }
  const thisYear = Number(birthRangeForAge({minAge: 0}, now).birthTo!.slice(0, 4));
  const minAge = to === undefined ? undefined : thisYear - Number(to.slice(0, 4));
  const maxAge = from === undefined ? undefined : thisYear - Number(from.slice(0, 4)) - 1;
  const minOk = to === undefined || (minAge !== undefined && sameAs({minAge}, 'birthTo', to, now));
  const maxOk = from === undefined || (maxAge !== undefined && sameAs({maxAge}, 'birthFrom', from, now));
  if (minOk && maxOk) {
    if (from === undefined) return t('birthRange.minAge', {age: minAge});
    if (to === undefined) return t('birthRange.maxAge', {age: maxAge});
    if (minAge === maxAge) return t('birthRange.age', {age: minAge});
    return t('birthRange.ages', {min: minAge, max: maxAge});
  }
  if (from === undefined) return t('birthRange.before', {date: dots(to!)});
  if (to === undefined) return t('birthRange.after', {date: dots(from)});
  return t('birthRange.between', {from: dots(from), to: dots(to)});
}

/** Why this card cannot answer the request, for the request screen. */
export function cannotText(why: Infeasible, inputs: RequestInputs): string {
  switch (why) {
    case 'noNullifierSource':
      return t('cannot.noNullifierSource');
    case 'importAgain':
      return t('cannot.importAgain');
    case 'noAddress':
      return t('cannot.noAddress');
    case 'birthOutside':
      if (inputs.circuitId !== 'mdl_kr_age') throw new Error(`'${why}' does not apply to ${inputs.circuitId}`);
      return t('cannot.birthOutside', {range: birthRangePhrase(inputs, new Date())});
    case 'noDong':
      return t('cannot.noDong');
    case 'noComplex':
      return t('cannot.noComplex');
    case 'noBuilding':
      return t('cannot.noBuilding');
    case 'regionDiffers':
      if (inputs.circuitId !== 'mdl_kr_region') throw new Error(`'${why}' does not apply to ${inputs.circuitId}`);
      return t('cannot.regionDiffers', {region: regionsPhrase(inputs.regions)});
  }
}

export function questionText(inputs: RequestInputs): string {
  switch (inputs.circuitId) {
    case 'mdl_kr_ownership':
      return t('request.question.mdl_kr_ownership');
    case 'mdl_kr_age':
      return t('request.question.mdl_kr_age', {range: birthRangePhrase(inputs, new Date())});
    case 'mdl_kr_region':
      return t('request.question.mdl_kr_region', {region: regionsPhrase(inputs.regions)});
  }
}

export function factText(inputs: RequestInputs): string {
  switch (inputs.circuitId) {
    case 'mdl_kr_ownership':
      return t('request.sendsFact.mdl_kr_ownership');
    case 'mdl_kr_age':
      return t('request.sendsFact.mdl_kr_age', {range: birthRangePhrase(inputs, new Date())});
    case 'mdl_kr_region':
      return t('request.sendsFact.mdl_kr_region', {region: regionsPhrase(inputs.regions)});
  }
}

export function shortWhat(inputs: RequestInputs): string {
  switch (inputs.circuitId) {
    case 'mdl_kr_ownership':
      return t('history.what.mdl_kr_ownership');
    case 'mdl_kr_age':
      return t('history.what.mdl_kr_age', {range: birthRangePhrase(inputs, new Date())});
    case 'mdl_kr_region':
      return t('history.what.mdl_kr_region', {region: regionsPhrase(inputs.regions)});
  }
}

/**
 * The requesting service's name. The app's own in-app requests carry a fixed
 * wire name and read as "KProof app" in the current language.
 */
export function serviceName(dappName: string | undefined): string {
  if (dappName === undefined) return t('request.unnamed');
  if (dappName === IN_APP_DAPP_NAME) return t('request.inAppName');
  return dappName;
}

function cardRow(key: CardTypeKey, field: 'name' | 'plain' | 'short'): string {
  if (!isCardTypeKey(key)) throw new Error(`No display name for card type '${key}'`);
  return t(`cardTypes.${key}.${field}`);
}

export function cardName(key: CardTypeKey): string {
  return cardRow(key, 'name');
}

export function cardPlain(key: CardTypeKey): string {
  return cardRow(key, 'plain');
}

export function cardShort(key: CardTypeKey): string {
  return cardRow(key, 'short');
}

export function cardColor(key: CardTypeKey): string {
  return cardType(key).color;
}

const BIOMETRY_KINDS = ['FaceID', 'TouchID', 'OpticID', 'Fingerprint', 'Face', 'Iris'] as const;
type BiometryKind = (typeof BIOMETRY_KINDS)[number];

export function biometryLabel(kind: string): string {
  // Display only: an unrecognised biometry name still reads as the generic label.
  if (!(BIOMETRY_KINDS as readonly string[]).includes(kind)) return t('biometry.generic');
  return t(`biometry.${kind as BiometryKind}`);
}

/** How long the phone's own check took: "under 0.01 s", "0.04 s", "1.8 s". */
export function durationText(ms: number): string {
  if (ms < 10) return t('done.underTenMs');
  return t('done.seconds', {seconds: ms < 1000 ? (ms / 1000).toFixed(2) : (ms / 1000).toFixed(1)});
}

/** 2026.10.27 */
export function dateDots(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

/** 2026.10.27 19:12, local time */
export function dateTimeDots(ms: number): string {
  const d = new Date(ms);
  return `${dateDots(d.toISOString())} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 10.27 19:12 */
export function shortStamp(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 19900101 -> 1990.01.01 */
export function birthDots(birth: string): string {
  return /^\d{8}$/.test(birth) ? `${birth.slice(0, 4)}.${birth.slice(4, 6)}.${birth.slice(6, 8)}` : birth;
}

/** 홍길동 -> 홍*동; HONG GILDONG -> H*** G******. Display masking only. */
export function maskName(name: string): string {
  const chars = Array.from(name);
  if (chars.length <= 1) return '*';
  if (/^[ㄱ-힝]+$/.test(name)) {
    return chars.length === 2 ? `${chars[0]}*` : `${chars[0]}${'*'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
  }
  return name
    .split(' ')
    .map((w) => (w.length === 0 ? w : w[0] + '*'.repeat(Math.max(0, Array.from(w).length - 1))))
    .join(' ');
}
