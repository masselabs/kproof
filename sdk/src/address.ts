/**
 * Turning one road-name address search result into the parts of a region
 * request, so a service can pick an apartment complex (and a building in it)
 * from a search box instead of typing names the ID must match byte for byte.
 *
 * A road-name address is written
 *   <si/do> <si/gun/gu> [<gu>] [<eup/myeon>] <road> <number>, <detail> (<reference>)
 * and its reference is "(legal dong, complex)" in a dong area, "(complex)" in
 * an eup/myeon area. The search result gives each piece separately; this puts
 * them where the ID's address has them.
 */
import { InputError, checkRegions, type RegionArea } from './requests.js';

/** One search result, as the address search returns it (field names are the service's own). */
export interface FoundAddress {
  /** si/do: "경기도" */
  sido: string;
  /** si/gun/gu, with an administrative gu when the city has one: "가상시", "성남시 분당구" */
  sigungu: string;
  /** eup/myeon/dong: "가상동", "가상읍" */
  eupmyeondong: string;
  /** The reference with its parentheses: " (가상동, 가상마을 아파트)", " (가상아파트)" */
  reference: string;
  /** Building names in the complex, comma-separated: "101동, 102동, 상가동" */
  buildingList: string;
}

/** An apartment complex found by search: the area entry it makes, and the buildings a service may narrow to. */
export interface FoundComplex {
  region: RegionArea;
  buildings: string[];
}

/** Items of a parenthesised reference, split at commas outside inner parentheses. */
function referenceItems(reference: string): string[] {
  const trimmed = reference.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return [];
  const inner = trimmed.slice(1, -1);
  const items: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of inner) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  items.push(current.trim());
  return items.filter((s) => s.length > 0);
}

/**
 * The region entry for the complex a search result names. An eup/myeon goes
 * into the area's words and the entry names no dong (its reference holds only
 * the complex); a dong goes in as the legal dong. Fails, naming the result,
 * when the result is not an apartment complex (no complex in its reference).
 */
export function complexFromAddress(found: FoundAddress): FoundComplex {
  const emd = found.eupmyeondong.trim();
  const items = referenceItems(found.reference);
  const isEupMyeon = /[읍면]$/.test(emd);
  const expected = isEupMyeon ? 1 : 2;
  if (items.length !== expected) {
    throw new InputError('regions', 'malformed', `'${found.reference.trim()}' does not name an apartment complex`);
  }
  if (!isEupMyeon && items[0] !== emd) {
    throw new InputError('regions', 'malformed', `the reference '${found.reference.trim()}' does not start with its dong '${emd}'`);
  }
  const areaWords = [found.sido.trim(), ...found.sigungu.trim().split(/\s+/), ...(isEupMyeon ? [emd] : [])];
  const draft: RegionArea = { area: areaWords.join(' '), complex: items[items.length - 1]! };
  if (!isEupMyeon) draft.dong = emd;
  const [region] = checkRegions([draft]);
  const buildings = found.buildingList
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/[\s(),/]/.test(s));
  return { region: region!, buildings: [...new Set(buildings)] };
}
