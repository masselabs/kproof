import { describe, expect, it, vi } from 'vitest';
import { buildInputs } from '@kproof/sdk';
import { DEPTHS, lookupDepth, regionAtDepth, searchAddresses, searchAvailable, type SearchItem } from '../addressSearch';

// Shapes of real search results, names made up.
const dongArea: SearchItem = {
  roadAddress: '경기도 가상시 가상로 100 (가상동, 가상마을 아파트)', isApartment: true,
  sido: '경기도', sigungu: '가상시', eupmyeondong: '가상동',
  reference: ' (가상동, 가상마을 아파트)', buildingList: '101동, 102동, 상가동',
};
const eupArea: SearchItem = {
  roadAddress: '경기도 가상군 가상읍 가상로 5 (가상아파트)', isApartment: true,
  sido: '경기도', sigungu: '가상군', eupmyeondong: '가상읍', reference: ' (가상아파트)', buildingList: '1동,2동',
};
const guCity: SearchItem = { ...dongArea, sigungu: '성남시  분당구' };

describe('regionAtDepth', () => {
  it('makes each depth from a dong-area complex, and every one passes the SDK', () => {
    const made = {
      sido: { area: '경기도' },
      sigungu: { area: '경기도 가상시' },
      eupmyeondong: { area: '경기도 가상시', dong: '가상동' },
      complex: { area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트' },
      building: { area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '102동' },
    };
    for (const depth of DEPTHS) {
      const r = regionAtDepth(dongArea, depth, '102동');
      expect(r).toEqual(made[depth]);
      expect(buildInputs('mdl_kr_region', { scope: 's', regions: [r] }).regions).toEqual([r]);
    }
  });

  it('puts an eup/myeon among the area words and names no dong', () => {
    expect(regionAtDepth(eupArea, 'eupmyeondong')).toEqual({ area: '경기도 가상군 가상읍' });
    expect(regionAtDepth(eupArea, 'building', '2동')).toEqual({ area: '경기도 가상군 가상읍', complex: '가상아파트', building: '2동' });
  });

  it('keeps a city with an administrative gu as two words', () => {
    expect(regionAtDepth(guCity, 'sigungu')).toEqual({ area: '경기도 성남시 분당구' });
  });

  it('refuses a building the search did not list, and a complex from a non-complex result', () => {
    expect(() => regionAtDepth(dongArea, 'building', '103동')).toThrow(/not a building/);
    expect(() => regionAtDepth(dongArea, 'building')).toThrow(/not a building/);
    expect(() => regionAtDepth({ ...dongArea, reference: ' (가상동)' }, 'complex')).toThrow(/apartment complex/);
  });

  it('refuses an unknown depth by name', () => {
    expect(() => lookupDepth('ho')).toThrow(/Unknown depth 'ho'/);
  });
});

describe('server calls', () => {
  it('search is offered only when /health lists the module as enabled', async () => {
    const answer = (body: unknown, ok = true) => vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: async () => body });
    expect(await searchAvailable('https://api', answer({ modules: { address: 'enabled' } }))).toBe(true);
    expect(await searchAvailable('https://api', answer({ modules: { address: 'disabled' } }))).toBe(false);
    expect(await searchAvailable('https://api', answer({ modules: {} }))).toBe(false);
    expect(await searchAvailable('https://api', answer({}, false))).toBe(false);
    expect(await searchAvailable('https://api', vi.fn().mockRejectedValue(new Error('down')))).toBe(false);
  });

  it('encodes the keyword and refuses an error or a body without items', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [dongArea] }) });
    expect(await searchAddresses('https://api', '가상 마을&x=1', fetchFn)).toEqual([dongArea]);
    expect(fetchFn).toHaveBeenCalledWith('https://api/api/address/search?q=%EA%B0%80%EC%83%81%20%EB%A7%88%EC%9D%84%26x%3D1');
    await expect(searchAddresses('https://api', 'q', vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }))).rejects.toThrow(/429/);
    await expect(searchAddresses('https://api', 'q', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }))).rejects.toThrow(/without items/);
  });
});
