import { describe, expect, it } from 'vitest';
import { InputError, MAX_REGIONS, compactComplex, regionLabel, MAX_TEXT_LENGTH, SI_DO, buildInputs, checkRegions, checkText } from '../requests';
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
    const conditions = [{ kind: 'range', digits: 'MMDD', from: '0130', to: '0130', group: 0 }];
    expect(buildInputs('mdl_kr_ownership', { scope: 's', label: 'x', conditions })).toEqual({ scope: 's' });
    expect(buildInputs('mdl_kr_age', { scope: 's', label: ' 1월 30일생 ', conditions })).toEqual({ scope: 's', label: '1월 30일생', conditions });
    // The label is required for an age request, and so are the conditions.
    expect(problem(() => buildInputs('mdl_kr_age', { scope: 's', conditions }))).toBe('label:empty');
    expect(problem(() => buildInputs('mdl_kr_age', { scope: 's', label: 'x' }))).toBe('conditions:empty');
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
