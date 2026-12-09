import { describe, expect, it, vi } from 'vitest';
import { buildInputs } from '../requests';
import { DEPTHS, MAX_PAGE, lookupDepth, pageCount, pageNumbers, placeOptions, regionAtDepth, searchAddresses, type SearchItem } from '../address';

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
  it('encodes the keyword and refuses an error or a body without items', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ total: 31, items: [dongArea] }) });
    expect(await searchAddresses('https://api', '가상 마을&x=1', fetchFn)).toEqual({ total: 31, items: [dongArea] });
    expect(fetchFn).toHaveBeenCalledWith('https://api/api/address/search?q=%EA%B0%80%EC%83%81%20%EB%A7%88%EC%9D%84%26x%3D1&page=1');
    await searchAddresses('https://api', '가상', fetchFn, 3);
    expect(fetchFn).toHaveBeenLastCalledWith('https://api/api/address/search?q=%EA%B0%80%EC%83%81&page=3');
    await expect(searchAddresses('https://api', 'q', vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }))).rejects.toMatchObject({ refusal: 'rate_limited' });
    for (const reason of ['too_broad', 'too_many', 'keyword'] as const) {
      await expect(searchAddresses('https://api', '성남시', vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'x', reason }) }))).rejects.toMatchObject({ refusal: reason });
    }
    // A 400 without a known reason is still the word; anything else is a failure.
    await expect(searchAddresses('https://api', 'q', vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ reason: 'other' }) }))).rejects.toMatchObject({ refusal: 'keyword' });
    await expect(searchAddresses('https://api', 'q', vi.fn().mockResolvedValue({ ok: false, status: 502, json: async () => ({}) }))).rejects.toMatchObject({ refusal: 'failed' });
    await expect(searchAddresses('https://api', 'q', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) }))).rejects.toThrow(/without items/);
  });
});

describe('placeOptions', () => {
  const other = (road: string, extra: Partial<SearchItem> = {}): SearchItem => ({ ...dongArea, roadAddress: road, reference: ' (가상동)', buildingList: '', isApartment: false, ...extra });
  const results: SearchItem[] = [
    dongArea,
    other('경기도 가상시 가상로 1 (가상동)'),
    other('경기도 가상시 가상로 2 (가상동)'),
    other('서울특별시 다른구 가상로 3 (가상동)', { sido: '서울특별시', sigungu: '다른구' }),
    { ...dongArea, roadAddress: '경기도 가상시 가상로 101 (가상동, 가상마을 아파트)', buildingList: '103동, 104동' },
  ];

  it('one row per legal dong; a same-named dong elsewhere stays apart', () => {
    expect(placeOptions(results, 'eupmyeondong').map((o) => o.label)).toEqual(['경기도 가상시 가상동', '서울특별시 다른구 가상동']);
  });

  it('a city with administrative gu is offered whole and by gu', () => {
    const gu: SearchItem = { ...dongArea, sigungu: '가상시 가상구' };
    expect(placeOptions([gu], 'sigungu').map((o) => [o.label, o.region])).toEqual([
      ['경기도 가상시', { area: '경기도 가상시' }],
      ['경기도 가상시 가상구', { area: '경기도 가상시 가상구' }],
    ]);
  });

  it('one row per si/gun/gu and per si/do', () => {
    expect(placeOptions(results, 'sigungu').map((o) => o.label)).toEqual(['경기도 가상시', '서울특별시 다른구']);
    expect(placeOptions(results, 'sido').map((o) => o.label)).toEqual(['경기도', '서울특별시']);
  });

  it('only complexes at the complex depth; a complex at two entrances is one row with all its buildings', () => {
    expect(placeOptions(results, 'complex').map((o) => o.label)).toEqual(['경기도 가상시 가상동 가상마을 아파트']);
    const [complex] = placeOptions(results, 'building');
    expect(complex!.buildings).toEqual(['101동', '102동', '상가동', '103동', '104동']);
  });

  it('no complex in the results gives no row at the complex depth', () => {
    expect(placeOptions([other('경기도 가상시 가상로 1 (가상동)')], 'complex')).toEqual([]);
  });
});

describe('paging', () => {
  it('counts pages of ten, at least one, at most what the server serves', () => {
    expect(pageCount(0)).toBe(1);
    expect(pageCount(10)).toBe(1);
    expect(pageCount(11)).toBe(2);
    expect(pageCount(9000)).toBe(MAX_PAGE);
  });
  it('shows ten numbers around the current page, inside the range', () => {
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(1, 50)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(pageNumbers(12, 50)).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(pageNumbers(50, 50)).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  });
});
