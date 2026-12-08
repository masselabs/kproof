import { describe, expect, it } from 'vitest';
import { buildInputs, InputError } from '@kproof/sdk';
import { parseRegionLines, regionLine } from '../regionLines';

describe('the region field', () => {
  it('reads one area per line and "area / dong", dropping blank lines', () => {
    expect(parseRegionLines('경기도\n\n  \n서울특별시\r\n')).toEqual([{ area: '경기도' }, { area: '서울특별시' }]);
    expect(parseRegionLines('경기도 성남시 / 정자동')).toEqual([{ area: '경기도 성남시 ', dong: ' 정자동' }]);
  });

  it('hands the SDK what was typed; the SDK trims and decides', () => {
    expect(buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 성남시 / 정자동\n서울특별시 강남구 / 역삼동') })).toEqual({
      scope: 's',
      regions: [{ area: '경기도 성남시', dong: '정자동' }, { area: '서울특별시 강남구', dong: '역삼동' }],
    });
    expect(() => buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('') })).toThrow(InputError);
    expect(() => buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 / 정자동') })).toThrow(InputError);
    // A third part is a complex now: "정자" as a dong and "동" as a complex is a valid shape.
    expect(buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 성남시 / 정자 / 동') }).regions).toEqual([{ area: '경기도 성남시', dong: '정자', complex: '동' }]);
    expect(() => buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 성남시 / 정자동 / 가상 / 101동 / 1001호') })).toThrow(InputError);
  });

  it('reads complex and building, and an empty dong for an eup/myeon complex', () => {
    expect(buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 가상시 / 가상동 / 가상마을 아파트 / 101동') }).regions)
      .toEqual([{ area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '101동' }]);
    expect(buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 가상군 가상읍 / / 가상아파트') }).regions)
      .toEqual([{ area: '경기도 가상군 가상읍', complex: '가상아파트' }]);
    expect(() => buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 가상시 / 가상동 / / 101동') })).toThrow(InputError);
  });

  it('writes a line back the way it reads', () => {
    for (const r of [{ area: '경기도' }, { area: '경기도 가상시', dong: '가상동' }, { area: '경기도 가상군 가상읍', complex: '가상아파트' }, { area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '101동' }]) {
      expect(buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines(regionLine(r)) }).regions).toEqual([r]);
    }
  });
});
