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
/** The circuit reads a reference item within this many bytes, spaces included (mdl/kr-common ITEM_WINDOW). */
const ITEM_WINDOW = 96;

/** The address up to its first NUL, as the circuit reads it (it stops at the first zero byte). */
function readable(address: string): string {
  const nul = address.indexOf('\u0000');
  return nul === -1 ? address : address.slice(0, nul);
}

/**
 * The address's first `level` words joined by one space -- what the region
 * circuit's `address_prefix` (mdl/kr-common) extracts. Null when the address
 * has fewer words or the joined words exceed 64 bytes (the circuit fails on
 * both). Mirrored so the app can name the cause when a proof fails (E2002).
 */
export function addressPrefix(address: string, level: number): string | null {
  if (!Number.isInteger(level) || level < 1 || level > 4) throw new Error(`region level must be 1 to 4, got ${level}`);
  const words = readable(address).split(/[ \t]+/).filter((w) => w.length > 0);
  if (words.length < level) return null;
  const prefix = words.slice(0, level).join(' ');
  return utf8Length(prefix) > MAX_BYTES ? null : prefix;
}

/** Indexes of the trailing reference's "(" and ")", as the circuit's `reference_group` finds them; null when there is none. */
function referenceGroup(chars: string[]): {open: number; last: number} | null {
  let last = chars.length - 1;
  while (last >= 0 && isSpace(chars[last])) last--;
  if (last < 0 || chars[last] !== ')') return null;
  let depth = 0;
  for (let i = last; i >= 0; i--) {
    if (chars[i] === ')') depth++;
    else if (chars[i] === '(' && depth > 0) {
      depth--;
      if (depth === 0) return {open: i, last};
    }
  }
  return null;
}

/**
 * The first item of the parenthesised group that ends the address -- the
 * legal dong in "(dong)" or "(dong, complex)" -- as the circuit's
 * `reference_first_item` reads it: the group whose ")" is the last character
 * that is not a space or tab, its "(" found by matching depth, the item ending
 * at the first "," at the group's own depth, spaces and tabs trimmed. Null
 * when there is no such group, the item is empty or exceeds 64 bytes, or its
 * end lies 96 bytes or more into the group (the circuit's read window).
 */
export function referenceFirstItem(address: string): string | null {
  const chars = Array.from(readable(address));
  const group = referenceGroup(chars);
  if (group === null) return null;
  let inner = 0;
  let item = '';
  for (let i = group.open + 1; i < group.last; i++) {
    const ch = chars[i];
    if (ch === ',' && inner === 0) break;
    if (ch === '(') inner++;
    else if (ch === ')' && inner > 0) inner--;
    item += ch;
  }
  // The circuit must reach the item's end inside its window.
  if (utf8Length(item) >= ITEM_WINDOW) return null;
  const trimmed = item.replace(/^[ \t]+|[ \t]+$/g, '');
  if (trimmed.length === 0 || utf8Length(trimmed) > MAX_BYTES) return null;
  return trimmed;
}

/**
 * The apartment complex -- the trailing reference's last item, after its last
 * "," at the group's own depth (or the whole group) -- with every space and
 * tab removed, as the circuit's `reference_last_item_compact` reads it. With
 * `afterComma` (an entry that also names the dong) the reference must hold
 * more than one item. Null when there is no reference, the item is empty or
 * exceeds 64 bytes, or `afterComma` is set and there is no comma.
 */
export function referenceLastItemCompact(address: string, afterComma: boolean): string | null {
  const chars = Array.from(readable(address));
  const group = referenceGroup(chars);
  if (group === null) return null;
  let start = group.open + 1;
  let hasComma = false;
  let inner = 0;
  for (let i = group.open + 1; i < group.last; i++) {
    const ch = chars[i];
    if (ch === '(') inner++;
    else if (ch === ')' && inner > 0) inner--;
    else if (ch === ',' && inner === 0) {
      start = i + 1;
      hasComma = true;
    }
  }
  if (afterComma && !hasComma) return null;
  const raw = chars.slice(start, group.last);
  if (utf8Length(raw.join('')) > ITEM_WINDOW) return null;
  const item = raw.filter((ch) => !isSpace(ch)).join('');
  if (item.length === 0 || utf8Length(item) > MAX_BYTES) return null;
  return item;
}

/**
 * The building -- the first word of the detail address, after the first ","
 * before the trailing reference ("101동" in "..., 101동 1001호 (...)") -- as
 * the circuit's `detail_first_word` reads it. Null when there is no reference
 * or no detail, or the word exceeds 32 bytes.
 */
export function detailFirstWord(address: string): string | null {
  const chars = Array.from(readable(address));
  const group = referenceGroup(chars);
  if (group === null) return null;
  const comma = chars.slice(0, group.open).indexOf(',');
  if (comma < 0) return null;
  let word = '';
  for (let i = comma + 1; i < group.open; i++) {
    if (isSpace(chars[i])) {
      if (word.length > 0) break;
    } else {
      word += chars[i];
    }
  }
  if (word.length === 0 || utf8Length(word) > 32) return null;
  return word;
}
