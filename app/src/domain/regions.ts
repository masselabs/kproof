/**
 * The 17 current si/do (시·도) names, in their official forms. 전라북도 became
 * 전북특별자치도 on 2024-01-18 and 강원도 became 강원특별자치도 on 2023-06-11;
 * the old names are not in the list and a request for one is refused.
 *
 * Same list as the SDK (sdk/src/requests.ts SI_DO), which every region
 * request's areas must start with. The circuit compares bytes, so the
 * spelling must be exact.
 */
export const SI_DO = [
  '서울특별시',
  '부산광역시',
  '대구광역시',
  '인천광역시',
  '광주광역시',
  '대전광역시',
  '울산광역시',
  '세종특별자치시',
  '경기도',
  '강원특별자치도',
  '충청북도',
  '충청남도',
  '전북특별자치도',
  '전라남도',
  '경상북도',
  '경상남도',
  '제주특별자치도',
] as const;

export type SiDo = (typeof SI_DO)[number];

export function isSiDo(value: unknown): value is SiDo {
  return typeof value === 'string' && (SI_DO as readonly string[]).includes(value);
}

const MAX_BYTES = 64;
const utf8Length = (s: string) => new TextEncoder().encode(s).length;
const isSpace = (ch: string) => ch === ' ' || ch === '\t';

/** The address up to its first NUL, as the circuit reads it (it stops at the first zero byte). */
function readable(address: string): string {
  const nul = address.indexOf('\u0000');
  return nul === -1 ? address : address.slice(0, nul);
}

/**
 * The address's first `level` words joined by one space -- what the region
 * circuit's `address_prefix` (mdl/kr-common) extracts. Null when the address
 * has fewer words or the joined words exceed 64 bytes (the circuit fails on
 * both). Mirrored so the app can tell the person before proving.
 */
export function addressPrefix(address: string, level: number): string | null {
  if (!Number.isInteger(level) || level < 1 || level > 4) throw new Error(`region level must be 1 to 4, got ${level}`);
  const words = readable(address).split(/[ \t]+/).filter((w) => w.length > 0);
  if (words.length < level) return null;
  const prefix = words.slice(0, level).join(' ');
  return utf8Length(prefix) > MAX_BYTES ? null : prefix;
}

/**
 * The first item of the parenthesised group that ends the address -- the
 * legal dong in "(dong)" or "(dong, complex)" -- as the circuit's
 * `reference_first_item` reads it: the group whose ")" is the last character
 * that is not a space or tab, its "(" found by matching depth, the item ending
 * at the first "," at the group's own depth, spaces and tabs trimmed. Null
 * when there is no such group, the item is empty, or it exceeds 64 bytes.
 */
export function referenceFirstItem(address: string): string | null {
  const chars = Array.from(readable(address));
  let last = chars.length - 1;
  while (last >= 0 && isSpace(chars[last])) last--;
  if (last < 0 || chars[last] !== ')') return null;
  let depth = 0;
  let open = -1;
  for (let i = last; i >= 0; i--) {
    if (chars[i] === ')') depth++;
    else if (chars[i] === '(' && depth > 0) {
      depth--;
      if (depth === 0) {
        open = i;
        break;
      }
    }
  }
  if (open < 0) return null;
  let inner = 0;
  let item = '';
  for (let i = open + 1; i < last; i++) {
    const ch = chars[i];
    if (ch === ',' && inner === 0) break;
    if (ch === '(') inner++;
    else if (ch === ')' && inner > 0) inner--;
    item += ch;
  }
  const trimmed = item.replace(/^[ \t]+|[ \t]+$/g, '');
  if (trimmed.length === 0 || utf8Length(trimmed) > MAX_BYTES) return null;
  return trimmed;
}
