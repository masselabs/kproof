import { describe, expect, it, vi } from 'vitest';
import { buildInputs } from '../requests';
import { DEPTHS, MAX_PAGE, PAGES_PER_TURN, complexesWithoutBuildings, readPlacesUntil, roadSearches, lookupDepth, pageCount, pageNumbers, placeOptions, regionAtDepth, searchAddresses, searchAtDepth, SEARCH_REFUSAL_TEXT, PLACE_TEXT, type SearchItem } from '../address';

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

describe('searchAtDepth: a si/gun/gu name alone retried as its office', () => {
  const answer = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body });
  const tooBroad = answer(400, { reason: 'too_broad' });
  const found = answer(200, { total: 1, items: [] });

  it('at the si/gun/gu depth "성남시" refused as too broad is searched as "성남시청", and that word is kept', async () => {
    const asked: string[] = [];
    const fetchFn = async (url: string) => (asked.push(new URL(url).searchParams.get('q')!), asked.length === 1 ? tooBroad : found);
    await expect(searchAtDepth('https://api.test', ' 성남시 ', 'sigungu', fetchFn)).resolves.toMatchObject({ word: '성남시청', total: 1 });
    expect(asked).toEqual(['성남시', '성남시청']);
  });

  it.each([
    ['another depth', 'eupmyeondong', '성남시'],
    ['a word not ending in 시/군/구', 'sigungu', '경기도'],
  ] as const)('no retry for %s: the refusal reaches the caller', async (_name, depth, word) => {
    const asked: string[] = [];
    const fetchFn = async (url: string) => (asked.push(new URL(url).searchParams.get('q')!), tooBroad);
    await expect(searchAtDepth('https://api.test', word, depth, fetchFn)).rejects.toMatchObject({ refusal: 'too_broad' });
    expect(asked).toEqual([word]);
  });

  it('every refusal has a title and a body in both languages, and they differ', () => {
    for (const refusal of ['too_broad', 'too_many', 'keyword', 'rate_limited', 'failed'] as const) {
      for (const lang of ['ko', 'en'] as const) {
        expect(SEARCH_REFUSAL_TEXT[lang][refusal].title.trim()).not.toBe('');
        expect(SEARCH_REFUSAL_TEXT[lang][refusal].body.trim()).not.toBe('');
      }
      expect(SEARCH_REFUSAL_TEXT.en[refusal].title).not.toBe(SEARCH_REFUSAL_TEXT.ko[refusal].title);
    }
  });
});

describe('PLACE_TEXT: the place picker\'s words, one table for the demo and the app', () => {
  it('both languages fill every key, and every depth has a name', () => {
    expect(Object.keys(PLACE_TEXT.en).sort()).toEqual(Object.keys(PLACE_TEXT.ko).sort());
    for (const lang of ['ko', 'en'] as const) {
      for (const d of DEPTHS) expect(PLACE_TEXT[lang].depths[d].trim()).not.toBe('');
      expect(PLACE_TEXT[lang].help.map((p) => p.text).join('').trim()).not.toBe('');
      expect(PLACE_TEXT[lang].help.some((p) => p.bold)).toBe(true);
    }
  });

  it('the left-out complexes name three and count the rest; the count line formats the total', () => {
    expect(PLACE_TEXT.ko.noBuildings(['가', '나'])).toBe("동 목록이 없는 단지 2곳은 뺐습니다(가, 나). 이런 단지는 '아파트 단지' 범위로 고르세요.");
    expect(PLACE_TEXT.ko.noBuildings(['가', '나', '다', '라', '마'])).toContain('(가, 나, 다 외 2곳)');
    expect(PLACE_TEXT.en.noBuildings(['a', 'b', 'c', 'd'])).toContain('(a, b, c and 1 more)');
    expect(PLACE_TEXT.ko.resultsCount(3898, 17)).toBe('주소 3,898건에서 고를 곳 17곳');
    expect(PLACE_TEXT.ko.searchNone(PLACE_TEXT.ko.depths.complex)).toBe('이 검색 결과에는 아파트 단지 단위로 고를 곳이 없습니다.');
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

  describe('the building depth: only buildings an ID address can carry', () => {
    const villa = (name: string, buildingList: string, road = `경기도 가상시 가상로 7 (가상동, ${name})`): SearchItem =>
      ({ ...dongArea, roadAddress: road, reference: ` (가상동, ${name})`, buildingList });

    it('a complex with no building listed is left out at the building depth, kept at the complex depth, and named', () => {
      const results = [villa('가상빌', ''), dongArea];
      expect(placeOptions(results, 'building').map((o) => o.label)).toEqual(['경기도 가상시 가상동 가상마을 아파트']);
      expect(placeOptions(results, 'complex').map((o) => o.label)).toEqual(['경기도 가상시 가상동 가상빌', '경기도 가상시 가상동 가상마을 아파트']);
      expect(complexesWithoutBuildings(results)).toEqual(['경기도 가상시 가상동 가상빌']);
    });

    it('names that could never be the first word of an ID address are dropped: spaces, brackets, over 32 bytes, empty', () => {
      const long = '가'.repeat(10) + '동'; // 33 bytes
      const exact = '가'.repeat(9) + '12동'; // 32 bytes
      const [only] = placeOptions([villa('가상빌', `101동, 주민 공동시설, 관리(동), ${long}, ${exact}, ,,101동`)], 'building');
      expect(only!.buildings).toEqual(['101동', exact]);
    });

    it('only names ending in 동: a lone building listed by its own name and facilities are not buildings to pick', () => {
      const [only] = placeOptions([villa('가상빌', '가상빌, 판매시설, A동, B동, 가동, 상가')], 'building');
      expect(only!.buildings).toEqual(['A동', 'B동', '가동']);
      const results = [villa('가상빌', '가상빌')];
      expect(placeOptions(results, 'building')).toEqual([]);
      expect(complexesWithoutBuildings(results)).toEqual(['경기도 가상시 가상동 가상빌']);
    });

    it('a complex whose only names are unprovable counts as having none', () => {
      const results = [villa('가상빌', '주민 공동시설, ' + '가'.repeat(10) + '동')];
      expect(placeOptions(results, 'building')).toEqual([]);
      expect(complexesWithoutBuildings(results)).toEqual(['경기도 가상시 가상동 가상빌']);
    });

    it('the same complex listed with and without buildings (two entrances) is pickable, not named as lacking', () => {
      const results = [villa('가상빌', ''), villa('가상빌', '1동', '경기도 가상시 가상로 9 (가상동, 가상빌)')];
      expect(placeOptions(results, 'building').map((o) => o.buildings)).toEqual([['1동']]);
      expect(complexesWithoutBuildings(results)).toEqual([]);
    });

    it('non-complex results and an empty list name nothing', () => {
      expect(complexesWithoutBuildings([])).toEqual([]);
      expect(complexesWithoutBuildings([other('경기도 가상시 가상로 1 (가상동)')])).toEqual([]);
    });
  });
});

describe('roadSearches: the same road, for a complex registered under two spellings', () => {
  const at = (road: string, name: string, sigungu = '안산시 상록구'): SearchItem => ({
    ...dongArea, sigungu, eupmyeondong: '본오동', roadAddress: `경기도 ${sigungu} ${road} (본오동, ${name})`, reference: ` (본오동, ${name})`,
  });

  it('names each complex road once, with its si/gun/gu word, in order', () => {
    const items = [at('본오로2길 12', '휴번빌2차'), at('본오로2길 10', '휴먼빌2차'), at('가상로 5-1', '가상빌')];
    expect(roadSearches(items)).toEqual([
      { road: '본오로2길', query: '상록구 본오로2길' },
      { road: '가상로', query: '상록구 가상로' },
    ]);
  });

  it('skips results that are not complexes, and addresses without a road and number', () => {
    const plain = { ...at('본오로2길 3', '-'), reference: ' (본오동)' };
    expect(roadSearches([plain, { ...at('본오로2길 12', '휴번빌2차'), roadAddress: '경기도 안산시 상록구 본오동 (본오동, 휴번빌2차)' }])).toEqual([]);
  });

  it('stops at max', () => {
    const items = [1, 2, 3, 4].map((n) => at(`가상${n}로 1`, `가상${n}빌`));
    expect(roadSearches(items).map((r) => r.road)).toEqual(['가상1로', '가상2로', '가상3로']);
    expect(roadSearches(items, 1)).toHaveLength(1);
  });

  it('nothing for no results', () => {
    expect(roadSearches([])).toEqual([]);
  });
});

describe('readPlacesUntil: a page of places, not a page of addresses', () => {
  const complexNo = (n: number): SearchItem => ({ ...dongArea, roadAddress: `경기도 가상시 가상로 ${n} (가상동, 가상${n}단지)`, reference: ` (가상동, 가상${n}단지)` });
  const pages = (byPage: Record<number, SearchItem[]>, total: number) => {
    const asked: number[] = [];
    return { asked, fetchPage: async (page: number) => (asked.push(page), { total, items: byPage[page] ?? [] }) };
  };

  it('reads on until more than the wanted places are found', async () => {
    const p = pages({ 2: [complexNo(1)], 3: [complexNo(2), complexNo(3)] }, 1000);
    const out = await readPlacesUntil({ items: [complexNo(0)], total: 1000, loaded: 1 }, 'complex', 2, p.fetchPage);
    expect(p.asked).toEqual([2, 3]);
    expect(out.loaded).toBe(3);
    expect(out.items).toHaveLength(4);
  });

  it('reads nothing when it already has more than wanted', async () => {
    const p = pages({}, 1000);
    const read = { items: [complexNo(1), complexNo(2)], total: 1000, loaded: 1 };
    expect(await readPlacesUntil(read, 'complex', 1, p.fetchPage)).toEqual(read);
    expect(p.asked).toEqual([]);
  });

  it('stops at the last page of addresses', async () => {
    const p = pages({ 2: [complexNo(1)] }, 150);
    const out = await readPlacesUntil({ items: [], total: 150, loaded: 1 }, 'complex', 10, p.fetchPage);
    expect(p.asked).toEqual([2]);
    expect(out.loaded).toBe(2);
  });

  it(`reads at most ${PAGES_PER_TURN} pages in one turn even when no place comes`, async () => {
    const p = pages({}, 10000);
    const out = await readPlacesUntil({ items: [], total: 10000, loaded: 1 }, 'complex', 10, p.fetchPage);
    expect(p.asked).toEqual([2, 3, 4, 5, 6]);
    expect(out.loaded).toBe(6);
  });

  it('a failing page read reaches the caller; nothing is half-applied', async () => {
    const read = { items: [], total: 1000, loaded: 1 };
    await expect(readPlacesUntil(read, 'complex', 10, async () => { throw new Error('down'); })).rejects.toThrow('down');
    expect(read).toEqual({ items: [], total: 1000, loaded: 1 });
  });
});

describe('paging', () => {
  it('counts pages of a hundred (what the server asks for), at least one, at most what the server serves', () => {
    expect(pageCount(0)).toBe(1);
    expect(pageCount(100)).toBe(1);
    expect(pageCount(101)).toBe(2);
    expect(pageCount(9000)).toBe(MAX_PAGE);
  });
  it('shows ten numbers around the current page, inside the range', () => {
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(1, 50)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(pageNumbers(12, 50)).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(pageNumbers(50, 50)).toEqual([41, 42, 43, 44, 45, 46, 47, 48, 49, 50]);
  });
});
