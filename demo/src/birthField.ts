import type { BirthRange } from '@kproof/sdk';

/**
 * The birth-range field: two date pickers (values "YYYY-MM-DD", empty for an
 * open end) and the request's YYYYMMDD; and the range said as a sentence, so
 * "만 19세 이상" reads as "born on or before 9 Dec 2007" rather than an empty
 * start and a filled end.
 */

/** A date picker's value as a request value; empty stays empty (an open end). */
export function pickerToYmd(value: string): string | undefined {
  const v = value.trim();
  if (v === '') return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  // Anything else is handed on as typed, and the SDK refuses it by name.
  return m ? `${m[1]}${m[2]}${m[3]}` : v;
}

/** A request value as a date picker's value. */
export function ymdToPicker(ymd: string | undefined): string {
  if (ymd === undefined) return '';
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(ymd);
  if (!m) throw new Error(`'${ymd}' is not YYYYMMDD`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const korean = (ymd: string) => `${Number(ymd.slice(0, 4))}년 ${Number(ymd.slice(4, 6))}월 ${Number(ymd.slice(6, 8))}일`;

/** Who the range admits, as one sentence. */
export function describeBirthRange(range: BirthRange): string {
  const { birthFrom: from, birthTo: to } = range;
  if (from !== undefined && to !== undefined) {
    return from === to ? `${korean(from)}에 태어난 사람` : `${korean(from)}부터 ${korean(to)} 사이에 태어난 사람`;
  }
  if (to !== undefined) return `${korean(to)} 또는 그 전에 태어난 사람`;
  if (from !== undefined) return `${korean(from)} 또는 그 후에 태어난 사람`;
  return '출생일을 하나 이상 고르세요';
}

