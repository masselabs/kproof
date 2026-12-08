import { describe, expect, it } from 'vitest';
import { buildInputs, InputError } from '@kproof/sdk';
import { parseRegionLines } from '../regionLines';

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
    expect(() => buildInputs('mdl_kr_region', { scope: 's', regions: parseRegionLines('경기도 성남시 / 정자 / 동') })).toThrow(InputError);
  });
});
