import { describe, expect, it } from 'vitest';
import { birthRangeForAge, birthRangeForYear } from '@kproof/sdk';
import { describeBirthRange, pickerToYmd, ymdToPicker } from '../birthField';

describe('the birth-range field', () => {
  it('turns picker values into request values and back; empty is an open end', () => {
    expect(pickerToYmd('2007-12-09')).toBe('20071209');
    expect(pickerToYmd('')).toBeUndefined();
    expect(pickerToYmd('  ')).toBeUndefined();
    expect(ymdToPicker('20071209')).toBe('2007-12-09');
    expect(ymdToPicker(undefined)).toBe('');
    expect(() => ymdToPicker('2007129')).toThrow(/YYYYMMDD/);
  });

  it('hands anything a picker would not produce to the SDK as typed', () => {
    expect(pickerToYmd('2007/12/09')).toBe('2007/12/09');
  });

  it('says who a range admits', () => {
    const on = new Date('2026-12-09T03:00:00Z');
    expect(describeBirthRange(birthRangeForAge({ minAge: 19 }, on))).toBe('2007년 12월 9일 또는 그 전에 태어난 사람');
    expect(describeBirthRange(birthRangeForAge({ minAge: 65 }, on))).toBe('1961년 12월 9일 또는 그 전에 태어난 사람');
    expect(describeBirthRange(birthRangeForYear(1985))).toBe('1985년 1월 1일부터 1985년 12월 31일 사이에 태어난 사람');
    expect(describeBirthRange({ birthFrom: '19850301' })).toBe('1985년 3월 1일 또는 그 후에 태어난 사람');
    expect(describeBirthRange({ birthFrom: '19850615', birthTo: '19850615' })).toBe('1985년 6월 15일에 태어난 사람');
    expect(describeBirthRange({})).toBe('출생일을 하나 이상 고르세요');
  });
});

