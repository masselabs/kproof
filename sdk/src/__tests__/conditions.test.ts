/**
 * Birth-date conditions (mdl_kr_age v7): validation, the circuit's slot
 * encoding and condition_set, evaluation, the age helpers on edge days, and
 * the mechanical description the app shows under the service's label.
 *
 * EDGE-CASE MATRIX → coverage
 *   boundary  → 1 and 16 conditions pass, 0 and 17 fail; group 0 and 15 pass, -1 and 16 fail; label 1 and 80 code points pass, 81 fails
 *   hostile   → unknown digits pattern named in the error; a template with a wrong letter; '__proto__' / 'toString' as pattern or kind; extra keys
 *   empty     → empty label, whitespace label, empty list, empty allowed list — each its own case
 *   UTF-8     → a label of 80 emoji passes (code points, not UTF-16 units); Korean label kept verbatim
 *   integrity → slot bytes and condition_set pinned against js-sha3 (an independent keccak) and against the real proof's public inputs; order of conditions changes the hash
 *   wrap      → month-day 1225..0105 holds on 12-31 and 01-01, not on 06-15; equal ends hold on that day only
 *   helpers   → leap day, 31 December, the Korean calendar day at 15:00 UTC
 *   N/A authz / race / external dependency: pure functions
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { InputError } from '../requests';
import {
  MAX_CONDITIONS, ageAtLeast, ageAtMost, ageBetween, allOf, anyOf, birthdayOn, bornInMonth, bornInYear, checkConditions, checkLabel,
  conditionHolds, conditionSetBytes, conditionSetHash, conditionSlot, conditionsHold, describeCondition, describeConditions,
  describeConditionsText, digitsMask, koreanDate, monthDayBetween, selectDigits, yearLastDigitIn, type BirthCondition,
} from '../conditions';

const problem = (fn: () => unknown) => {
  try { fn(); } catch (e) { return e instanceof InputError ? `${e.field}:${e.problem}` : 'other'; }
  return 'none';
};
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const range = (digits: string, from: string, to: string, group = 0): BirthCondition => ({ kind: 'range', digits, from, to, group });
const set = (digits: string, allowed: number[], group = 0): BirthCondition => ({ kind: 'set', digits, allowed, group });

describe('digits patterns', () => {
  it('names and templates select the positions of YYYYMMDD', () => {
    expect(digitsMask('YYYYMMDD')).toBe(0xff);
    expect(digitsMask('YYYY')).toBe(0x0f);
    expect(digitsMask('YYY_')).toBe(0x07);
    expect(digitsMask('___Y')).toBe(0x08);
    expect(digitsMask('MMDD')).toBe(0xf0);
    expect(digitsMask('MM')).toBe(0x30);
    expect(digitsMask('DD')).toBe(0xc0);
    expect(digitsMask('____MM__')).toBe(0x30);
    expect(digitsMask('Y___M__D')).toBe(0b10010001);
  });
  it.each(['MMMM', 'yyyy', 'YYYYMMDDX', '________', 'YYYYMMDd', 'DDMM', '', '__proto__', 'toString'])('refuses %j, naming it', (pattern) => {
    expect(() => digitsMask(pattern)).toThrow(new RegExp(`Unknown digits pattern '${pattern.replace(/[_]/g, '_')}'`));
  });
  it('refuses a template with a letter in the wrong place, naming the position', () => {
    expect(() => digitsMask('MMYYYYDD')).toThrow(/position 0 must be 'Y' or '_'/);
  });
  it('reads the selected digits in position order', () => {
    expect(selectDigits('19850130', 0xf0)).toBe(130);
    expect(selectDigits('19850130', 0x08)).toBe(5);
    expect(selectDigits('19850130', 0b10010001)).toBe(100);
    expect(() => selectDigits('1985013', 0xff)).toThrow();
  });
});

describe('checkConditions', () => {
  it('keeps well-formed conditions as given', () => {
    const list = [range('YYYYMMDD', '19970101', '20061231'), set('___Y', [8, 0, 2], 1)];
    expect(checkConditions(list)).toEqual(list);
  });
  it('1 and 16 pass; 0 and 17 fail', () => {
    expect(checkConditions([range('MM', '01', '01')])).toHaveLength(1);
    expect(checkConditions(Array.from({ length: MAX_CONDITIONS }, (_, i) => range('MM', '01', '01', i)))).toHaveLength(16);
    expect(problem(() => checkConditions([]))).toBe('conditions:empty');
    expect(problem(() => checkConditions(Array.from({ length: 17 }, () => range('MM', '01', '01'))))).toBe('conditions:out_of_range');
  });
  it.each([
    [[null], 'conditions:malformed'],
    ['not a list', 'conditions:empty'],
    [[{ kind: 'between', digits: 'MM', from: '01', to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: '__proto__', digits: 'MM', from: '01', to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: '01', to: '02', group: 0, extra: 1 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: '1', to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: '001', to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: 1, to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: '０１', to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: '-1', to: '02', group: 0 }], 'conditions:malformed'],
    [[{ kind: 'range', digits: 'MM', from: '01', to: '02', group: 16 }], 'conditions:out_of_range'],
    [[{ kind: 'range', digits: 'MM', from: '01', to: '02', group: -1 }], 'conditions:out_of_range'],
    [[{ kind: 'range', digits: 'MM', from: '01', to: '02', group: 1.5 }], 'conditions:out_of_range'],
    [[{ kind: 'range', digits: 'MM', from: '01', to: '02' }], 'conditions:out_of_range'],
    [[{ kind: 'set', digits: 'MM', allowed: [1], group: 0 }], 'conditions:malformed'],
    [[{ kind: 'set', digits: '___Y', allowed: [], group: 0 }], 'conditions:empty'],
    [[{ kind: 'set', digits: '___Y', allowed: [10], group: 0 }], 'conditions:out_of_range'],
    [[{ kind: 'set', digits: '___Y', allowed: [1, 1], group: 0 }], 'conditions:duplicate'],
    [[{ kind: 'set', digits: '___Y', allowed: ['1'], group: 0 }], 'conditions:out_of_range'],
    [[{ kind: 'set', digits: '___Y', from: '1', group: 0 }], 'conditions:malformed'],
  ])('refuses %j', (raw, expected) => {
    expect(problem(() => checkConditions(raw))).toBe(expected);
  });
  it('group 0 and 15 pass', () => {
    expect(checkConditions([range('MM', '01', '01', 0), range('MM', '01', '01', 15)])).toHaveLength(2);
  });
});

describe('checkLabel', () => {
  it('trims and keeps Korean verbatim', () => {
    expect(checkLabel('  1월 30일생  ')).toBe('1월 30일생');
  });
  it.each([['', 'label:empty'], ['   ', 'label:empty'], [undefined, 'label:empty'], [42, 'label:empty'], ['a\nb', 'label:control_characters'], ['a b', 'label:control_characters']])(
    'refuses %j',
    (raw, expected) => {
      expect(problem(() => checkLabel(raw))).toBe(expected);
    },
  );
  it('counts code points: 80 pass, 81 fail, 80 emoji pass', () => {
    expect(checkLabel('가'.repeat(80))).toHaveLength(80);
    expect(problem(() => checkLabel('a'.repeat(81)))).toBe('label:too_long');
    expect([...checkLabel('😀'.repeat(80))]).toHaveLength(80);
    expect(problem(() => checkLabel('😀'.repeat(81)))).toBe('label:too_long');
  });
  it('keeps markup and SQL-shaped text as plain text', () => {
    expect(checkLabel("<b>' OR 1=1 --</b>")).toBe("<b>' OR 1=1 --</b>");
  });
});

describe('the circuit encoding (pinned against js-sha3)', () => {
  const LIST = [range('MMDD', '0130', '0130', 0), set('___Y', [0, 2, 4, 6, 8], 1), range('YYYYMMDD', '19970101', '20061231', 1)];

  it('slots: kind, mask, group, 0, from and to big-endian; a set carries its bitmap in from', () => {
    expect(hex(conditionSlot(LIST[0]!))).toBe('01f000000000008200000082');
    expect(hex(conditionSlot(LIST[1]!))).toBe('020801000000015500000000');
    expect(hex(conditionSlot(LIST[2]!))).toBe('01ff01000130b83501321c2f');
  });
  it('16 slots, used first, the rest zero; condition_set is keccak256 of the 192 bytes', () => {
    const bytes = conditionSetBytes(LIST);
    expect(bytes).toHaveLength(192);
    expect(bytes.subarray(36).every((b) => b === 0)).toBe(true);
    expect(hex(conditionSetHash(LIST))).toBe('37bca7ea80d41a3feb03aaa60027c9923dd150833fc553e998106517c35afb76');
  });
  it('the real proof in fixtures/mdl_age commits the same condition_set the SDK computes (born in 1985)', () => {
    // circuits/mdl/kr-age/Prover.toml (gen.mjs): one slot, YYYYMMDD 19850101..19851231, group 0.
    const raw = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'mdl_age', 'public_inputs'));
    expect(raw.length).toBe(131 * 32);
    const committed = Uint8Array.from({ length: 32 }, (_, i) => raw[(64 + i) * 32 + 31]!);
    expect(hex(committed)).toBe(hex(conditionSetHash([range('YYYYMMDD', '19850101', '19851231')])));
  });
  it('the order of the conditions is part of the hash', () => {
    expect(hex(conditionSetHash([LIST[1]!, LIST[0]!, LIST[2]!]))).not.toBe(hex(conditionSetHash(LIST)));
  });
  it('refuses to encode a malformed list', () => {
    expect(() => conditionSetBytes([])).toThrow(InputError);
  });
});

describe('evaluation', () => {
  it('a range holds on its ends and between them', () => {
    const c = range('MM', '01', '03');
    expect(['19850101', '19850331', '19850215'].map((b) => conditionHolds(b, c))).toEqual([true, true, true]);
    expect(['19851231', '19850401'].map((b) => conditionHolds(b, c))).toEqual([false, false]);
  });
  it('a month-day range from 12.25 to 01.05 wraps the year end', () => {
    const c = range('MMDD', '1225', '0105');
    expect(['19851225', '19851231', '19860101', '19860105'].map((b) => conditionHolds(b, c))).toEqual([true, true, true, true]);
    expect(['19851224', '19860106', '19850615'].map((b) => conditionHolds(b, c))).toEqual([false, false, false]);
  });
  it('equal ends hold on that value only', () => {
    expect(conditionHolds('19850130', range('MMDD', '0130', '0130'))).toBe(true);
    expect(conditionHolds('19850131', range('MMDD', '0130', '0130'))).toBe(false);
  });
  it('a digit set: even years', () => {
    const c = set('___Y', [0, 2, 4, 6, 8]);
    expect(['19840101', '19900101', '20081231'].map((b) => conditionHolds(b, c))).toEqual([true, true, true]);
    expect(['19850101', '19991231'].map((b) => conditionHolds(b, c))).toEqual([false, false]);
  });
  it('AND inside a group, OR across groups', () => {
    const list = [set('___Y', [0, 2, 4, 6, 8], 0), range('MM', '01', '01', 0), range('MM', '12', '12', 1)];
    expect(conditionsHold('19840115', list)).toBe(true); // even year, January
    expect(conditionsHold('19850115', list)).toBe(false); // odd year, January
    expect(conditionsHold('19851215', list)).toBe(true); // December, any year
  });
});

describe('helpers', () => {
  // 2026-12-08 in Korea: 15:00 UTC on the 7th is midnight on the 8th there.
  const ON = new Date('2026-12-07T15:00:00Z');

  it('reads the calendar day in Korea, not UTC', () => {
    expect(koreanDate(ON)).toEqual({ year: 2026, month: 12, day: 8 });
    expect(koreanDate(new Date('2026-12-07T14:59:59Z'))).toEqual({ year: 2026, month: 12, day: 7 });
  });
  it('international age as a date range with an open end', () => {
    expect(ageAtLeast(19, ON)).toEqual([range('YYYYMMDD', '00000000', '20071208')]);
    expect(ageAtMost(13, ON)).toEqual([range('YYYYMMDD', '20121209', '99999999')]);
    expect(ageBetween(40, 49, ON)).toEqual([range('YYYYMMDD', '19761209', '19861208')]);
    expect(ageBetween(41, 41, ON)).toEqual([range('YYYYMMDD', '19841209', '19851208')]);
  });
  it('a birthday on 29 February is a year older on 28 February in other years', () => {
    expect(ageAtLeast(1, new Date('2025-02-27T15:00:00Z'))).toEqual([range('YYYYMMDD', '00000000', '20240228')]);
    expect(ageAtLeast(4, new Date('2028-02-28T15:00:00Z'))).toEqual([range('YYYYMMDD', '00000000', '20240229')]);
  });
  it('on 31 December', () => {
    expect(ageBetween(20, 29, new Date('2026-12-30T15:00:00Z'))).toEqual([range('YYYYMMDD', '19970101', '20061231')]);
  });
  it.each([[() => ageAtLeast(-1, ON)], [() => ageAtLeast(151, ON)], [() => ageAtLeast(1.5, ON)], [() => ageBetween(50, 40, ON)]])('refuses bad ages', (fn) => {
    expect(problem(fn)).toBe('conditions:out_of_range');
  });
  it('year, month, birthday, month-day range, last digit', () => {
    expect(bornInYear(1985)).toEqual([range('YYYY', '1985', '1985')]);
    expect(bornInMonth(1)).toEqual([range('MM', '01', '01')]);
    expect(birthdayOn('0130')).toEqual([range('MMDD', '0130', '0130')]);
    expect(monthDayBetween('1225', '0105')).toEqual([range('MMDD', '1225', '0105')]);
    expect(yearLastDigitIn([0, 2, 4, 6, 8])).toEqual([set('___Y', [0, 2, 4, 6, 8])]);
    expect(problem(() => bornInMonth(13))).toBe('conditions:out_of_range');
    expect(problem(() => birthdayOn('0230x'))).toBe('conditions:malformed');
    expect(problem(() => birthdayOn('1301'))).toBe('conditions:malformed');
  });
  it('allOf puts parts in one group; anyOf gives each its own; allOf over anyOf distributes', () => {
    expect(allOf(ageBetween(20, 29, ON), bornInMonth(1))).toEqual([range('YYYYMMDD', '19961209', '20061208', 0), range('MM', '01', '01', 0)]);
    expect(anyOf(bornInMonth(1), bornInMonth(12))).toEqual([range('MM', '01', '01', 0), range('MM', '12', '12', 1)]);
    expect(allOf(anyOf(bornInMonth(1), bornInMonth(12)), yearLastDigitIn([0, 2, 4, 6, 8]))).toEqual([
      range('MM', '01', '01', 0), set('___Y', [0, 2, 4, 6, 8], 0),
      range('MM', '12', '12', 1), set('___Y', [0, 2, 4, 6, 8], 1),
    ]);
  });
  it('a combination past 16 conditions is refused, not cut short', () => {
    const months = anyOf(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(bornInMonth));
    expect(problem(() => allOf(months, anyOf(bornInYear(1985), bornInYear(1986))))).toBe('conditions:out_of_range');
  });
});

describe('describe: one line per condition', () => {
  it.each([
    [range('YYYYMMDD', '19970101', '20061231'), '생년월일 1997.01.01–2006.12.31', 'Birth date 1997.01.01–2006.12.31'],
    [range('YYYYMMDD', '00000000', '20071208'), '생년월일 2007.12.08 이하', 'Birth date 2007.12.08 or earlier'],
    [range('YYYYMMDD', '20121209', '99999999'), '생년월일 2012.12.09 이상', 'Birth date 2012.12.09 or later'],
    [range('MMDD', '0130', '0130'), '생일 1월 30일', 'Birthday January 30'],
    [range('MM', '01', '03'), '1월–3월생', 'Born in January–March'],
    [range('MM', '00', '03'), '태어난 달 3월 이하', 'Born in March or earlier'],
    [range('DD', '15', '15'), '15일생', 'Born on day 15'],
    [range('DD', '01', '10'), '1일–10일생', 'Born on day 1–10'],
    [set('MM', [1, 2]), '월 1·2 중 하나', 'Month one of 1, 2'],
    [range('MMDD', '1225', '0105'), '생일 12월 25일–1월 5일 (해를 넘김)', 'Birthday December 25–January 5 (across the year end)'],
    [range('DD', '25', '05'), '25일–5일생 (달을 넘김)', 'Born on day 25–5 (across the month end)'],
    [range('YYYY', '2000', '1980'), '출생 연도 2000 이상 또는 1980 이하', 'Birth year 2000 or later, or 1980 or earlier'],
    [range('YYY_', '199', '199'), '출생 연도 앞 세 자리 199', 'First three digits of the birth year 199'],
    [set('___Y', [8, 0, 4, 2, 6]), '출생 연도 끝자리 0·2·4·6·8 중 하나', 'Last digit of the birth year one of 0, 2, 4, 6, 8'],
    [range('____MM__', '01', '01'), '1월생', 'Born in January'],
    [range('Y___M__D', '100', '199'), '생년월일 자리 Y___M__D 100–199', 'Birth-date digits Y___M__D 100–199'],
  ])('%j', (c, ko, en) => {
    expect(describeCondition(c, 'ko')).toBe(ko);
    expect(describeCondition(c, 'en')).toBe(en);
  });
  it('groups of lines, and as one text', () => {
    const list = [range('YYYYMMDD', '19970101', '20061231', 3), range('MM', '01', '01', 3), range('MM', '12', '12', 0)];
    expect(describeConditions(list)).toEqual([['생년월일 1997.01.01–2006.12.31', '1월생'], ['12월생']]);
    expect(describeConditionsText(list)).toBe('생년월일 1997.01.01–2006.12.31 그리고 1월생\n또는\n12월생');
    expect(describeConditionsText(list, 'en')).toBe('Birth date 1997.01.01–2006.12.31 and Born in January\nor\nBorn in December');
  });
});
