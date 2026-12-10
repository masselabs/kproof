/**
 * Birth-date conditions (mdl_kr_age v7): what an age request asks, as the
 * circuit checks it. Design: kproof-dev docs/age-conditions-design.md.
 *
 * A condition compares chosen digits of the 8-digit birth date YYYYMMDD
 * (positions 0-3 year, 4-5 month, 6-7 day): either as a range, which wraps
 * when `from` is after `to` (month-day 1225..0105), or, for one digit, as a
 * set of allowed digits. Conditions sharing a group must all hold; the request
 * holds when any group does. Up to 16 conditions.
 *
 * In the circuit each condition is a 12-byte slot
 *   kind(1) mask(1) group(1) 0(1) from(u32 BE) to(u32 BE)
 * kind 1 range, 2 digit set (from = bitmap of allowed digits, to = 0), 0
 * unused (all zero); `condition_set` = keccak256 of the 16 slots, used first.
 */
import { keccak_256 } from '@noble/hashes/sha3.js';
import { InputError } from './requests.js';

export const MAX_CONDITIONS = 16;
export const MAX_GROUP = 15;
export const MAX_LABEL_LENGTH = 80;
export const SLOT_BYTES = 12;

/**
 * The digits a condition compares, by name. The full form is the 8-letter
 * template over YYYYMMDD with `_` for a digit not compared ("____MM__").
 */
const NAMED_DIGITS = {
  YYYYMMDD: 0b11111111,
  YYYY: 0b00001111,
  'YYY_': 0b00000111,
  '___Y': 0b00001000,
  MMDD: 0b11110000,
  MM: 0b00110000,
  DD: 0b11000000,
} as const satisfies Record<string, number>;

export type NamedDigits = keyof typeof NAMED_DIGITS;
const TEMPLATE = 'YYYYMMDD';

/** The mask (bit i = position i) a digits pattern selects. Throws on an unknown pattern, naming it. */
export function digitsMask(pattern: unknown): number {
  if (typeof pattern !== 'string') throw new InputError('conditions', 'malformed', `digits must be a string, got ${typeof pattern}`);
  if (Object.prototype.hasOwnProperty.call(NAMED_DIGITS, pattern)) return NAMED_DIGITS[pattern as NamedDigits];
  if (pattern.length === 8) {
    let mask = 0;
    for (let i = 0; i < 8; i++) {
      const ch = pattern[i];
      if (ch === TEMPLATE[i]) mask |= 1 << i;
      else if (ch !== '_') throw new InputError('conditions', 'malformed', `Unknown digits pattern '${pattern}': position ${i} must be '${TEMPLATE[i]}' or '_'.`);
    }
    if (mask !== 0) return mask;
  }
  throw new InputError(
    'conditions',
    'malformed',
    `Unknown digits pattern '${pattern}'. Known: ${Object.keys(NAMED_DIGITS).join(', ')}, or an 8-letter template over YYYYMMDD with '_' for digits not compared.`,
  );
}

const popcount = (mask: number) => {
  let n = 0;
  for (let i = 0; i < 8; i++) if (mask & (1 << i)) n++;
  return n;
};

/** The selected digits of a birth date, in position order, as a number. */
export function selectDigits(birth: string, mask: number): number {
  if (!/^\d{8}$/.test(birth)) throw new Error('a birth date is eight digits');
  let v = 0;
  for (let i = 0; i < 8; i++) if (mask & (1 << i)) v = v * 10 + Number(birth[i]);
  return v;
}

export interface RangeCondition {
  kind: 'range';
  /** Digits compared: a name in NAMED_DIGITS or an 8-letter template. */
  digits: string;
  /** Exactly as many digits as `digits` selects ("0130" for MMDD). */
  from: string;
  to: string;
  group: number;
}

export interface SetCondition {
  kind: 'set';
  /** Exactly one digit position. */
  digits: string;
  /** Allowed digits 0-9, no repeats. */
  allowed: number[];
  group: number;
}

export type BirthCondition = RangeCondition | SetCondition;

/** The keys each kind of condition carries. */
const CONDITION_KEYS: Readonly<Record<BirthCondition['kind'], readonly string[]>> = {
  range: ['kind', 'digits', 'from', 'to', 'group'],
  set: ['kind', 'digits', 'allowed', 'group'],
};

function checkGroup(raw: unknown, at: string): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > MAX_GROUP) {
    throw new InputError('conditions', 'out_of_range', `${at}: group must be an integer from 0 to ${MAX_GROUP}`);
  }
  return raw;
}

function checkOne(raw: unknown, at: string): BirthCondition {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new InputError('conditions', 'malformed', `${at} must be an object`);
  const rec = raw as Record<string, unknown>;
  if (typeof rec.kind !== 'string' || !Object.prototype.hasOwnProperty.call(CONDITION_KEYS, rec.kind)) {
    throw new InputError('conditions', 'malformed', `${at}: Unknown kind '${String(rec.kind)}'. Known: ${Object.keys(CONDITION_KEYS).join(', ')}.`);
  }
  const allowedKeys: readonly string[] = CONDITION_KEYS[rec.kind as BirthCondition['kind']];
  for (const k of Object.keys(rec)) {
    if (!allowedKeys.includes(k)) throw new InputError('conditions', 'malformed', `${at} has an unknown key '${k}'`);
  }
  const mask = digitsMask(rec.digits);
  const count = popcount(mask);
  const group = checkGroup(rec.group, at);
  const digits = rec.digits as string;
  if (rec.kind === 'range') {
    const re = new RegExp(`^[0-9]{${count}}$`);
    for (const end of ['from', 'to'] as const) {
      const v = rec[end];
      if (typeof v !== 'string' || !re.test(v)) {
        throw new InputError('conditions', 'malformed', `${at}: ${end} must be ${count} ASCII digit${count === 1 ? '' : 's'} for '${digits}'`);
      }
    }
    return { kind: 'range', digits, from: rec.from as string, to: rec.to as string, group };
  }
  if (count !== 1) throw new InputError('conditions', 'malformed', `${at}: a digit set compares exactly one digit, '${digits}' selects ${count}`);
  const allowed = rec.allowed;
  if (!Array.isArray(allowed) || allowed.length === 0) throw new InputError('conditions', 'empty', `${at}: allowed must list at least one digit`);
  const seen = new Set<number>();
  for (const d of allowed) {
    if (typeof d !== 'number' || !Number.isSafeInteger(d) || d < 0 || d > 9) throw new InputError('conditions', 'out_of_range', `${at}: allowed digits are integers 0 to 9`);
    if (seen.has(d)) throw new InputError('conditions', 'duplicate', `${at}: allowed lists ${d} twice`);
    seen.add(d);
  }
  return { kind: 'set', digits, allowed: [...allowed] as number[], group };
}

/** A request's conditions: 1 to 16, each well-formed. Returned in the order given. */
export function checkConditions(raw: unknown): BirthCondition[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new InputError('conditions', 'empty', 'conditions must be a non-empty list');
  if (raw.length > MAX_CONDITIONS) throw new InputError('conditions', 'out_of_range', `conditions lists at most ${MAX_CONDITIONS}, got ${raw.length}`);
  return raw.map((c, i) => checkOne(c, `conditions[${i}]`));
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** The service's sentence for the request: trimmed, 1 to 80 characters, no control characters. */
export function checkLabel(raw: unknown): string {
  if (typeof raw !== 'string') throw new InputError('label', 'empty', 'label must be a string');
  const value = raw.trim();
  if (value.length === 0) throw new InputError('label', 'empty', 'label is empty');
  if ([...value].length > MAX_LABEL_LENGTH) throw new InputError('label', 'too_long', `label is longer than ${MAX_LABEL_LENGTH} characters`);
  if (CONTROL_CHARS.test(value)) throw new InputError('label', 'control_characters', 'label contains a line break or control character');
  return value;
}

/** One condition as the circuit's 12-byte slot. */
export function conditionSlot(c: BirthCondition): Uint8Array {
  const slot = new Uint8Array(SLOT_BYTES);
  const mask = digitsMask(c.digits);
  const view = new DataView(slot.buffer);
  slot[1] = mask;
  slot[2] = c.group;
  if (c.kind === 'range') {
    slot[0] = 1;
    view.setUint32(4, Number(c.from));
    view.setUint32(8, Number(c.to));
  } else {
    slot[0] = 2;
    view.setUint32(4, c.allowed.reduce((bits, d) => bits | (1 << d), 0));
  }
  return slot;
}

/** The 16 slots the circuit takes and hashes, used first, 192 bytes. */
export function conditionSetBytes(conditions: readonly BirthCondition[]): Uint8Array {
  const checked = checkConditions(conditions);
  const flat = new Uint8Array(MAX_CONDITIONS * SLOT_BYTES);
  checked.forEach((c, i) => flat.set(conditionSlot(c), i * SLOT_BYTES));
  return flat;
}

/** The `condition_set` public input. */
export function conditionSetHash(conditions: readonly BirthCondition[]): Uint8Array {
  return keccak_256(conditionSetBytes(conditions));
}

/** Whether one condition holds for a birth date YYYYMMDD. */
export function conditionHolds(birth: string, c: BirthCondition): boolean {
  const v = selectDigits(birth, digitsMask(c.digits));
  if (c.kind === 'set') return c.allowed.includes(v);
  const from = Number(c.from);
  const to = Number(c.to);
  return from <= to ? v >= from && v <= to : v >= from || v <= to;
}

/** Whether a birth date satisfies a request: some group whose conditions all hold. */
export function conditionsHold(birth: string, conditions: readonly BirthCondition[]): boolean {
  return groupsOf(conditions).some((g) => g.every((c) => conditionHolds(birth, c)));
}

/** The conditions grouped, groups in the order their first condition appears. */
export function groupsOf(conditions: readonly BirthCondition[]): BirthCondition[][] {
  const order: number[] = [];
  const byGroup = new Map<number, BirthCondition[]>();
  for (const c of conditions) {
    if (!byGroup.has(c.group)) {
      byGroup.set(c.group, []);
      order.push(c.group);
    }
    byGroup.get(c.group)!.push(c);
  }
  return order.map((g) => byGroup.get(g)!);
}

// ---------------------------------------------------------------------------
// Building requests. Each helper returns one group's conditions (group 0);
// allOf / anyOf combine them and number the groups.
// ---------------------------------------------------------------------------

/** Conditions as groups: each inner list must all hold, any list may. */
export type ConditionGroups = BirthCondition[][];

function fromGroups(groups: readonly (readonly Omit<BirthCondition, 'group'>[])[]): BirthCondition[] {
  if (groups.length > MAX_GROUP + 1) throw new InputError('conditions', 'out_of_range', `at most ${MAX_GROUP + 1} groups, got ${groups.length}`);
  const out = groups.flatMap((g, i) => g.map((c) => ({ ...c, group: i }) as BirthCondition));
  return checkConditions(out);
}

/** Every part must hold: the groups of each part combined (a product of the parts' alternatives). */
export function allOf(...parts: readonly (readonly BirthCondition[])[]): BirthCondition[] {
  let acc: BirthCondition[][] = [[]];
  for (const part of parts) {
    const alternatives = groupsOf(checkConditions(part));
    acc = acc.flatMap((left) => alternatives.map((right) => [...left, ...right]));
  }
  return fromGroups(acc);
}

/** Any part may hold: the parts' groups side by side. */
export function anyOf(...parts: readonly (readonly BirthCondition[])[]): BirthCondition[] {
  return fromGroups(parts.flatMap((part) => groupsOf(checkConditions(part))));
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const ymd = (d: { year: number; month: number; day: number }) => `${pad(d.year, 4)}${pad(d.month, 2)}${pad(d.day, 2)}`;

/** The calendar day in Korea (UTC+9, no daylight saving) at `date`. */
export function koreanDate(date: Date): { year: number; month: number; day: number } {
  const k = new Date(date.getTime() + 9 * 3600_000);
  return { year: k.getUTCFullYear(), month: k.getUTCMonth() + 1, day: k.getUTCDate() };
}

export const MAX_AGE = 150;

function checkAge(raw: unknown, which: string): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > MAX_AGE) {
    throw new InputError('conditions', 'out_of_range', `${which} must be an integer from 0 to ${MAX_AGE}`);
  }
  return raw;
}

/** The same month and day `years` earlier; 29 February becomes 28 February in a non-leap year. */
function yearsBefore(day: { year: number; month: number; day: number }, years: number) {
  const y = day.year - years;
  const last = new Date(Date.UTC(y, day.month, 0)).getUTCDate();
  return { year: y, month: day.month, day: Math.min(day.day, last) };
}

function nextDay(day: { year: number; month: number; day: number }) {
  const n = new Date(Date.UTC(day.year, day.month - 1, day.day + 1));
  return { year: n.getUTCFullYear(), month: n.getUTCMonth() + 1, day: n.getUTCDate() };
}

const dateRange = (from: string, to: string): BirthCondition[] => [{ kind: 'range', digits: 'YYYYMMDD', from, to, group: 0 }];

/** International age (만 나이) at least `minAge` on `on` (Korean calendar day): born on or before the day minAge years earlier. */
export function ageAtLeast(minAge: number, on: Date): BirthCondition[] {
  return dateRange('00000000', ymd(yearsBefore(koreanDate(on), checkAge(minAge, 'minAge'))));
}

/** International age at most `maxAge` on `on`: born after the day maxAge + 1 years earlier. */
export function ageAtMost(maxAge: number, on: Date): BirthCondition[] {
  return dateRange(ymd(nextDay(yearsBefore(koreanDate(on), checkAge(maxAge, 'maxAge') + 1))), '99999999');
}

/** International age from `minAge` to `maxAge` on `on` ("in their 40s" is 40, 49). */
export function ageBetween(minAge: number, maxAge: number, on: Date): BirthCondition[] {
  if (checkAge(minAge, 'minAge') > checkAge(maxAge, 'maxAge')) throw new InputError('conditions', 'out_of_range', `minAge ${minAge} is above maxAge ${maxAge}`);
  const today = koreanDate(on);
  return dateRange(ymd(nextDay(yearsBefore(today, maxAge + 1))), ymd(yearsBefore(today, minAge)));
}

function checkYear(year: unknown): number {
  if (typeof year !== 'number' || !Number.isSafeInteger(year) || year < 0 || year > 9999) throw new InputError('conditions', 'out_of_range', 'year must be an integer from 0 to 9999');
  return year;
}

/** Born in `year`. */
export function bornInYear(year: number): BirthCondition[] {
  const y = pad(checkYear(year), 4);
  return [{ kind: 'range', digits: 'YYYY', from: y, to: y, group: 0 }];
}

/** Born in `month` (1-12) of any year. */
export function bornInMonth(month: number): BirthCondition[] {
  if (!Number.isSafeInteger(month) || month < 1 || month > 12) throw new InputError('conditions', 'out_of_range', 'month must be an integer from 1 to 12');
  return [{ kind: 'range', digits: 'MM', from: pad(month, 2), to: pad(month, 2), group: 0 }];
}

const MMDD_RE = /^(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])$/;

function checkMonthDay(raw: string, which: string): string {
  if (typeof raw !== 'string' || !MMDD_RE.test(raw)) throw new InputError('conditions', 'malformed', `${which} must be a month and day written MMDD`);
  return raw;
}

/** Birthday on `mmdd` ("0130") of any year. */
export function birthdayOn(mmdd: string): BirthCondition[] {
  const d = checkMonthDay(mmdd, 'mmdd');
  return [{ kind: 'range', digits: 'MMDD', from: d, to: d, group: 0 }];
}

/** Born between two month-days of any year; a start after the end wraps the year end ("1225", "0105"). */
export function monthDayBetween(from: string, to: string): BirthCondition[] {
  return [{ kind: 'range', digits: 'MMDD', from: checkMonthDay(from, 'from'), to: checkMonthDay(to, 'to'), group: 0 }];
}

/** The birth year's last digit is one of `digits` (even years: 0, 2, 4, 6, 8). */
export function yearLastDigitIn(digits: number[]): BirthCondition[] {
  return checkConditions([{ kind: 'set', digits: '___Y', allowed: digits, group: 0 }]);
}

// ---------------------------------------------------------------------------
// Saying the conditions: one line per condition, mechanically, so nothing the
// request asks is hidden behind the service's label.
// ---------------------------------------------------------------------------

export type DescribeLanguage = 'ko' | 'en';

const NAMES: Record<DescribeLanguage, Record<string, string>> = {
  ko: { YYYYMMDD: '생년월일', YYYY: '출생 연도', 'YYY_': '출생 연도 앞 세 자리', '___Y': '출생 연도 끝자리', MMDD: '월·일', MM: '월', DD: '일' },
  en: { YYYYMMDD: 'Birth date', YYYY: 'Birth year', 'YYY_': 'First three digits of the birth year', '___Y': 'Last digit of the birth year', MMDD: 'Month and day', MM: 'Month', DD: 'Day' },
};

const WORDS = {
  ko: {
    digits: (t: string) => `생년월일 자리 ${t}`,
    oneOf: (list: string) => `${list} 중 하나`,
    atMost: (v: string) => `${v} 이하`,
    atLeast: (v: string) => `${v} 이상`,
    wrapYear: ' (해를 넘김)',
    wrapMonth: ' (달을 넘김)',
    wrap: (from: string, to: string) => `${from} 이상 또는 ${to} 이하`,
    and: '그리고',
    or: '또는',
  },
  en: {
    digits: (t: string) => `Birth-date digits ${t}`,
    oneOf: (list: string) => `one of ${list}`,
    atMost: (v: string) => `${v} or earlier`,
    atLeast: (v: string) => `${v} or later`,
    wrapYear: ' (across the year end)',
    wrapMonth: ' (across the month end)',
    wrap: (from: string, to: string) => `${from} or later, or ${to} or earlier`,
    and: 'and',
    or: 'or',
  },
} as const;

function templateOf(mask: number): string {
  let t = '';
  for (let i = 0; i < 8; i++) t += mask & (1 << i) ? TEMPLATE[i] : '_';
  return t;
}

function nameOf(digits: string, lang: DescribeLanguage): string {
  const named = NAMES[lang][digits];
  if (named !== undefined) return named;
  const mask = digitsMask(digits);
  for (const [name, m] of Object.entries(NAMED_DIGITS)) if (m === mask) return NAMES[lang][name]!;
  return WORDS[lang].digits(templateOf(mask));
}

/** A value of these digits as a person writes it: 1997.01.01, 01.30, 01. */
function formatValue(digits: string, value: string): string {
  const mask = digitsMask(digits);
  if (mask === NAMED_DIGITS.YYYYMMDD) return `${value.slice(0, 4)}.${value.slice(4, 6)}.${value.slice(6, 8)}`;
  if (mask === NAMED_DIGITS.MMDD) return `${value.slice(0, 2)}.${value.slice(2, 4)}`;
  return value;
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Month, month-and-day and day conditions read as calendar words: 1월생,
 * 생일 1월 30일, 15일생. A value that is not a real month or day (the 00 and
 * 99 ends of an open range) keeps its digits.
 */
interface CalendarWords {
  value: (v: string) => string;
  /** The whole line for a single value or a range (text already joined). */
  line: (text: string, open: boolean) => string;
}

function monthWord(v: string, lang: DescribeLanguage): string {
  const m = Number(v);
  if (!Number.isInteger(m) || m < 1 || m > 12) return v;
  return lang === 'ko' ? `${m}월` : MONTHS_EN[m - 1]!;
}
function dayWord(v: string, lang: DescribeLanguage): string {
  const d = Number(v);
  if (!Number.isInteger(d) || d < 1 || d > 31) return v;
  return lang === 'ko' ? `${d}일` : String(d);
}

const CALENDAR: Record<DescribeLanguage, Partial<Record<NamedDigits, CalendarWords>>> = {
  ko: {
    MM: { value: (v) => monthWord(v, 'ko'), line: (t, open) => (open ? `태어난 달 ${t}` : `${t}생`) },
    DD: { value: (v) => dayWord(v, 'ko'), line: (t, open) => (open ? `태어난 날 ${t}` : `${t}생`) },
    MMDD: { value: (v) => `${monthWord(v.slice(0, 2), 'ko')} ${dayWord(v.slice(2, 4), 'ko')}`, line: (t) => `생일 ${t}` },
  },
  en: {
    MM: { value: (v) => monthWord(v, 'en'), line: (t) => `Born in ${t}` },
    DD: { value: (v) => dayWord(v, 'en'), line: (t) => `Born on day ${t}` },
    MMDD: { value: (v) => `${monthWord(v.slice(0, 2), 'en')} ${dayWord(v.slice(2, 4), 'en')}`, line: (t) => `Birthday ${t}` },
  },
};

function calendarOf(digits: string, lang: DescribeLanguage): CalendarWords | undefined {
  const mask = digitsMask(digits);
  for (const key of ['MM', 'DD', 'MMDD'] as const) if (NAMED_DIGITS[key] === mask) return CALENDAR[lang][key];
  return undefined;
}

/** One condition as one line. */
export function describeCondition(c: BirthCondition, lang: DescribeLanguage = 'ko'): string {
  const w = WORDS[lang];
  const cal = calendarOf(c.digits, lang);
  if (cal) return describeCalendar(c, cal, lang);
  const name = nameOf(c.digits, lang);
  if (c.kind === 'set') return `${name} ${w.oneOf([...c.allowed].sort((a, b) => a - b).join(lang === 'ko' ? '·' : ', '))}`;
  const f = formatValue(c.digits, c.from);
  const t = formatValue(c.digits, c.to);
  if (c.from === c.to) return `${name} ${f}`;
  const allZero = /^0+$/.test(c.from);
  const allNine = /^9+$/.test(c.to);
  if (c.from < c.to) {
    if (allZero && !allNine) return `${name} ${w.atMost(t)}`;
    if (allNine && !allZero) return `${name} ${w.atLeast(f)}`;
    return `${name} ${f}–${t}`;
  }
  const mask = digitsMask(c.digits);
  if (mask === NAMED_DIGITS.MMDD || mask === NAMED_DIGITS.MM) return `${name} ${f}–${t}${w.wrapYear}`;
  if (mask === NAMED_DIGITS.DD) return `${name} ${f}–${t}${w.wrapMonth}`;
  return `${name} ${w.wrap(f, t)}`;
}

function describeCalendar(c: BirthCondition, cal: CalendarWords, lang: DescribeLanguage): string {
  const w = WORDS[lang];
  const mask = digitsMask(c.digits);
  if (c.kind === 'set') {
    // A set fixes one digit of the month or day; the digits stay digits.
    return `${nameOf(c.digits, lang)} ${w.oneOf([...c.allowed].sort((a, b) => a - b).join(lang === 'ko' ? '·' : ', '))}`;
  }
  const f = cal.value(c.from);
  const t = cal.value(c.to);
  if (c.from === c.to) return cal.line(f, false);
  const allZero = /^0+$/.test(c.from);
  const allNine = /^9+$/.test(c.to);
  if (c.from < c.to) {
    if (allZero && !allNine) return cal.line(w.atMost(t), true);
    if (allNine && !allZero) return cal.line(w.atLeast(f), true);
    return cal.line(`${f}–${t}`, false);
  }
  const wrap = mask === NAMED_DIGITS.DD ? w.wrapMonth : w.wrapYear;
  return `${cal.line(`${f}–${t}`, false)}${wrap}`;
}

/** The conditions as groups of lines: every line in a group holds together; any group may. */
export function describeConditions(conditions: readonly BirthCondition[], lang: DescribeLanguage = 'ko'): string[][] {
  return groupsOf(conditions).map((g) => g.map((c) => describeCondition(c, lang)));
}

/** The same as one text: lines in a group joined by 그리고/and, groups on their own lines joined by 또는/or. */
export function describeConditionsText(conditions: readonly BirthCondition[], lang: DescribeLanguage = 'ko'): string {
  const w = WORDS[lang];
  return describeConditions(conditions, lang)
    .map((lines) => lines.join(` ${w.and} `))
    .join(`\n${w.or}\n`);
}
