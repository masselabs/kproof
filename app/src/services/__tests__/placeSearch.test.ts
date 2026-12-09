/**
 * The 증명 tab's address search against the build's server, with fetch stood in.
 *
 * EDGE-CASE MATRIX → coverage
 *   contract  → the build's server origin and the page are in the URL; the typed word is the only content
 *   boundary  → si/gun/gu retry happens only at that depth, only for a word ending in 시/군/구, only once
 *   failure   → each refusal maps to its own code (E3005-E3008), anything else E3009
 *   unknown   → an environment the SDK has no network for is refused by name
 *   UTF-8     → Korean words are percent-encoded
 *   N/A authz / large input: the server caps the word (60 chars) and rate-limits; covered server-side
 */
import {searchPage, searchPlaces} from '../placeSearch';
import {AppError} from '../../errors';

type Answer = {status: number; body: unknown};
function fakeFetch(answers: Answer[]) {
  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    const a = answers.shift();
    if (!a) throw new Error('no more answers');
    return {ok: a.status === 200, status: a.status, json: async () => a.body};
  };
  return {urls, fetchImpl};
}
const item = {roadAddress: '경기도 가상시 가상로 1 (가상동)', sido: '경기도', sigungu: '가상시', eupmyeondong: '가상동', reference: ' (가상동)', buildingList: '', isApartment: false};
const ok = (total = 1): Answer => ({status: 200, body: {total, page: 1, items: [item]}});
const refused = (reason: string): Answer => ({status: 400, body: {error: 'x', reason}});

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof AppError ? err.code : 'other';
  }
  return 'none';
}

describe('searchPlaces', () => {
  it('asks the build server, encodes the word, and returns the page', async () => {
    const f = fakeFetch([ok(31)]);
    const page = await searchPlaces({environment: 'staging', fetchImpl: f.fetchImpl}, ' 가상 마을 ', 'complex');
    expect(f.urls).toEqual(['https://stg-api.koreanproof.com/api/address/search?q=%EA%B0%80%EC%83%81%20%EB%A7%88%EC%9D%84&page=1']);
    expect(page).toEqual({word: '가상 마을', total: 31, items: [item]});
  });

  it('at the si/gun/gu depth, a name searched alone is retried once as its office', async () => {
    const f = fakeFetch([refused('too_broad'), ok()]);
    const page = await searchPlaces({environment: 'staging', fetchImpl: f.fetchImpl}, '성남시', 'sigungu');
    expect(page.word).toBe('성남시청');
    expect(f.urls).toHaveLength(2);
    expect(decodeURIComponent(f.urls[1]!)).toContain('q=성남시청');
  });

  it('no retry at other depths, for a word not ending in 시/군/구, or after the retry is refused too', async () => {
    let f = fakeFetch([refused('too_broad')]);
    expect(await codeOf(searchPlaces({environment: 'staging', fetchImpl: f.fetchImpl}, '성남시', 'complex'))).toBe('E3005');
    expect(f.urls).toHaveLength(1);
    f = fakeFetch([refused('too_broad')]);
    expect(await codeOf(searchPlaces({environment: 'staging', fetchImpl: f.fetchImpl}, '경기도', 'sigungu'))).toBe('E3005');
    expect(f.urls).toHaveLength(1);
    f = fakeFetch([refused('too_broad'), refused('too_broad')]);
    expect(await codeOf(searchPlaces({environment: 'staging', fetchImpl: f.fetchImpl}, '성남시', 'sigungu'))).toBe('E3005');
    expect(f.urls).toHaveLength(2);
  });

  it.each([
    ['too_broad', refused('too_broad'), 'E3005'],
    ['too_many', refused('too_many'), 'E3006'],
    ['keyword', refused('keyword'), 'E3007'],
    ['a 400 without a reason', {status: 400, body: {}}, 'E3007'],
    ['rate limited', {status: 429, body: {}}, 'E3008'],
    ['a server failure', {status: 502, body: {}}, 'E3009'],
    ['an answer without items', {status: 200, body: {total: 1}}, 'E3009'],
  ] as const)('%s -> %s', async (_label, answer, code) => {
    const f = fakeFetch([answer]);
    expect(await codeOf(searchPlaces({environment: 'staging', fetchImpl: f.fetchImpl}, '가상동', 'eupmyeondong'))).toBe(code);
  });

  it('a network error is E3009', async () => {
    const fetchImpl = async () => {
      throw new TypeError('Network request failed');
    };
    expect(await codeOf(searchPlaces({environment: 'staging', fetchImpl}, '가상동', 'eupmyeondong'))).toBe('E3009');
  });

  it('refuses an environment the SDK has no network for, by name', async () => {
    const f = fakeFetch([ok()]);
    await expect(searchPlaces({environment: 'prod', fetchImpl: f.fetchImpl}, '가상동', 'complex')).rejects.toThrow(/no network for environment 'prod'/);
    expect(f.urls).toHaveLength(0);
  });
});

describe('searchPage', () => {
  it('asks for the page of the word the server answered for', async () => {
    const f = fakeFetch([ok(40)]);
    const page = await searchPage({environment: 'staging', fetchImpl: f.fetchImpl}, '성남시청', 3);
    expect(decodeURIComponent(f.urls[0]!)).toBe('https://stg-api.koreanproof.com/api/address/search?q=성남시청&page=3');
    expect(page.total).toBe(40);
  });
});
