/**
 * Builds the `inputs` of a proof request and checks them before anything is
 * sent. The KProof app checks the same rules again on its side; the relay does
 * not read `inputs` at all.
 */
import type { CircuitId } from './circuits.js';
import { lookupCircuit } from './circuits.js';
import { checkConditions, checkLabel } from './conditions.js';

export const MAX_TEXT_LENGTH = 256;

/**
 * Korean si/do names, current official forms: 전라북도 became 전북특별자치도
 * on 2024-01-18 and 강원도 became 강원특별자치도 on 2023-06-11.
 */
export const SI_DO = [
  '서울특별시', '부산광역시', '대구광역시', '인천광역시', '광주광역시', '대전광역시',
  '울산광역시', '세종특별자치시', '경기도', '강원특별자치도', '충청북도', '충청남도',
  '전북특별자치도', '전라남도', '경상북도', '경상남도', '제주특별자치도',
] as const;
export type SiDo = typeof SI_DO[number];

export type InputField = 'scope' | 'label' | 'conditions' | 'regions';
export type InputProblem =
  | 'empty'
  | 'too_long'
  | 'control_characters'
  | 'not_an_integer'
  | 'out_of_range'
  | 'unknown_region'
  | 'malformed'
  | 'duplicate'
  | 'mixed';

export class InputError extends Error {
  constructor(readonly field: InputField, readonly problem: InputProblem, message: string) {
    super(message);
    this.name = 'InputError';
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Trimmed text: non-empty, at most 256 characters (code points), no control characters. */
export function checkText(field: 'scope' | 'regions', raw: unknown): string {
  if (typeof raw !== 'string') throw new InputError(field, 'empty', `${field} must be a string`);
  const value = raw.trim();
  if (value.length === 0) throw new InputError(field, 'empty', `${field} is empty`);
  if ([...value].length > MAX_TEXT_LENGTH) throw new InputError(field, 'too_long', `${field} is longer than ${MAX_TEXT_LENGTH} characters`);
  if (CONTROL_CHARS.test(value)) throw new InputError(field, 'control_characters', `${field} contains a line break or control character`);
  return value;
}

/**
 * One area of a region request. `area` is the address's leading words in
 * road-name address order -- si/do, then si/gun/gu, administrative gu,
 * eup/myeon -- one to four words joined by one space: "경기도",
 * "경기도 성남시", "경기도 성남시 분당구". `dong` is a legal dong (법정동), read
 * from the address's trailing "(dong, complex)" reference; it needs at least
 * the si/gun/gu in `area`, because dong names repeat across them.
 */
export interface RegionArea {
  area: string;
  dong?: string;
  /**
   * An apartment complex: the last item of the address's trailing reference
   * ("가상마을아파트" in "(가상동, 가상마을아파트)"), compared with spaces
   * removed, because the address register and the ID space the same name
   * differently. Needs the si/gun/gu in `area`, and `dong` unless the area
   * ends with an eup or myeon (whose reference holds the complex alone).
   */
  complex?: string;
  /** A building of that complex ("101동"): the first word of the address's detail. Needs `complex`. */
  building?: string;
}

/** Up to this many areas; the proof shows the address is in one of them, not which. */
export const MAX_REGIONS = 16;
export const MAX_REGION_WORDS = 4;
/** Each area, dong and complex (spaces removed), in UTF-8 bytes: the circuit's fixed buffers. */
export const MAX_REGION_BYTES = 64;
/** A building name, in UTF-8 bytes. */
export const MAX_BUILDING_BYTES = 32;

/** A complex name as the circuit compares it: NFC, every space and tab removed. */
export function compactComplex(name: string): string {
  return name.normalize('NFC').replace(/[ \t]/g, '');
}

function balancedParens(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

const utf8Length = (s: string) => new TextEncoder().encode(s).length;
// A word may not hold what the circuit reads as structure: spaces separate
// words, and the reference is parenthesised and comma-separated.
const BAD_WORD = /[\s(),]/;

function regionWords(raw: unknown, at: string): string[] {
  const text = checkText('regions', raw);
  const words = text.normalize('NFC').split(/[ \t]+/);
  if (words.length > MAX_REGION_WORDS) throw new InputError('regions', 'out_of_range', `${at}: an area has 1 to ${MAX_REGION_WORDS} words, got ${words.length}`);
  for (const w of words) {
    if (BAD_WORD.test(w)) throw new InputError('regions', 'malformed', `${at}: '${w}' holds a space, a parenthesis or a comma`);
  }
  const first = words[0] ?? '';
  if (!(SI_DO as readonly string[]).includes(first)) {
    throw new InputError('regions', 'unknown_region', `${at}: the first word must be one of: ${SI_DO.join(', ')}`);
  }
  if (utf8Length(words.join(' ')) > MAX_REGION_BYTES) throw new InputError('regions', 'too_long', `${at}: the area is longer than ${MAX_REGION_BYTES} bytes`);
  return words;
}

/**
 * The areas a region request lists: 1 to 16, all with the same number of
 * words, all naming the same parts (dong, complex, building), no two the same. Names are NFC-normalised
 * and words joined by one space, the form the circuit compares.
 */
export function checkRegions(raw: unknown): RegionArea[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new InputError('regions', 'empty', 'regions must be a non-empty list');
  if (raw.length > MAX_REGIONS) throw new InputError('regions', 'out_of_range', `regions lists at most ${MAX_REGIONS} areas, got ${raw.length}`);
  const out: RegionArea[] = raw.map((item, i) => {
    const at = `regions[${i}]`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new InputError('regions', 'malformed', `${at} must be an object`);
    const keys = Object.keys(item);
    for (const k of keys) {
      if (k !== 'area' && k !== 'dong' && k !== 'complex' && k !== 'building') throw new InputError('regions', 'malformed', `${at} has an unknown key '${k}'`);
    }
    const rec = item as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(item, k);
    const words = regionWords(rec.area, at);
    const out: RegionArea = { area: words.join(' ') };
    if (has('dong')) {
      const dong = checkText('regions', rec.dong).normalize('NFC');
      if (BAD_WORD.test(dong)) throw new InputError('regions', 'malformed', `${at}: the dong holds a space, a parenthesis or a comma`);
      if (utf8Length(dong) > MAX_REGION_BYTES) throw new InputError('regions', 'too_long', `${at}: the dong is longer than ${MAX_REGION_BYTES} bytes`);
      if (words.length < 2) throw new InputError('regions', 'malformed', `${at}: a dong needs its si/gun/gu in the area`);
      out.dong = dong;
    }
    if (has('complex')) {
      const complex = checkText('regions', rec.complex).normalize('NFC').replace(/[ \t]+/g, ' ');
      // The circuit reads the complex as the reference's last comma-separated item.
      if (/,/.test(complex) || !balancedParens(complex)) throw new InputError('regions', 'malformed', `${at}: the complex holds a comma or unbalanced parentheses`);
      if (utf8Length(compactComplex(complex)) > MAX_REGION_BYTES) throw new InputError('regions', 'too_long', `${at}: the complex is longer than ${MAX_REGION_BYTES} bytes without spaces`);
      if (words.length < 2) throw new InputError('regions', 'malformed', `${at}: a complex needs its si/gun/gu in the area`);
      // In a dong area a building outside any complex has "(dong)" alone; without
      // the dong, that dong could stand in for a complex of the same name.
      if (out.dong === undefined && !/[읍면]$/.test(words[words.length - 1]!)) {
        throw new InputError('regions', 'malformed', `${at}: a complex needs its dong, unless the area ends with an eup or myeon`);
      }
      out.complex = complex;
    }
    if (has('building')) {
      const building = checkText('regions', rec.building).normalize('NFC');
      if (BAD_WORD.test(building)) throw new InputError('regions', 'malformed', `${at}: the building holds a space, a parenthesis or a comma`);
      if (utf8Length(building) > MAX_BUILDING_BYTES) throw new InputError('regions', 'too_long', `${at}: the building is longer than ${MAX_BUILDING_BYTES} bytes`);
      if (out.complex === undefined) throw new InputError('regions', 'malformed', `${at}: a building needs its complex`);
      out.building = building;
    }
    return out;
  });
  const head = out[0]!;
  const level = head.area.split(' ').length;
  const withDong = head.dong !== undefined;
  const withComplex = head.complex !== undefined;
  const withBuilding = head.building !== undefined;
  const seen = new Set<string>();
  out.forEach((r, i) => {
    if (r.area.split(' ').length !== level) throw new InputError('regions', 'mixed', `regions[${i}] has a different number of words than regions[0]`);
    if ((r.dong !== undefined) !== withDong) throw new InputError('regions', 'mixed', `regions[${i}]: every area names a dong, or none does`);
    if ((r.complex !== undefined) !== withComplex) throw new InputError('regions', 'mixed', `regions[${i}]: every area names a complex, or none does`);
    if ((r.building !== undefined) !== withBuilding) throw new InputError('regions', 'mixed', `regions[${i}]: every area names a building, or none does`);
    const key = [r.area, r.dong ?? '', r.complex === undefined ? '' : compactComplex(r.complex), r.building ?? ''].join('\u0000');
    if (seen.has(key)) throw new InputError('regions', 'duplicate', `regions[${i}] repeats an earlier area`);
    seen.add(key);
  });
  return out;
}

/** One area as a person reads it: its parts in address order, "경기도 가상시 가상동 가상마을아파트 101동". */
export function regionLabel(r: RegionArea): string {
  return [r.area, r.dong, r.complex, r.building].filter((x): x is string => x !== undefined).join(' ');
}

export interface RequestValues {
  scope: unknown;
  /** mdl_kr_age: the service's sentence for the request, shown to the person with every condition. */
  label?: unknown;
  /** mdl_kr_age: the birth-date conditions (conditions.ts). */
  conditions?: unknown;
  regions?: unknown;
}

/** The `inputs` object for a circuit, with exactly that circuit's fields. */
export function buildInputs(circuitId: CircuitId, values: RequestValues): Record<string, unknown> {
  const { id } = lookupCircuit(circuitId);
  const scope = checkText('scope', values.scope);
  if (id === 'mdl_kr_ownership') return { scope };
  if (id === 'mdl_kr_age') return { scope, label: checkLabel(values.label), conditions: checkConditions(values.conditions) };
  if (id === 'mdl_kr_region') return { scope, regions: checkRegions(values.regions) };
  throw new Error(`No input builder for circuit '${id}'`);
}
