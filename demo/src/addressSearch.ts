import { InputError, complexFromAddress, type FoundAddress, type RegionArea } from '@kproof/sdk';

/** How far a picked address is checked: si/do, si/gun/gu, eup/myeon/dong, the complex, or a building in it. */
export const DEPTHS = ['sido', 'sigungu', 'eupmyeondong', 'complex', 'building'] as const;
export type Depth = (typeof DEPTHS)[number];

export const DEPTH_LABELS: Record<Depth, string> = {
  sido: '시·도',
  sigungu: '시·군·구',
  eupmyeondong: '읍·면·동',
  complex: '아파트 단지',
  building: '아파트 동',
};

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

/** Whether this page's server offers address search (its /health lists the module). */
export async function searchAvailable(apiUrl: string, fetchFn: FetchLike): Promise<boolean> {
  try {
    const res = await fetchFn(`${apiUrl}/health`);
    if (!res.ok) return false;
    const body = (await res.json()) as { modules?: { address?: unknown } };
    return body.modules?.address === 'enabled';
  } catch {
    return false;
  }
}

/** Searches the server; throws with the HTTP status on any refusal. */
export async function searchAddresses(apiUrl: string, q: string, fetchFn: FetchLike): Promise<SearchItem[]> {
  const res = await fetchFn(`${apiUrl}/api/address/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error(`address search answered HTTP ${res.status}`);
  const body = (await res.json()) as { items?: unknown };
  if (!Array.isArray(body.items)) throw new Error('address search answered without items');
  return body.items as SearchItem[];
}
