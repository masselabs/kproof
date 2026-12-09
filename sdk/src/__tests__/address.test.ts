import { describe, expect, it } from 'vitest';
import { complexFromAddress, type FoundAddress } from '../address';
import { InputError } from '../requests';
import { regionEntryHash } from '../verify';

// Shapes of real search results (2026-12-08), names replaced with made-up ones.
const dongArea: FoundAddress = {
  sido: '경기도', sigungu: '가상시', eupmyeondong: '가상동',
  reference: ' (가상동, 가상마을 아파트)', buildingList: '101동, 103동, 102동, 상가동',
};
const guCity: FoundAddress = {
  sido: '경기도', sigungu: '성남시 분당구', eupmyeondong: '가상동',
  reference: ' (가상동, 가상파크)', buildingList: '610동,상가동,604동',
};
const eupArea: FoundAddress = {
  sido: '경기도', sigungu: '가상군', eupmyeondong: '가상읍',
  reference: ' (가상아파트)', buildingList: '101동, 104동, 지하실/아파트, 상가',
};

const problem = (fn: () => unknown) => {
  try { fn(); } catch (e) { return e instanceof InputError ? `${e.field}:${e.problem}` : 'other'; }
  return 'none';
};

describe('complexFromAddress', () => {
  it('a dong area: the dong from the reference, the complex its last item', () => {
    expect(complexFromAddress(dongArea)).toEqual({
      region: { area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트' },
      buildings: ['101동', '103동', '102동', '상가동'],
    });
  });

  it('a city with an administrative gu keeps the gu in the area; commas without spaces still split', () => {
    expect(complexFromAddress(guCity)).toEqual({
      region: { area: '경기도 성남시 분당구', dong: '가상동', complex: '가상파크' },
      buildings: ['610동', '상가동', '604동'],
    });
  });

  it('an eup/myeon goes into the area and the entry names no dong; names with a slash or space, or not ending in 동, are dropped', () => {
    expect(complexFromAddress(eupArea)).toEqual({
      region: { area: '경기도 가상군 가상읍', complex: '가상아파트' },
      buildings: ['101동', '104동'],
    });
  });

  it('a complex holding parentheses stays one item', () => {
    const r = complexFromAddress({ ...dongArea, reference: ' (가상동, 가상마을(2단지))' });
    expect(r.region.complex).toBe('가상마을(2단지)');
  });

  it('the entry it makes equals the one a hand-typed, unspaced name makes', () => {
    const typed = { area: '경기도 가상시', dong: '가상동', complex: '가상마을아파트', building: '101동' };
    const found = { ...complexFromAddress(dongArea).region, building: '101동' };
    expect(regionEntryHash(found)).toEqual(regionEntryHash(typed));
  });

  it.each([
    ['a building that is not a complex (only the dong)', { ...dongArea, reference: ' (가상동)' }],
    ['no reference at all', { ...dongArea, reference: '' }],
    ['a reference without parentheses', { ...dongArea, reference: '가상동, 가상마을 아파트' }],
    ['a reference whose dong differs from the result', { ...dongArea, reference: ' (다른동, 가상마을 아파트)' }],
    ['an eup reference with a dong in it', { ...eupArea, reference: ' (가상리, 가상아파트)' }],
    ['a complex with a stray parenthesis', { ...dongArea, reference: ' (가상동, 가상마을)아파트)' }],
  ])('refuses %s', (_label, found) => {
    expect(problem(() => complexFromAddress(found))).toBe('regions:malformed');
  });

  it('refuses a result whose si/do is not a current one', () => {
    expect(problem(() => complexFromAddress({ ...dongArea, sido: '경기' }))).toBe('regions:unknown_region');
  });
});
