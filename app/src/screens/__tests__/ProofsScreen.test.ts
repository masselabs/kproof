/**
 * The 증명 tab's in-app proofs: age presets and picking places by search, with
 * React Native, the server and the in-app request stood in for.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → each age preset makes the request's birth range (birthRangeForAge today); the line under it says who it admits
 *   integrity → a range set by hand (iOS sheet done / Android dialog set) goes into the request exactly; cancel and dismiss change nothing
 *   boundary  → first after last refused in red; same day at both ends allowed; one end open allowed; both open refused; picker bounded 1900-01-01..today
 *   integrity → the in-app request carries exactly the picked places, in order
 *   contract  → a search result becomes a place at the chosen depth; the same place twice is one place
 *   boundary  → 16 places at most (17 si/do offered); add is off at 16
 *   boundary  → at the building depth a building must be picked before add is on
 *   state     → changing the depth empties the places
 *   empty     → no place: the try button is off
 *   failure   → a refused search shows its ErrorModal code (E3005 too broad)
 *   boundary  → ten places a page (the last may hold fewer), filled from further addresses; arrows and a sideways swipe turn them; previous never searches again; at most five address pages per turn; no arrows when one page holds all
 *   boundary  → at the building depth a complex with no building listed is left out and named (three by name, then a count)
 *   flow      → at the complex and building depths the complexes' roads are offered as searches (one complex under two spellings)
 *   privacy   → nothing from the card's address is prefilled or sent; only the typed word reaches the server
 *   N/A authz / large input: no roles here; the server caps the search word
 */
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';

const mockAsks: unknown[] = [];
const mockPlatform = {OS: 'ios'};
const mockAndroidOpen = jest.fn();
const mockUrls: string[] = [];
let mockAnswer: {status: number; body: unknown} = {status: 200, body: {total: 0, page: 1, items: []}};

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  TextInput: 'TextInput',
  Modal: 'Modal',
  // Read when used: the mock module is built before this file's constants.
  Platform: {
    get OS() {
      return mockPlatform.OS;
    },
  },
  Animated: {
    View: 'View',
    Value: class {
      setValue(): void {}
    },
    timing: () => ({start: () => undefined}),
    spring: () => ({start: () => undefined}),
  },
  // The swipe's callbacks are handed through as props, so a test can drive them.
  PanResponder: {create: (c: Record<string, unknown>) => ({panHandlers: {onPanResponderRelease: c.onPanResponderRelease, onMoveShouldSetPanResponder: c.onMoveShouldSetPanResponder}})},
  StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
}));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: 'DateTimePicker',
  DateTimePickerAndroid: {open: (...a: unknown[]) => mockAndroidOpen(...a)},
}));
jest.mock('react-native-svg', () => ({__esModule: true, default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect', SvgXml: 'SvgXml'}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('../../app/deps', () => ({kv: {getItem: async () => null, setItem: async () => undefined}}));
jest.mock('../../app/deepLinks', () => ({handleIncomingUrl: async () => undefined}));
jest.mock('../../services/inAppProof', () => ({
  createInAppRequest: async (_deps: unknown, ask: unknown) => {
    mockAsks.push(ask);
    return {requestId: 'r', deepLink: 'kproof://proof-request?data=x', circuitId: 'mdl_kr_region', inputs: {}};
  },
}));

import {birthRangeForAge} from '@kproof/sdk';
import i18n from '../../i18n';
import {session} from '../../state/session';
import {ProofsScreen} from '../ProofsScreen';

const CARD = {
  type: 'comdl_v1_5' as const,
  importedAt: '2026-12-08T00:00:00.000Z',
  fields: {ci: 'C1', name: '홍길동', birth: '19850615', address: '경기도 가상시 가상로 100, 101동 1001호 (가상동, 가상마을아파트)'},
};
const COMPLEX = {
  roadAddress: '경기도 가상시 가상로 100 (가상동, 가상마을 아파트)',
  sido: '경기도', sigungu: '가상시', eupmyeondong: '가상동',
  reference: ' (가상동, 가상마을 아파트)', buildingList: '101동, 102동', isApartment: true,
};
const PLAIN = {...COMPLEX, roadAddress: '경기도 가상시 가상로 1 (가상동)', reference: ' (가상동)', buildingList: '', isApartment: false};

const isHost = (n: ReactTestInstance, name: string) => (n.type as unknown) === name;
const byId = (root: ReactTestRenderer, id: string) => root.root.findAll((n) => n.props.testID === id && (isHost(n, 'Pressable') || isHost(n, 'TextInput') || isHost(n, 'Text') || isHost(n, 'View')))[0];
const textOf = (node: ReactTestInstance) => node.findAll((n) => isHost(n, 'Text')).map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ');
const places = (root: ReactTestRenderer) => root.root.findAll((n) => n.props.testID === 'proofs-place' && isHost(n, 'View')).map(textOf).map((s) => s.replace(/ (빼기|Remove)$/, ''));

async function press(root: ReactTestRenderer, id: string): Promise<void> {
  const node = byId(root, id);
  if (!node) throw new Error(`nothing with testID ${id}`);
  await act(async () => {
    await node.props.onPress();
  });
}
async function type(root: ReactTestRenderer, text: string): Promise<void> {
  await act(async () => {
    byId(root, 'proofs-search-input')!.props.onChangeText(text);
  });
}
async function render(): Promise<ReactTestRenderer> {
  let root: ReactTestRenderer | undefined;
  await act(async () => {
    root = create(React.createElement(ProofsScreen));
  });
  return root!;
}

beforeAll(() => {
  (global as unknown as {fetch: unknown}).fetch = async (url: string) => {
    mockUrls.push(url);
    return {ok: mockAnswer.status === 200, status: mockAnswer.status, json: async () => mockAnswer.body};
  };
});
beforeEach(async () => {
  mockAsks.length = 0;
  mockUrls.length = 0;
  mockAnswer = {status: 200, body: {total: 2, page: 1, items: [COMPLEX, PLAIN]}};
  session.clearError();
  session.unlocked({v: 1, cards: [CARD]} as never);
  await i18n.changeLanguage('ko');
});

describe('age', () => {
  it.each([
    ['adult', {minAge: 19}],
    ['minor', {maxAge: 18}],
    ['twenties', {minAge: 20, maxAge: 29}],
    ['upTo30s', {maxAge: 39}],
    ['senior', {minAge: 65}],
  ] as const)('the %s preset asks for its birth range and says who it admits', async (key, ages) => {
    const root = await render();
    await press(root, `proofs-age-${key}`);
    expect(byId(root, `proofs-age-${key}`)!.props.accessibilityState).toEqual({selected: true});
    const range = birthRangeForAge(ages, new Date());
    const admits = textOf(byId(root, 'proofs-age-admits')!.parent!);
    for (const end of [range.birthFrom, range.birthTo]) {
      if (end !== undefined) expect(admits).toContain(`${end.slice(0, 4)}.${end.slice(4, 6)}.${end.slice(6, 8)}`);
    }
    await press(root, 'proofs-try-mdl_kr_age');
    expect(mockAsks).toEqual([{circuitId: 'mdl_kr_age', ...range}]);
  });
});

describe('age, set by hand', () => {
  const dots = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;
  const fieldText = (root: ReactTestRenderer, id: string) => textOf(byId(root, id)!);
  const modalOpen = (root: ReactTestRenderer, id: string) =>
    root.root.findAll((n) => isHost(n, 'Modal')).some((m) => m.props.visible === true && m.findAll((c) => c.props.testID === `${id}-picker`).length > 0);
  // Turn the iOS wheel to a day, then press done (or cancel).
  async function pickIos(root: ReactTestRenderer, id: string, date: Date, finish: 'done' | 'cancel' = 'done') {
    await press(root, id);
    expect(modalOpen(root, id)).toBe(true);
    const picker = root.root.findAll((n) => n.props.testID === `${id}-picker` && isHost(n, 'DateTimePicker'))[0]!;
    await act(async () => picker.props.onChange({type: 'set'}, date));
    await press(root, `${id}-${finish}`);
    expect(modalOpen(root, id)).toBe(false);
  }
  afterEach(() => {
    mockPlatform.OS = 'ios';
    mockAndroidOpen.mockReset();
  });

  it('a preset fills both fields; a field it leaves open says no limit', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    const range = birthRangeForAge({minAge: 20, maxAge: 29}, new Date());
    expect(fieldText(root, 'proofs-birth-from')).toContain(dots(range.birthFrom!));
    expect(fieldText(root, 'proofs-birth-to')).toContain(dots(range.birthTo!));
    await press(root, 'proofs-age-adult');
    expect(fieldText(root, 'proofs-birth-from')).toContain('제한 없음');
    expect(byId(root, 'proofs-birth-from-clear')).toBeUndefined();
  });

  it('on iOS a date picked and done sets that end, clears the preset, and goes into the request exactly', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    await pickIos(root, 'proofs-birth-from', new Date(1990, 2, 5));
    await pickIos(root, 'proofs-birth-to', new Date(1999, 11, 31));
    expect(fieldText(root, 'proofs-birth-from')).toContain('1990.03.05');
    for (const key of ['adult', 'twenties']) expect(byId(root, `proofs-age-${key}`)!.props.accessibilityState).toEqual({selected: false});
    expect(textOf(byId(root, 'proofs-age-admits')!.parent!)).toContain('1990.03.05부터 1999.12.31 사이에 태어난 사람');
    await press(root, 'proofs-try-mdl_kr_age');
    expect(mockAsks).toEqual([{circuitId: 'mdl_kr_age', birthFrom: '19900305', birthTo: '19991231'}]);
  });

  it('on iOS cancel leaves the end and the preset as they were', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    const before = fieldText(root, 'proofs-birth-from');
    await pickIos(root, 'proofs-birth-from', new Date(1950, 0, 1), 'cancel');
    expect(fieldText(root, 'proofs-birth-from')).toBe(before);
    expect(byId(root, 'proofs-age-twenties')!.props.accessibilityState).toEqual({selected: true});
  });

  it('on Android the system date dialog opens within 1900-01-01..today; set changes the end, dismissed does not', async () => {
    mockPlatform.OS = 'android';
    const root = await render();
    await press(root, 'proofs-birth-from');
    expect(mockAndroidOpen).toHaveBeenCalledTimes(1);
    const opts = mockAndroidOpen.mock.calls[0]![0] as {mode: string; minimumDate: Date; maximumDate: Date; onChange: (e: {type: string}, d?: Date) => void};
    expect(opts.mode).toBe('date');
    expect(opts.minimumDate).toEqual(new Date(1900, 0, 1));
    expect(opts.maximumDate.getTime()).toBeLessThanOrEqual(Date.now());
    await act(async () => opts.onChange({type: 'dismissed'}, undefined));
    expect(fieldText(root, 'proofs-birth-from')).toContain('제한 없음');
    await act(async () => opts.onChange({type: 'set'}, new Date(1980, 6, 1)));
    expect(fieldText(root, 'proofs-birth-from')).toContain('1980.07.01');
    // No iOS sheet on Android.
    expect(root.root.findAll((n) => isHost(n, 'Modal'))).toHaveLength(0);
  });

  it('a first date after the last is said in red and cannot be asked for', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    await pickIos(root, 'proofs-birth-from', new Date(2005, 0, 1));
    await pickIos(root, 'proofs-birth-to', new Date(2000, 0, 1));
    expect(textOf(byId(root, 'proofs-age-admits')!.parent!)).toContain('시작일이 끝일보다 늦습니다');
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(true);
    // The same day at both ends is one day, and allowed.
    await pickIos(root, 'proofs-birth-to', new Date(2005, 0, 1));
    expect(textOf(byId(root, 'proofs-age-admits')!.parent!)).toContain('2005.01.01부터 2005.01.01 사이에 태어난 사람');
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(false);
  });

  it('clearing an end leaves an open range; clearing both asks for a date and cannot be asked for', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    await press(root, 'proofs-birth-from-clear');
    expect(fieldText(root, 'proofs-birth-from')).toContain('제한 없음');
    expect(textOf(byId(root, 'proofs-age-admits')!.parent!)).toContain('또는 그 전에 태어난 사람');
    await press(root, 'proofs-birth-to-clear');
    expect(textOf(byId(root, 'proofs-age-admits')!.parent!)).toContain('생년월일을 하나 이상 고르세요');
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(true);
    // A preset brings it back.
    await press(root, 'proofs-age-adult');
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(false);
  });
});

describe('region', () => {
  it('nothing is picked at first, nothing is taken from the card, and the try button is off', async () => {
    const root = await render();
    expect(places(root)).toEqual([]);
    expect(byId(root, 'proofs-try-mdl_kr_region')!.props.disabled).toBe(true);
    expect(byId(root, 'proofs-search-input')!.props.value).toBe('');
    expect(mockUrls).toEqual([]);
  });

  it('a search result becomes a place at the chosen depth; only the typed word is sent', async () => {
    const root = await render();
    await press(root, 'proofs-depth-eupmyeondong');
    await type(root, '가상동');
    await press(root, 'proofs-search');
    expect(mockUrls).toEqual(['https://stg-api.koreanproof.com/api/address/search?q=%EA%B0%80%EC%83%81%EB%8F%99&page=1']);
    // Both results are in the same legal dong: one place to add.
    await press(root, 'proofs-add-경기도 가상시 가상동');
    await press(root, 'proofs-add-경기도 가상시 가상동');
    expect(places(root)).toEqual(['경기도 가상시 가상동']);
    await press(root, 'proofs-try-mdl_kr_region');
    expect(mockAsks).toEqual([{circuitId: 'mdl_kr_region', regions: [{area: '경기도 가상시', dong: '가상동'}]}]);
  });

  it('at the building depth a building is picked before the complex can be added', async () => {
    const root = await render();
    await press(root, 'proofs-depth-building');
    await type(root, '가상마을');
    await press(root, 'proofs-search');
    const label = '경기도 가상시 가상동 가상마을 아파트';
    expect(byId(root, `proofs-add-${label}`)!.props.disabled).toBe(true);
    await press(root, `proofs-building-${label}-102동`);
    expect(byId(root, `proofs-add-${label}`)!.props.disabled).toBe(false);
    await press(root, `proofs-add-${label}`);
    await press(root, 'proofs-try-mdl_kr_region');
    expect(mockAsks).toEqual([{circuitId: 'mdl_kr_region', regions: [{area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '102동'}]}]);
  });

  it('changing the depth empties the places', async () => {
    const root = await render();
    await press(root, 'proofs-depth-sido');
    await press(root, 'proofs-sido-경기도');
    expect(places(root)).toEqual(['경기도']);
    await press(root, 'proofs-depth-sigungu');
    expect(places(root)).toEqual([]);
  });

  it('at most 16 places: the 17th si/do is not added', async () => {
    const root = await render();
    await press(root, 'proofs-depth-sido');
    const sido = root.root.findAll((n) => isHost(n, 'Pressable') && typeof n.props.testID === 'string' && n.props.testID.startsWith('proofs-sido-'));
    expect(sido).toHaveLength(17);
    for (const node of sido) {
      await act(async () => {
        node.props.onPress();
      });
    }
    expect(places(root)).toHaveLength(16);
    await press(root, 'proofs-try-mdl_kr_region');
    expect((mockAsks[0] as {regions: unknown[]}).regions).toHaveLength(16);
  });

  describe('results ten places at a time: arrows beside the count, and a sideways swipe', () => {
    // Each complex its own place at the complex depth.
    const complexNo = (n: number) => ({
      ...COMPLEX,
      roadAddress: `경기도 가상시 가상로 ${n} (가상동, 가상${n}단지)`,
      reference: ` (가상동, 가상${n}단지)`,
    });
    const range = (from: number, to: number) => Array.from({length: to - from + 1}, (_, i) => complexNo(from + i));
    // Page n of the search answers these items, out of `total` addresses (a hundred a page).
    const pagesOf = (byPage: Record<number, unknown[]>, total: number) => {
      (global as unknown as {fetch: unknown}).fetch = async (url: string) => {
        mockUrls.push(url);
        const page = Number(new URL(url).searchParams.get('page'));
        return {ok: true, status: 200, json: async () => ({total, page, items: byPage[page] ?? []})};
      };
    };
    afterEach(() => {
      (global as unknown as {fetch: unknown}).fetch = async (url: string) => {
        mockUrls.push(url);
        return {ok: mockAnswer.status === 200, status: mockAnswer.status, json: async () => mockAnswer.body};
      };
    });
    const countLine = (root: ReactTestRenderer) => root.root.findAll((n) => isHost(n, 'Text')).map((n) => n.children.filter((c) => typeof c === 'string').join('')).find((s) => s.startsWith('주소 '));
    const pagesRead = () => mockUrls.map((u) => new URL(u).searchParams.get('page'));
    const firstShown = (root: ReactTestRenderer) => root.root.findAll((n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('proofs-add-') && isHost(n, 'Pressable'))[0]?.props.testID;
    const swipe = async (root: ReactTestRenderer, dx: number, dy = 0) => {
      const list = byId(root, 'proofs-results')!;
      // A move the list does not take (short, or mostly up and down) never reaches release.
      if (!list.props.onMoveShouldSetPanResponder({}, {dx, dy})) return;
      await act(async () => {
        await list.props.onPanResponderRelease({}, {dx, dy});
      });
    };
    async function search(root: ReactTestRenderer, depth = 'complex') {
      await press(root, `proofs-depth-${depth}`);
      await type(root, '가상');
      await press(root, 'proofs-search');
    }

    it('every page holds ten places: the search reads on to fill the first, next shows the rest, previous goes back', async () => {
      pagesOf({1: range(1, 10), 2: range(11, 13)}, 200);
      const root = await render();
      await search(root);
      // Ten places from the first addresses is not yet "more than ten": the second page is read to know.
      expect(pagesRead()).toEqual(['1', '2']);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 13곳 · 1–10번째');
      expect(byId(root, 'proofs-prev')!.props.disabled).toBe(true);
      expect(firstShown(root)).toBe('proofs-add-경기도 가상시 가상동 가상1단지');
      await press(root, 'proofs-next');
      expect(pagesRead()).toEqual(['1', '2']);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 13곳 · 11–13번째');
      expect(firstShown(root)).toBe('proofs-add-경기도 가상시 가상동 가상11단지');
      // All addresses read and all places shown: next is off.
      expect(byId(root, 'proofs-next')!.props.disabled).toBe(true);
      await press(root, 'proofs-prev');
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 13곳 · 1–10번째');
      expect(pagesRead()).toEqual(['1', '2']);
    });

    it('a swipe left turns forward, a swipe right turns back; a short or mostly vertical move does nothing', async () => {
      pagesOf({1: range(1, 10), 2: range(11, 20)}, 200);
      const root = await render();
      await search(root);
      await swipe(root, -30);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 1–10번째');
      await swipe(root, -80, 70);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 1–10번째');
      await swipe(root, -80);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 11–20번째');
      await swipe(root, 80);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 1–10번째');
      // Already at the first ten: a swipe right stays.
      await swipe(root, 80);
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 1–10번째');
    });

    it('a page of few places from one address page is filled from the next ones', async () => {
      const lone = (n: number) => [complexNo(n), {...complexNo(n), roadAddress: `경기도 가상시 가상로 ${n}-1 (가상동, 가상${n}단지)`}];
      // Two addresses per page, both in one complex: one place a page.
      pagesOf(Object.fromEntries(Array.from({length: 30}, (_, i) => [i + 1, lone(i + 1)])), 3000);
      const root = await render();
      await search(root);
      // The first address page, then at most five more in the same turn: six places, not ten.
      expect(pagesRead()).toEqual(['1', '2', '3', '4', '5', '6']);
      expect(countLine(root)).toBe('주소 3,000건에서 고를 곳 6곳 · 1–6번째');
      // The next turn reads five more: places seven to eleven, the page still not full.
      await press(root, 'proofs-next');
      expect(pagesRead()).toHaveLength(11);
      expect(countLine(root)).toBe('주소 3,000건에서 고를 곳 11곳 · 11–11번째');
    });

    it('a turn that finds nothing new says so; once the addresses run out it says there are no more', async () => {
      pagesOf({1: [COMPLEX]}, 1000);
      const root = await render();
      await search(root);
      expect(pagesRead()).toEqual(['1', '2', '3', '4', '5', '6']);
      expect(countLine(root)).toBe('주소 1,000건에서 고를 곳 1곳 · 1–1번째');
      await press(root, 'proofs-next');
      expect(pagesRead()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
      // All ten address pages read and one place: no arrows, and why.
      expect(countLine(root)).toBe('주소 1,000건에서 고를 곳 1곳 · 더 나올 곳이 없습니다');
      expect(byId(root, 'proofs-next')).toBeUndefined();
    });

    it('a turn capped before the addresses run out says nothing new came and keeps next on', async () => {
      pagesOf({1: [COMPLEX]}, 2000);
      const root = await render();
      await search(root);
      await press(root, 'proofs-next');
      expect(pagesRead()).toHaveLength(11);
      expect(countLine(root)).toBe('주소 2,000건에서 고를 곳 1곳 · 1–1번째 · 다음 주소에서 새로 나온 곳이 없습니다');
      expect(byId(root, 'proofs-next')!.props.disabled).toBe(false);
    });

    it('a few places from one page of addresses: no arrows at all', async () => {
      pagesOf({1: [COMPLEX, PLAIN]}, 2);
      const root = await render();
      await search(root);
      expect(countLine(root)).toBe('주소 2건에서 고를 곳 1곳');
      expect(byId(root, 'proofs-next')).toBeUndefined();
      expect(byId(root, 'proofs-prev')).toBeUndefined();
    });

    it('a new depth starts again at the first ten', async () => {
      pagesOf({1: range(1, 10), 2: range(11, 20)}, 200);
      const root = await render();
      await search(root);
      await press(root, 'proofs-next');
      await press(root, 'proofs-depth-building');
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 1–10번째');
    });

    it('at the building depth a complex with no building listed is left out and named, at most three by name', async () => {
      const bare = (n: number) => ({...complexNo(n), buildingList: ''});
      pagesOf({1: [COMPLEX, bare(1), bare(2), bare(3), bare(4)]}, 5);
      const root = await render();
      await search(root, 'building');
      expect(byId(root, 'proofs-add-경기도 가상시 가상동 가상1단지')).toBeUndefined();
      expect(byId(root, 'proofs-add-경기도 가상시 가상동 가상마을 아파트')).toBeDefined();
      expect(textOf(byId(root, 'proofs-no-buildings')!)).toContain(
        "동 목록이 없는 단지 4곳은 뺐습니다(경기도 가상시 가상동 가상1단지, 경기도 가상시 가상동 가상2단지, 경기도 가상시 가상동 가상3단지 외 1곳). 이런 단지는 '아파트 단지' 범위로 고르세요.",
      );
      // At the complex depth they are all there.
      await press(root, 'proofs-depth-complex');
      expect(byId(root, 'proofs-add-경기도 가상시 가상동 가상1단지')).toBeDefined();
      expect(byId(root, 'proofs-no-buildings')).toBeUndefined();
    });
  });

  it('at the complex depth the complexes\' roads are offered as searches; pressing one searches that road', async () => {
    const twin = {...COMPLEX, sigungu: '안산시 상록구', roadAddress: '경기도 안산시 상록구 본오로2길 12 (가상동, 가상마을 아파트)'};
    mockAnswer = {status: 200, body: {total: 1, page: 1, items: [twin]}};
    const root = await render();
    await press(root, 'proofs-depth-complex');
    await type(root, '가상');
    await press(root, 'proofs-search');
    expect(byId(root, 'proofs-road-상록구 본오로2길')).toBeDefined();
    await press(root, 'proofs-road-상록구 본오로2길');
    expect(new URL(mockUrls[mockUrls.length - 1]!).searchParams.get('q')).toBe('상록구 본오로2길');
    expect(byId(root, 'proofs-search-input')!.props.value).toBe('상록구 본오로2길');
    // Not offered at a depth that is not about complexes.
    await press(root, 'proofs-depth-eupmyeondong');
    expect(byId(root, 'proofs-roads')).toBeUndefined();
  });

  it('a refused search shows its code in the ErrorModal and adds nothing', async () => {
    mockAnswer = {status: 400, body: {error: 'x', reason: 'too_broad'}};
    const root = await render();
    await type(root, '경기도');
    await press(root, 'proofs-search');
    expect(session.get().error?.code).toBe('E3005');
    expect(places(root)).toEqual([]);
  });
});
