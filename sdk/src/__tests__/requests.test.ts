import { describe, expect, it } from 'vitest';
import { InputError, MAX_REGIONS, compactComplex, regionLabel, MAX_TEXT_LENGTH, SI_DO, birthRangeForAge, birthRangeForYear, birthRangeForYearAge, buildInputs, checkBirthRange, checkRegions, checkText, koreanDate } from '../requests';
import { lookupCircuit } from '../circuits';

const problem = (fn: () => unknown) => {
  try { fn(); } catch (e) { return e instanceof InputError ? `${e.field}:${e.problem}` : 'other'; }
  return 'none';
};

describe('checkText', () => {
  it.each(['', '   ', '\t', undefined, null, 42])('refuses %j as empty', (raw) => {
    expect(problem(() => checkText('scope', raw))).toBe('scope:empty');
  });
  it('counts code points: 256 emoji pass, 257 fail', () => {
    expect(checkText('scope', '😀'.repeat(MAX_TEXT_LENGTH))).toHaveLength(MAX_TEXT_LENGTH * 2);
    expect(problem(() => checkText('scope', '😀'.repeat(MAX_TEXT_LENGTH + 1)))).toBe('scope:too_long');
    expect(problem(() => checkText('scope', 'a'.repeat(MAX_TEXT_LENGTH * 2)))).toBe('scope:too_long');
  });
  it.each(['a\nb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u2028b'])('refuses control characters in %j', (raw) => {
    expect(problem(() => checkText('scope', raw))).toBe('scope:control_characters');
  });
  it.each(['%_\\', "' OR 1=1 --", '<script>alert(1)</script>', '서비스-svc-サービス-😀'])('keeps %s verbatim', (raw) => {
    expect(checkText('scope', raw)).toBe(raw);
  });
});

describe('checkBirthRange', () => {
  it('accepts one or both ends, each a real day from 1900, start not after end', () => {
    expect(checkBirthRange({ birthFrom: '19850301', birthTo: '19860228' })).toEqual({ birthFrom: '19850301', birthTo: '19860228' });
    expect(checkBirthRange({ birthTo: '20071208' })).toEqual({ birthTo: '20071208' });
    expect(checkBirthRange({ birthFrom: '19000101' })).toEqual({ birthFrom: '19000101' });
    expect(checkBirthRange({ birthFrom: '19850615', birthTo: '19850615' })).toEqual({ birthFrom: '19850615', birthTo: '19850615' });
    expect(checkBirthRange({ birthFrom: '20240229' })).toEqual({ birthFrom: '20240229' });
  });
  it.each([
    [{}, 'birthRange:empty'],
    [{ birthFrom: '19860101', birthTo: '19851231' }, 'birthRange:out_of_range'],
    [{ birthFrom: '19851232' }, 'birthRange:malformed'],
    [{ birthFrom: '20230229' }, 'birthRange:malformed'],
    [{ birthFrom: '19851301' }, 'birthRange:malformed'],
    [{ birthFrom: '18991231' }, 'birthRange:malformed'],
    [{ birthFrom: '1985-03-01' }, 'birthRange:malformed'],
    [{ birthFrom: '1985031' }, 'birthRange:malformed'],
    [{ birthFrom: '198503011' }, 'birthRange:malformed'],
    [{ birthFrom: 19850301 }, 'birthRange:malformed'],
    [{ birthFrom: ' 19850301' }, 'birthRange:malformed'],
    [{ birthFrom: '１９８５０３０１' }, 'birthRange:malformed'],
    [{ birthTo: null }, 'birthRange:malformed'],
  ])('refuses %j', (raw, expected) => {
    expect(problem(() => checkBirthRange(raw as never))).toBe(expected);
  });
});

describe('age questions as birth ranges', () => {
  // 2026-12-08 in Korea (15:00 UTC on the 7th is midnight on the 8th there).
  const ON = new Date('2026-12-07T15:00:00Z');

  it('reads the calendar day in Korea, not UTC', () => {
    expect(koreanDate(ON)).toEqual({ year: 2026, month: 12, day: 8 });
    expect(koreanDate(new Date('2026-12-07T14:59:59Z'))).toEqual({ year: 2026, month: 12, day: 7 });
  });

  it('international age: 19 or older, exactly 41, in their 40s', () => {
    expect(birthRangeForAge({ minAge: 19 }, ON)).toEqual({ birthTo: '20071208' });
    expect(birthRangeForAge({ minAge: 41, maxAge: 41 }, ON)).toEqual({ birthFrom: '19841209', birthTo: '19851208' });
    expect(birthRangeForAge({ minAge: 40, maxAge: 49 }, ON)).toEqual({ birthFrom: '19761209', birthTo: '19861208' });
    expect(birthRangeForAge({ maxAge: 13 }, ON)).toEqual({ birthFrom: '20121209' });
  });

  it('a birthday on 29 February is a year older on 28 February in other years', () => {
    expect(birthRangeForAge({ minAge: 1 }, new Date('2025-02-27T15:00:00Z'))).toEqual({ birthTo: '20240228' });
    expect(birthRangeForAge({ minAge: 4 }, new Date('2028-02-28T15:00:00Z'))).toEqual({ birthTo: '20240229' });
  });

  it('born in a year, and year age (this year minus the birth year)', () => {
    expect(birthRangeForYear(1985)).toEqual({ birthFrom: '19850101', birthTo: '19851231' });
    expect(birthRangeForYearAge({ minAge: 19 }, 2026)).toEqual({ birthTo: '20071231' });
    expect(birthRangeForYearAge({ minAge: 40, maxAge: 49 }, 2026)).toEqual({ birthFrom: '19770101', birthTo: '19861231' });
  });

  it.each([
    [{ minAge: -1 }],
    [{ minAge: 151 }],
    [{ minAge: 1.5 }],
    [{ minAge: 50, maxAge: 40 }],
    [{}],
  ])('refuses %j', (ages) => {
    expect(problem(() => birthRangeForAge(ages, ON))).toMatch(/^birthRange:/);
  });
});

describe('checkRegions', () => {
  const one = (area: unknown, dong?: unknown) => (dong === undefined ? [{ area }] : [{ area, dong }]);

  it('accepts each of the 17 current si/do alone', () => {
    expect(SI_DO).toHaveLength(17);
    for (const r of SI_DO) expect(checkRegions(one(r))).toEqual([{ area: r }]);
  });

  it('accepts 1 to 4 words, with or without a dong from 2 words', () => {
    expect(checkRegions(one('경기도 성남시'))).toEqual([{ area: '경기도 성남시' }]);
    expect(checkRegions(one('경기도 성남시 분당구'))).toEqual([{ area: '경기도 성남시 분당구' }]);
    expect(checkRegions(one('경상북도 포항시 북구 흥해읍'))).toEqual([{ area: '경상북도 포항시 북구 흥해읍' }]);
    expect(checkRegions(one('서울특별시 강남구', '역삼동'))).toEqual([{ area: '서울특별시 강남구', dong: '역삼동' }]);
  });

  it('joins words with one space, trims, and normalises to NFC', () => {
    expect(checkRegions(one('  경기도    성남시  '))).toEqual([{ area: '경기도 성남시' }]);
    const nfd = '경기도 성남시'.normalize('NFD');
    expect(nfd).not.toBe('경기도 성남시');
    expect(checkRegions(one(nfd, '정자동'.normalize('NFD')))).toEqual([{ area: '경기도 성남시', dong: '정자동' }]);
  });

  it('accepts 16 areas and refuses 17', () => {
    const gu = Array.from({ length: 17 }, (_, i) => ({ area: `서울특별시 구${i}` }));
    expect(checkRegions(gu.slice(0, MAX_REGIONS))).toHaveLength(16);
    expect(problem(() => checkRegions(gu))).toBe('regions:out_of_range');
  });

  it.each([
    ['not a list', '경기도', 'regions:empty'],
    ['an empty list', [], 'regions:empty'],
    ['a string entry', ['경기도'], 'regions:malformed'],
    ['a null entry', [null], 'regions:malformed'],
    ['an unknown key', [{ area: '경기도', city: 'x' }], 'regions:malformed'],
    ['a __proto__ key', [JSON.parse('{"area":"경기도","__proto__":{"x":1}}')], 'regions:malformed'],
    ['no area', [{ dong: '역삼동' }], 'regions:empty'],
    ['a blank area', [{ area: '  ' }], 'regions:empty'],
    ['a line break', [{ area: '경기도\n성남시' }], 'regions:control_characters'],
    ['a tab', [{ area: '경기도\t성남시' }], 'regions:control_characters'],
    ['five words', [{ area: '경기도 성남시 분당구 정자동 1' }], 'regions:out_of_range'],
    ['a parenthesis', [{ area: '경기도 성남시(분당)' }], 'regions:malformed'],
    ['a comma', [{ area: '경기도 성남시,분당구' }], 'regions:malformed'],
    ['a retired si/do name', [{ area: '전라북도 전주시' }], 'regions:unknown_region'],
    ['an old Gangwon name', [{ area: '강원도' }], 'regions:unknown_region'],
    ['a short si/do name', [{ area: '서울 강남구' }], 'regions:unknown_region'],
    ['SQL-shaped text', [{ area: "경기도' OR 1=1 --" }], 'regions:unknown_region'],
    ['an area over 64 bytes', [{ area: `경기도 ${'가'.repeat(19)}` }], 'regions:too_long'],
    ['a dong with one word', [{ area: '경기도', dong: '정자동' }], 'regions:malformed'],
    ['a blank dong', [{ area: '경기도 성남시', dong: ' ' }], 'regions:empty'],
    ['a dong with a space', [{ area: '경기도 성남시', dong: '정자 동' }], 'regions:malformed'],
    ['a dong with a parenthesis', [{ area: '경기도 성남시', dong: '정자동)' }], 'regions:malformed'],
    ['a dong over 64 bytes', [{ area: '경기도 성남시', dong: '가'.repeat(22) }], 'regions:too_long'],
    ['a complex on a one-word area', [{ area: '경기도', complex: '가상아파트' }], 'regions:malformed'],
    ['a complex without its dong in a dong area', [{ area: '경기도 가상시', complex: '가상아파트' }], 'regions:malformed'],
    ['a blank complex', [{ area: '경기도 가상시', dong: '가상동', complex: '  ' }], 'regions:empty'],
    ['a complex with a comma', [{ area: '경기도 가상시', dong: '가상동', complex: '가상, 아파트' }], 'regions:malformed'],
    ['a complex with an open parenthesis', [{ area: '경기도 가상시', dong: '가상동', complex: '가상마을(2단지' }], 'regions:malformed'],
    ['a complex with a stray close parenthesis', [{ area: '경기도 가상시', dong: '가상동', complex: '가상)마을(' }], 'regions:malformed'],
    ['a complex over 64 bytes without spaces', [{ area: '경기도 가상시', dong: '가상동', complex: '가 '.repeat(22) }], 'regions:too_long'],
    ['a complex with a line break', [{ area: '경기도 가상시', dong: '가상동', complex: '가상\n아파트' }], 'regions:control_characters'],
    ['a building without a complex', [{ area: '경기도 가상시', dong: '가상동', building: '101동' }], 'regions:malformed'],
    ['a building with a space', [{ area: '경기도 가상시', dong: '가상동', complex: '가상', building: '910 동' }], 'regions:malformed'],
    ['a building with a comma', [{ area: '경기도 가상시', dong: '가상동', complex: '가상', building: '101동,' }], 'regions:malformed'],
    ['a building over 32 bytes', [{ area: '경기도 가상시', dong: '가상동', complex: '가상', building: '가'.repeat(11) }], 'regions:too_long'],
    ['a blank building', [{ area: '경기도 가상시', dong: '가상동', complex: '가상', building: '' }], 'regions:empty'],
    ['complex in only some', [{ area: '경기도 가상시', dong: '가상동', complex: '가상' }, { area: '경기도 성남시' }], 'regions:mixed'],
    ['building in only some', [{ area: '경기도 가상시', dong: '가상동', complex: '가상', building: '1동' }, { area: '경기도 성남시', dong: '가상동', complex: '가상' }], 'regions:mixed'],
    ['the same complex spaced differently', [{ area: '경기도 가상시', dong: '가상동', complex: '가상마을아파트' }, { area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트' }], 'regions:duplicate'],
    ['mixed word counts', [{ area: '경기도' }, { area: '서울특별시 강남구' }], 'regions:mixed'],
    ['dong in only some', [{ area: '경기도 성남시', dong: '정자동' }, { area: '서울특별시 강남구' }], 'regions:mixed'],
    ['a duplicate', [{ area: '경기도 성남시' }, { area: ' 경기도  성남시' }], 'regions:duplicate'],
    ['a duplicate in another normal form', [{ area: '경기도' }, { area: '경기도'.normalize('NFD') }], 'regions:duplicate'],
  ])('refuses %s', (_label, raw, expected) => {
    expect(problem(() => checkRegions(raw))).toBe(expected);
  });

  it('accepts a complex (with or without a dong) and a building in it', () => {
    expect(checkRegions([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을  아파트', building: '101동' }]))
      .toEqual([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '101동' }]);
    expect(checkRegions([{ area: '경기도 가상군 가상읍', complex: '가상아파트' }])).toEqual([{ area: '경기도 가상군 가상읍', complex: '가상아파트' }]);
    expect(checkRegions([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을(2단지)' }])).toEqual([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을(2단지)' }]);
    // 64 bytes once spaces go: 21 Hangul + 1 ASCII.
    expect(checkRegions([{ area: '경기도 가상시', dong: '가상동', complex: `${'가 '.repeat(21)}A` }])[0]!.complex).toBeDefined();
    expect(checkRegions([{ area: '경기도 가상시', dong: '가상동', complex: '가상', building: '가'.repeat(10) + 'AB' }])[0]!.building).toHaveLength(12);
  });

  it('keeps wildcard and markup characters as plain text: they are names that match nothing', () => {
    expect(checkRegions(one('경기도 %_\\<b>'))).toEqual([{ area: '경기도 %_\\<b>' }]);
  });
});

describe('buildInputs', () => {
  it('gives each circuit exactly its fields', () => {
    expect(buildInputs('mdl_kr_ownership', { scope: 's', birthTo: 'x' })).toEqual({ scope: 's' });
    expect(buildInputs('mdl_kr_age', { scope: 's', birthTo: '20071208' })).toEqual({ scope: 's', birthTo: '20071208' });
    expect(buildInputs('mdl_kr_age', { scope: 's', birthFrom: '19850301', birthTo: '19860228' })).toEqual({ scope: 's', birthFrom: '19850301', birthTo: '19860228' });
    expect(() => buildInputs('mdl_kr_age', { scope: 's' })).toThrow(InputError);
    expect(buildInputs('mdl_kr_region', { scope: 's', regions: [{ area: '경기도' }] })).toEqual({ scope: 's', regions: [{ area: '경기도' }] });
    expect(() => buildInputs('mdl_kr_region', { scope: 's' })).toThrow(InputError);
  });
  it.each(['coinbase_attestation', 'toString', '__proto__', ''])('refuses circuit %j by name', (id) => {
    expect(() => buildInputs(id as never, { scope: 's' })).toThrow(/Unknown circuit .* Known: mdl_kr_ownership, mdl_kr_age, mdl_kr_region\./);
    expect(() => lookupCircuit(id)).toThrow(/Unknown circuit/);
  });
});

describe('compactComplex and regionLabel', () => {
  it('drops every space and tab and normalises to NFC', () => {
    expect(compactComplex(' 가상마을 \t아파트 ')).toBe('가상마을아파트');
    expect(compactComplex('가상마을아파트'.normalize('NFD'))).toBe('가상마을아파트');
  });
  it('reads parts in address order', () => {
    expect(regionLabel({ area: '경기도 가상시', dong: '가상동', complex: '가상마을아파트', building: '101동' })).toBe('경기도 가상시 가상동 가상마을아파트 101동');
    expect(regionLabel({ area: '경기도' })).toBe('경기도');
  });
});
