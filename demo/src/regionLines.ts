import type { RegionArea } from '@kproof/sdk';

/**
 * The region field: one area per line, "area / dong / complex / building",
 * later parts optional. An empty part is a part the line does not name
 * ("경기도 가상군 가상읍 / / 가상아파트" names no dong: an eup/myeon address has
 * none). Lines are kept as typed (blank ones dropped); the SDK's checkRegions
 * decides what is allowed and the page shows its error.
 */
const PARTS = ['area', 'dong', 'complex', 'building'] as const;

export function parseRegionLines(text: string): RegionArea[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const parts = line.split('/');
      // More parts than four is handed on as an unknown key, so the SDK refuses it by name.
      const out: Record<string, string> = {};
      parts.forEach((p, i) => {
        const key = PARTS[i] ?? `part${i + 1}`;
        if (i === 0 || p.trim().length > 0) out[key] = p;
      });
      return out as unknown as RegionArea;
    });
}

/** One area as a line of the field, the inverse of parseRegionLines. */
export function regionLine(r: RegionArea): string {
  const parts = [r.area, r.dong ?? '', r.complex ?? '', r.building ?? ''];
  while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return parts.join(' / ');
}
