/**
 * The age question's form: blocks of rows, each row one birth-date condition.
 * Rows in a block must all hold ("그리고"); any block may ("또는"). The page
 * keeps rows as typed and turns them into the SDK's conditions when it shows
 * the breakdown or makes the request; the rules themselves are the SDK's.
 */
import {
  MAX_CONDITIONS,
  ageAtLeast, ageAtMost, ageBetween, allOf, birthdayOn, bornInMonth, bornInYear, monthDayBetween, yearLastDigitIn,
  type BirthCondition,
} from '@kproof/sdk';

/** What a row compares: its name on the page and the SDK digits pattern. */
export const WHAT = {
  date: { label: '생년월일 전체', digits: 'YYYYMMDD', width: 8, from: '1990-01-01', to: '1999-12-31' },
  year: { label: '출생 연도', digits: 'YYYY', width: 4, from: '1990', to: '1999' },
  month: { label: '월', digits: 'MM', width: 2, from: '01', to: '03' },
  day: { label: '일', digits: 'DD', width: 2, from: '01', to: '10' },
  monthDay: { label: '월·일', digits: 'MMDD', width: 4, from: '0101', to: '0131' },
  yearLast: { label: '연도 끝자리', digits: '___Y', width: 1, from: '0', to: '4' },
} as const;
export type What = keyof typeof WHAT;

export function lookupWhat(key: string): What {
  if (!Object.prototype.hasOwnProperty.call(WHAT, key)) throw new Error(`Unknown comparison '${key}'. Known: ${Object.keys(WHAT).join(', ')}.`);
  return key as What;
}

export interface Row {
  what: What;
  /** A digit set is offered only for one digit (the year's last digit). */
  mode: 'range' | 'set';
  /** As typed: "1990-01-01" for a whole date, digits otherwise; empty is an open end. */
  from: string;
  to: string;
  allowed: number[];
}

export type Blocks = Row[][];

export class FormError extends Error {}

export function newRow(what: What = 'monthDay'): Row {
  return { what, mode: 'range', from: '', to: '', allowed: [] };
}

/** A typed end as the SDK's digits: a date picker's "1990-01-01" becomes "19900101". */
function endDigits(row: Row, value: string): string {
  const v = value.trim();
  return row.what === 'date' ? v.replace(/-/g, '') : v;
}

/** The rows as SDK conditions, block i as group i. An empty end is an open end. */
export function toConditions(blocks: Blocks): BirthCondition[] {
  const out: BirthCondition[] = [];
  blocks.forEach((rows, group) => {
    for (const row of rows) {
      const { digits, width } = WHAT[row.what];
      if (row.mode === 'set') {
        if (row.allowed.length === 0) throw new FormError(`${WHAT[row.what].label}: 허용할 숫자를 하나 이상 고르세요.`);
        out.push({ kind: 'set', digits, allowed: [...row.allowed].sort((a, b) => a - b), group });
        continue;
      }
      const from = endDigits(row, row.from);
      const to = endDigits(row, row.to);
      if (from === '' && to === '') throw new FormError(`${WHAT[row.what].label}: 범위의 시작이나 끝을 적으세요.`);
      out.push({ kind: 'range', digits, from: from === '' ? '0'.repeat(width) : from, to: to === '' ? '9'.repeat(width) : to, group });
    }
  });
  if (out.length === 0) throw new FormError('조건을 하나 이상 추가하세요.');
  if (out.length > MAX_CONDITIONS) throw new FormError(`조건은 모두 ${MAX_CONDITIONS}개까지입니다.`);
  return out;
}

const BY_DIGITS: Readonly<Record<string, What>> = Object.fromEntries(Object.entries(WHAT).map(([k, v]) => [v.digits, k as What]));

/** SDK conditions (a preset's) as rows, group by group; an open end shows empty. */
export function fromConditions(conditions: readonly BirthCondition[]): Blocks {
  const blocks = new Map<number, Row[]>();
  for (const c of conditions) {
    const what = BY_DIGITS[c.digits];
    if (what === undefined) throw new Error(`No row for digits '${c.digits}'. Known: ${Object.keys(BY_DIGITS).join(', ')}.`);
    const width = WHAT[what].width;
    const shown = (v: string) => (what === 'date' ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : v);
    const row: Row =
      c.kind === 'set'
        ? { what, mode: 'set', from: '', to: '', allowed: [...c.allowed] }
        : { what, mode: 'range', from: c.from === '0'.repeat(width) ? '' : shown(c.from), to: c.to === '9'.repeat(width) ? '' : shown(c.to), allowed: [] };
    const rows = blocks.get(c.group) ?? [];
    rows.push(row);
    blocks.set(c.group, rows);
  }
  return [...blocks.values()];
}

export function rowCount(blocks: Blocks): number {
  return blocks.reduce((n, rows) => n + rows.length, 0);
}

/** The buttons: each a label the service would show and the conditions it asks, by today's date in Korea. */
export const PRESETS: ReadonlyArray<readonly [string, () => BirthCondition[]]> = [
  ['만 19세 이상', () => ageAtLeast(19, new Date())],
  ['만 19세 미만', () => ageAtMost(18, new Date())],
  ['20대', () => ageBetween(20, 29, new Date())],
  ['30대', () => ageBetween(30, 39, new Date())],
  ['40대', () => ageBetween(40, 49, new Date())],
  ['20대 이하', () => ageAtMost(29, new Date())],
  ['30대 이하', () => ageAtMost(39, new Date())],
  ['만 65세 이상', () => ageAtLeast(65, new Date())],
  ['1985년생', () => bornInYear(1985)],
  ['1월생', () => bornInMonth(1)],
  ['생일이 1월 30일', () => birthdayOn('0130')],
  ['연말연시생 (12월 25일~1월 5일)', () => monthDayBetween('1225', '0105')],
  ['짝수 해 출생', () => yearLastDigitIn([0, 2, 4, 6, 8])],
  ['20대이면서 1월생', () => allOf(ageBetween(20, 29, new Date()), bornInMonth(1))],
];
