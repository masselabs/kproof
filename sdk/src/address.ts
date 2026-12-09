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
import { InputError, MAX_BUILDING_BYTES, checkRegions, regionLabel, type RegionArea } from './requests.js';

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
  // Only names an ID address can carry as the first word of its detail
  // ("101동 1001호"): one word ending in 동, at most MAX_BUILDING_BYTES. The
  // search also lists a lone building by its own name ("휴먼빌") and facilities
  // ("판매시설"); an ID address never starts with those, so they are not offered.
  const buildings = found.buildingList
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[^\s(),/]+동$/.test(s) && new TextEncoder().encode(s).length <= MAX_BUILDING_BYTES);
  return { region: region!, buildings: [...new Set(buildings)] };
}

// ---------------------------------------------------------------------------
// Picking places from an address search: depths, grouping, paging, and the
// search call itself (fetch injected). Shared by the demo and the app.
// ---------------------------------------------------------------------------

/** How far a picked address is checked: si/do, si/gun/gu, eup/myeon/dong, the complex, or a building in it. */
export const DEPTHS = ['sido', 'sigungu', 'eupmyeondong', 'complex', 'building'] as const;
export type Depth = (typeof DEPTHS)[number];

export function lookupDepth(raw: string): Depth {
  if (!(DEPTHS as readonly string[]).includes(raw)) throw new Error(`Unknown depth '${raw}'. Known: ${DEPTHS.join(', ')}.`);
  return raw as Depth;
}

/** One search result as the server returns it. */
export interface SearchItem extends FoundAddress {
  roadAddress: string;
  isApartment: boolean;
}

/**
 * The region-request area a picked address makes at a depth. An eup/myeon is
 * one of the area's words; a dong is the legal dong beside it. A building
 * must be one the search listed for that complex.
 */
export function regionAtDepth(item: FoundAddress, depth: Depth, building?: string): RegionArea {
  const sido = item.sido.trim();
  const sigungu = item.sigungu.trim().split(/\s+/).join(' ');
  const emd = item.eupmyeondong.trim();
  switch (depth) {
    case 'sido':
      return { area: sido };
    case 'sigungu':
      return { area: `${sido} ${sigungu}` };
    case 'eupmyeondong':
      return /[읍면]$/.test(emd) ? { area: `${sido} ${sigungu} ${emd}` } : { area: `${sido} ${sigungu}`, dong: emd };
    case 'complex':
      return complexFromAddress(item).region;
    case 'building': {
      const found = complexFromAddress(item);
      if (building === undefined || !found.buildings.includes(building)) {
        throw new InputError('regions', 'malformed', `'${building ?? ''}' is not a building of this complex`);
      }
      return { ...found.region, building };
    }
  }
}

export type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Why the server would not search: the word itself (the person can change it), or anything else. */
export type SearchRefusal = 'too_broad' | 'too_many' | 'keyword' | 'rate_limited' | 'failed';

export class SearchError extends Error {
  constructor(readonly refusal: SearchRefusal, status: number) {
    super(`address search answered HTTP ${status} (${refusal})`);
    this.name = 'SearchError';
  }
}

const WORD_REFUSALS = ['too_broad', 'too_many', 'keyword'] as const;

/** Searches the server; a refusal is a SearchError naming why. */
export async function searchAddresses(apiUrl: string, q: string, fetchFn: FetchLike, page = 1): Promise<{ total: number; items: SearchItem[] }> {
  const res = await fetchFn(`${apiUrl}/api/address/search?q=${encodeURIComponent(q)}&page=${page}`);
  if (!res.ok) {
    if (res.status === 429) throw new SearchError('rate_limited', 429);
    if (res.status === 400) {
      const body = (await res.json().catch(() => ({}))) as { reason?: unknown };
      const reason = (WORD_REFUSALS as readonly unknown[]).includes(body.reason) ? (body.reason as SearchRefusal) : 'keyword';
      throw new SearchError(reason, 400);
    }
    throw new SearchError('failed', res.status);
  }
  const body = (await res.json()) as { items?: unknown; total?: unknown };
  if (!Array.isArray(body.items) || typeof body.total !== 'number') throw new Error('address search answered without items');
  return { total: body.total, items: body.items as SearchItem[] };
}

/**
 * One page of results for a word at a depth. At the si/gun/gu depth a name
 * the search will not take alone ("성남시") is retried as its office
 * ("성남시청"), which always lies inside it. `word` is the word the server
 * answered for, for the pages after this one.
 */
export async function searchAtDepth(
  apiUrl: string,
  q: string,
  depth: Depth,
  fetchFn: FetchLike,
  page = 1,
): Promise<{ word: string; total: number; items: SearchItem[] }> {
  const word = q.trim();
  try {
    return { word, ...(await searchAddresses(apiUrl, word, fetchFn, page)) };
  } catch (err) {
    if (depth === 'sigungu' && err instanceof SearchError && err.refusal === 'too_broad' && /[시군구]$/.test(word)) {
      const office = `${word}청`;
      return { word: office, ...(await searchAddresses(apiUrl, office, fetchFn, page)) };
    }
    throw err;
  }
}

/** What each refusal says to the person, in both languages. */
export const SEARCH_REFUSAL_TEXT: Readonly<Record<'ko' | 'en', Readonly<Record<SearchRefusal, { title: string; body: string }>>>> = {
  ko: {
    too_broad: {
      title: '주소 검색어가 너무 넓습니다',
      body: '시·도나 시·군·구 이름만으로는 검색되지 않습니다. 그 안의 동 이름이나 도로명을 함께 넣으세요(예: 성남시 정자동).',
    },
    too_many: { title: '검색 결과가 너무 많습니다', body: '동 이름이나 도로명을 더해 좁혀 주세요.' },
    keyword: { title: '이 검색어로는 찾을 수 없습니다', body: '동 이름, 도로명이나 아파트 이름으로 다시 검색하세요.' },
    rate_limited: { title: '검색이 잠시 많았습니다', body: '1분 뒤 다시 시도하세요.' },
    failed: { title: '주소를 검색하지 못했습니다', body: '잠시 뒤 다시 시도하세요.' },
  },
  en: {
    too_broad: { title: 'The search is too broad', body: 'A province or city name alone cannot be searched. Add a neighbourhood or road name in it.' },
    too_many: { title: 'Too many results', body: 'Add a neighbourhood or road name to narrow the search.' },
    keyword: { title: 'Nothing can be found with this search', body: 'Search again with a neighbourhood, road or apartment complex name.' },
    rate_limited: { title: 'Too many searches for now', body: 'Try again in a minute.' },
    failed: { title: 'The address search did not work', body: 'Try again in a moment.' },
  },
};

/** One piece of a sentence, bold or not (the help line keeps its emphasis on every surface). */
export interface TextPart {
  text: string;
  bold?: boolean;
}

const placeTextKo = {
  depths: { sido: '시·도', sigungu: '시·군·구', eupmyeondong: '읍·면·동', complex: '아파트 단지', building: '아파트 동' } as Record<Depth, string>,
  depthsLabel: '확인 범위',
  help: [
    { text: '어디까지 확인할지 고르고, 주소나 아파트 이름을 검색해 ' },
    { text: '확인할 곳', bold: true },
    { text: '에 추가하세요. 한 곳만 추가하면 그곳에 사는지 확인합니다. ' },
    { text: '여러 곳을 추가하면 그중 한 곳에 사는지만', bold: true },
    { text: ' 확인하고, 어느 곳인지는 서비스가 알 수 없습니다. 예: 분당구와 수정구를 추가하면 "둘 중 한 곳에 산다"만 증명됩니다.' },
  ] as TextPart[],
  sidoLabel: '시·도',
  searchPlaceholder: '예: 정자동, 판교역로 235, 래미안',
  search: '검색',
  add: '추가',
  remove: '빼기',
  twoChars: '두 글자 이상 입력하세요.',
  alreadyAdded: '이미 추가한 곳입니다.',
  pickSido: '시·도를 고르세요.',
  pickBuilding: '동을 고르세요.',
  buildingPlaceholder: '동 선택',
  buildingLabel: (place: string) => `${place}의 동`,
  limit: (max: number) => `최대 ${max}곳까지 추가할 수 있습니다.`,
  searchEmpty: '검색 결과가 없습니다.',
  searchNone: (depth: string) => `이 검색 결과에는 ${depth} 단위로 고를 곳이 없습니다.`,
  places: '확인할 곳',
  placesEmpty: '아직 없습니다. 검색 결과에서 추가하세요.',
  placesNote: (max: number) => `최대 ${max}곳까지 추가할 수 있습니다. 호수는 확인하지 않습니다. 확인 범위를 바꾸면 추가한 곳이 비워집니다.`,
  resultsCount: (total: number, places: number) => `주소 ${total.toLocaleString('ko-KR')}건에서 고를 곳 ${places}곳`,
  range: (from: number, to: number) => `${from}–${to}번째`,
  moreNone: '다음 주소에서 새로 나온 곳이 없습니다',
  noMorePlaces: '더 나올 곳이 없습니다',
  prevPlaces: '이전 곳',
  nextPlaces: '다음 곳',
  roadHint: '다른 동이 안 보이면 같은 도로로 찾아보세요:',
  noBuildings: (names: readonly string[]) =>
    `동 목록이 없는 단지 ${names.length}곳은 뺐습니다(${names.slice(0, 3).join(', ')}${names.length > 3 ? ` 외 ${names.length - 3}곳` : ''}). 이런 단지는 '아파트 단지' 범위로 고르세요.`,
};

/** Every word the place picker shows (the demo page and the app's 증명 tab), in both languages. */
export const PLACE_TEXT: Readonly<Record<'ko' | 'en', typeof placeTextKo>> = {
  ko: placeTextKo,
  en: {
    depths: { sido: 'Province', sigungu: 'City or district', eupmyeondong: 'Town or neighbourhood', complex: 'Apartment complex', building: 'Apartment building' },
    depthsLabel: 'How far to check',
    help: [
      { text: 'Choose how far to check, then search an address or apartment name and add it to ' },
      { text: 'places to check', bold: true },
      { text: '. With one place the proof says the person lives there. ' },
      { text: 'With several, it says only that they live in one of them', bold: true },
      { text: ', never which. For example, adding two districts proves "lives in one of the two".' },
    ],
    sidoLabel: 'Province',
    searchPlaceholder: 'e.g. Jeongja-dong, 235 Pangyoyeok-ro, Raemian',
    search: 'Search',
    add: 'Add',
    remove: 'Remove',
    twoChars: 'Enter at least two characters.',
    alreadyAdded: 'This place is already added.',
    pickSido: 'Choose a province.',
    pickBuilding: 'Choose a building.',
    buildingPlaceholder: 'Choose a building',
    buildingLabel: (place: string) => `Building in ${place}`,
    limit: (max: number) => `Up to ${max} places.`,
    searchEmpty: 'No results.',
    searchNone: (depth: string) => `Nothing in these results can be picked at the ${depth.toLowerCase()} level.`,
    places: 'Places to check',
    placesEmpty: 'None yet. Add one from the search results.',
    placesNote: (max: number) => `Up to ${max} places. The unit number is never checked. Changing how far to check empties the list.`,
    resultsCount: (total: number, places: number) => `${places} to pick from ${total.toLocaleString('en-US')} addresses`,
    range: (from: number, to: number) => `${from}–${to}`,
    moreNone: 'The next addresses brought no new place',
    noMorePlaces: 'No more places',
    prevPlaces: 'Previous places',
    nextPlaces: 'Next places',
    roadHint: 'Another building missing? Search its road:',
    noBuildings: (names: readonly string[]) =>
      `${names.length} complexes with no building list were left out (${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}). Pick them at the complex level.`,
  },
};

/** How far a sideways swipe on the results must travel to turn them (px / pt). */
export const SWIPE_DISTANCE = 50;

/** Search results grouped by what they become at a depth: one row per distinct place. */
export interface PlaceOption {
  /** The place as a person reads it at this depth, "경기도 성남시 정자동". */
  label: string;
  /** A search result that makes it (any one: they all make the same area). */
  item: SearchItem;
  /** The request area it makes at this depth (at the building depth, without the building yet). */
  region: RegionArea;
  /** At the building depth, the buildings of that complex; otherwise empty. */
  buildings: string[];
}

/**
 * Collapses search results to the places they name at a depth: every
 * building in one legal dong is the same "경기도 성남시 정자동", and only
 * distinct places are offered (a same-named dong in another si/gun/gu stays
 * apart, its label says where). Results that cannot be a place at this depth,
 * such as a non-apartment at the complex depth, are left out.
 */
export function placeOptions(items: readonly SearchItem[], depth: Depth): PlaceOption[] {
  const out = new Map<string, PlaceOption>();
  const add = (region: RegionArea, item: SearchItem, buildings: string[]) => {
    const label = regionLabel(region);
    const seen = out.get(label);
    if (seen) {
      for (const b of buildings) if (!seen.buildings.includes(b)) seen.buildings.push(b);
    } else {
      out.set(label, { label, item, region, buildings: [...buildings] });
    }
  };
  for (const item of items) {
    try {
      if (depth === 'building') {
        const found = complexFromAddress(item);
        add(found.region, item, found.buildings);
      } else {
        const region = regionAtDepth(item, depth);
        // A city with administrative gu ("성남시 분당구") is also offered whole ("성남시").
        const words = region.area.split(' ');
        if (depth === 'sigungu' && words.length === 3) add({ area: words.slice(0, 2).join(' ') }, item, []);
        add(region, item, []);
      }
    } catch {
      continue;
    }
  }
  const options = [...out.values()];
  // At the building depth a complex the search names no building for has
  // nothing to pick; complexesWithoutBuildings names those for the person.
  return depth === 'building' ? options.filter((o) => o.buildings.length > 0) : options;
}

/**
 * The complexes in these results the search names no building for, as labels:
 * at the building depth they are left out, and checked at the complex depth.
 */
export function complexesWithoutBuildings(items: readonly SearchItem[]): string[] {
  const all = new Map<string, number>();
  for (const item of items) {
    try {
      const found = complexFromAddress(item);
      const label = regionLabel(found.region);
      all.set(label, (all.get(label) ?? 0) + found.buildings.length);
    } catch {
      continue;
    }
  }
  return [...all].filter(([, n]) => n === 0).map(([label]) => label);
}

/**
 * The road of each complex in these results, as a search word ("상록구
 * 본오로2길"), at most `max` of them in order of appearance. The search finds an
 * address only by the words it carries, and one complex can be registered
 * under two spellings at two entrances (본오로2길 10 "휴먼빌2차" A동, 본오로2길 12
 * "휴번빌2차" B동, seen 2026-12-09); searching its road shows both, each as its
 * own place.
 */
export function roadSearches(items: readonly SearchItem[], max = 3): { road: string; query: string }[] {
  const out = new Map<string, string>();
  for (const item of items) {
    if (out.size >= max) break;
    try {
      complexFromAddress(item);
    } catch {
      continue;
    }
    const words = item.roadAddress.replace(/\s*\(.*$/, '').trim().split(/\s+/);
    const road = words[words.length - 2];
    const sigungu = item.sigungu.trim().split(/\s+/);
    if (road === undefined || !/(로|길)$/.test(road) || !/^\d+(-\d+)?$/.test(words[words.length - 1] ?? '')) continue;
    const query = `${sigungu[sigungu.length - 1]} ${road}`;
    if (!out.has(query)) out.set(query, road);
  }
  return [...out].map(([query, road]) => ({ road, query }));
}

/** Results per page and the last page the server serves (kproof-server address COUNT_PER_PAGE, PAGE_MAX). */
export const PER_PAGE = 100;
export const MAX_PAGE = 50;

/** How many pages a search has, as far as the server will page. */
export function pageCount(total: number): number {
  return Math.min(MAX_PAGE, Math.max(1, Math.ceil(total / PER_PAGE)));
}

/** Places shown at a time on a results page; only the last page may hold fewer. */
export const PLACES_PER_VIEW = 10;
/** Address pages one turn may read to fill a page of places (kept under the server's 30 searches a minute). */
export const PAGES_PER_TURN = 5;

/** Addresses read so far for one search word. */
export interface ReadAddresses {
  items: SearchItem[];
  total: number;
  /** Address pages read, from 1. */
  loaded: number;
}

/**
 * Reads further address pages until the results hold more than `want` places
 * at `depth`, the addresses run out, or `PAGES_PER_TURN` pages were read.
 * Many addresses fold into one place at a depth (every address in a city is
 * that city), so a page of addresses is not a page of places.
 */
export async function readPlacesUntil(
  read: ReadAddresses,
  depth: Depth,
  want: number,
  fetchPage: (page: number) => Promise<{ total: number; items: SearchItem[] }>,
): Promise<ReadAddresses> {
  let { items, total, loaded } = read;
  for (let i = 0; i < PAGES_PER_TURN && loaded < pageCount(total) && placeOptions(items, depth).length <= want; i++) {
    const found = await fetchPage(loaded + 1);
    loaded += 1;
    total = found.total;
    items = [...items, ...found.items];
  }
  return { items, total, loaded };
}

/** The page numbers to show: at most `width` of them, the current one inside the run. */
export function pageNumbers(current: number, pages: number, width = 10): number[] {
  const start = Math.max(1, Math.min(current - Math.floor(width / 2), pages - width + 1));
  const end = Math.min(pages, start + width - 1);
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
