/**
 * The 증명 tab's age form: blocks of rows, each row one birth-date condition.
 * Rows in a block must all hold ("그리고"); any block may ("또는"). Mirrors the
 * demo page's form (demo/src/conditionForm.ts): rows keep what was entered and
 * turn into the SDK's conditions for the breakdown and the request; the rules
 * themselves are the SDK's. A whole-date row keeps its ends as YYYYMMDD, the
 * value the date picker gives.
 */
import {
  MAX_CONDITIONS,
  ageAtLeast, ageAtMost, ageBetween, allOf, birthdayOn, bornInMonth, bornInYear, monthDayBetween, yearLastDigitIn,
  type BirthCondition,
} from '@kproof/sdk';

/** What a row compares: the SDK digits pattern, the digit count and an example for an empty end. */
export const WHAT = {
  date: {digits: 'YYYYMMDD', width: 8, from: '19900101', to: '19991231'},
  year: {digits: 'YYYY', width: 4, from: '1990', to: '1999'},
  month: {digits: 'MM', width: 2, from: '01', to: '03'},
  day: {digits: 'DD', width: 2, from: '01', to: '10'},
  monthDay: {digits: 'MMDD', width: 4, from: '0101', to: '0131'},
  yearLast: {digits: '___Y', width: 1, from: '0', to: '4'},
} as const;
export type What = keyof typeof WHAT;
export const WHATS = Object.keys(WHAT) as What[];

export function lookupWhat(key: string): What {
  if (!Object.prototype.hasOwnProperty.call(WHAT, key)) throw new Error(`Unknown comparison '${key}'. Known: ${WHATS.join(', ')}.`);
  return key as What;
}

export interface Row {
  what: What;
  /** A digit set is offered only for one digit (the year's last digit). */
  mode: 'range' | 'set';
  /** Digits as entered; empty is an open end. */
  from: string;
  to: string;
  allowed: number[];
}

export type Blocks = Row[][];

/** Why the rows cannot be asked for; `what` names the row's comparison when it is about one row. */
export class FormError extends Error {
  constructor(
    readonly key: 'needDigits' | 'needEnd' | 'width' | 'none' | 'tooMany',
    readonly what?: What,
  ) {
    super(key);
  }
}

export function newRow(what: What = 'monthDay'): Row {
  // The year's last digit starts as a set of digits (even years); others are ranges.
  return {what, mode: what === 'yearLast' ? 'set' : 'range', from: '', to: '', allowed: []};
}

/** The rows as SDK conditions, block i as group i. An empty end is an open end. Throws FormError. */
export function toConditions(blocks: Blocks): BirthCondition[] {
  const out: BirthCondition[] = [];
  blocks.forEach((rows, group) => {
    for (const row of rows) {
      const {digits, width} = WHAT[row.what];
      if (row.mode === 'set') {
        if (row.allowed.length === 0) throw new FormError('needDigits', row.what);
        out.push({kind: 'set', digits, allowed: [...row.allowed].sort((a, b) => a - b), group});
        continue;
      }
      const from = row.from.trim();
      const to = row.to.trim();
      if (from === '' && to === '') throw new FormError('needEnd', row.what);
      // An end is exactly as many digits as the row compares ("01" for a month, not "1").
      for (const end of [from, to]) if (end !== '' && !new RegExp(`^[0-9]{${width}}$`).test(end)) throw new FormError('width', row.what);
      out.push({kind: 'range', digits, from: from === '' ? '0'.repeat(width) : from, to: to === '' ? '9'.repeat(width) : to, group});
    }
  });
  if (out.length === 0) throw new FormError('none');
  if (out.length > MAX_CONDITIONS) throw new FormError('tooMany');
  return out;
}

const BY_DIGITS: Readonly<Record<string, What>> = Object.fromEntries(WHATS.map((k) => [WHAT[k].digits, k]));

/** SDK conditions (a preset's) as rows, group by group; an open end shows empty. */
export function fromConditions(conditions: readonly BirthCondition[]): Blocks {
  const blocks = new Map<number, Row[]>();
  for (const c of conditions) {
    const what = BY_DIGITS[c.digits];
    if (what === undefined) throw new Error(`No row for digits '${c.digits}'. Known: ${Object.keys(BY_DIGITS).join(', ')}.`);
    const width = WHAT[what].width;
    const row: Row =
      c.kind === 'set'
        ? {what, mode: 'set', from: '', to: '', allowed: [...c.allowed]}
        : {what, mode: 'range', from: c.from === '0'.repeat(width) ? '' : c.from, to: c.to === '9'.repeat(width) ? '' : c.to, allowed: []};
    const rows = blocks.get(c.group) ?? [];
    rows.push(row);
    blocks.set(c.group, rows);
  }
  return [...blocks.values()];
}

export function rowCount(blocks: Blocks): number {
  return blocks.reduce((n, rows) => n + rows.length, 0);
}

/** The preset buttons (the demo's list): a key for the label and the conditions it asks, by today's date in Korea. */
export const PRESETS = [
  {key: 'adult', make: () => ageAtLeast(19, new Date())},
  {key: 'minor', make: () => ageAtMost(18, new Date())},
  {key: 'twenties', make: () => ageBetween(20, 29, new Date())},
  {key: 'thirties', make: () => ageBetween(30, 39, new Date())},
  {key: 'forties', make: () => ageBetween(40, 49, new Date())},
  {key: 'upTo20s', make: () => ageAtMost(29, new Date())},
  {key: 'upTo30s', make: () => ageAtMost(39, new Date())},
  {key: 'senior', make: () => ageAtLeast(65, new Date())},
  {key: 'born1985', make: () => bornInYear(1985)},
  {key: 'january', make: () => bornInMonth(1)},
  {key: 'birthday0130', make: () => birthdayOn('0130')},
  {key: 'yearEnd', make: () => monthDayBetween('1225', '0105')},
  {key: 'evenYear', make: () => yearLastDigitIn([0, 2, 4, 6, 8])},
  {key: 'twentiesJanuary', make: () => allOf(ageBetween(20, 29, new Date()), bornInMonth(1))},
] as const;
export type PresetKey = (typeof PRESETS)[number]['key'];
