/**
 * The 증명 tab's in-app proofs: age presets and picking places by search, with
 * React Native, the server and the in-app request stood in for.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → each age preset asks exactly the SDK helper's conditions with its label
 *   integrity → rows edited by hand (dates, digits, digit sets; AND rows, OR blocks) go into the request exactly; cancel and dismiss change nothing
 *   boundary  → 16 conditions at most (add buttons off, reason shown); empty label, 81 characters, empty digit set, no condition refused with a reason
 *   contract  → the preview shows the label and every condition line the request screen will show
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
  IN_APP_SCOPE: 'kproof-app:in-app-proof',
  createInAppRequest: async (_deps: unknown, ask: unknown) => {
    mockAsks.push(ask);
    return {requestId: 'r', deepLink: 'kproof://proof-request?data=x', circuitId: 'mdl_kr_region', inputs: {}};
  },
}));

import {ageAtLeast, ageAtMost, ageBetween, allOf, bornInMonth, yearLastDigitIn, type BirthCondition} from '@kproof/sdk';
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

describe('age: presets, the condition editor, the label', () => {
  const lines = (root: ReactTestRenderer) =>
    root.root.findAll((n) => n.props.testID === 'proofs-age-line' && isHost(n, 'Text')).map((n) => n.children.filter((c) => typeof c === 'string').join(''));
  const modalOpen = (root: ReactTestRenderer, id: string) =>
    root.root.findAll((n) => isHost(n, 'Modal')).some((m) => m.props.visible === true && m.findAll((c) => c.props.testID === `${id}-picker`).length > 0);
  async function pickIos(root: ReactTestRenderer, id: string, date: Date, finish: 'done' | 'cancel' = 'done') {
    await press(root, id);
    expect(modalOpen(root, id)).toBe(true);
    const picker = root.root.findAll((n) => n.props.testID === `${id}-picker` && isHost(n, 'DateTimePicker'))[0]!;
    await act(async () => picker.props.onChange({type: 'set'}, date));
    await press(root, `${id}-${finish}`);
  }
  async function typeIn(root: ReactTestRenderer, id: string, text: string) {
    await act(async () => {
      byId(root, id)!.props.onChangeText(text);
    });
  }
  const asked = () => mockAsks[mockAsks.length - 1] as {circuitId: string; label: string; conditions: BirthCondition[]};
  afterEach(() => {
    mockPlatform.OS = 'ios';
    mockAndroidOpen.mockReset();
  });

  it.each([
    ['adult', '만 19세 이상', () => ageAtLeast(19, new Date())],
    ['minor', '만 19세 미만', () => ageAtMost(18, new Date())],
    ['twenties', '20대', () => ageBetween(20, 29, new Date())],
    ['upTo30s', '30대 이하', () => ageAtMost(39, new Date())],
    ['january', '1월생', () => bornInMonth(1)],
    ['evenYear', '짝수 해 출생', () => yearLastDigitIn([0, 2, 4, 6, 8])],
    ['twentiesJanuary', '20대이면서 1월생', () => allOf(ageBetween(20, 29, new Date()), bornInMonth(1))],
  ] as const)('the %s preset asks exactly its conditions with its label', async (key, label, make) => {
    const root = await render();
    await press(root, `proofs-age-${key}`);
    expect(byId(root, `proofs-age-${key}`)!.props.accessibilityState).toEqual({selected: true});
    expect(byId(root, 'proofs-age-label')!.props.value).toBe(label);
    await press(root, 'proofs-try-mdl_kr_age');
    expect(asked()).toEqual({scope: 'kproof-app:in-app-proof', circuitId: 'mdl_kr_age', label, conditions: make()});
  });

  it('the preview shows the label and every condition line; a preset replaces only the active row', async () => {
    const root = await render();
    await press(root, 'proofs-age-twentiesJanuary');
    // The request card's title is the title field, word for word; the conditions sit under it.
    expect(textOf(byId(root, 'proofs-ticket-title')!)).toBe('20대이면서 1월생');
    expect(byId(root, 'proofs-age-label')!.props.value).toBe('20대이면서 1월생');
    expect(lines(root)).toHaveLength(2);
    expect(lines(root)[1]).toBe('그리고 1월생');
    // The first of its two rows is active: 연말연시생 replaces it, the 1월 row stays (said row by row now).
    await press(root, 'proofs-age-yearEnd');
    expect(byId(root, 'proofs-age-label')!.props.value).toBe('');
    expect(textOf(byId(root, 'proofs-ticket-title')!)).toBe('요청 제목을 적으세요');
    await typeIn(root, 'proofs-age-label', '연말연시 1월 이벤트');
    expect(textOf(byId(root, 'proofs-ticket-title')!)).toBe('연말연시 1월 이벤트');
    expect(lines(root)).toEqual(['• 생일 12월 25일–1월 5일 (해를 넘김)', '그리고 1월생']);
  });

  it('on iOS a whole-date row picked by hand changes that end, clears the preset, and goes into the request', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    await pickIos(root, 'cond-0-0-from', new Date(1990, 2, 5));
    await pickIos(root, 'cond-0-0-to', new Date(1999, 11, 31));
    expect(textOf(byId(root, 'cond-0-0-from')!)).toContain('1990.03.05');
    expect(byId(root, 'proofs-age-twenties')!.props.accessibilityState).toEqual({selected: false});
    await typeIn(root, 'proofs-age-label', '1990년대생 이벤트');
    await press(root, 'proofs-try-mdl_kr_age');
    expect(asked()).toEqual({scope: 'kproof-app:in-app-proof', circuitId: 'mdl_kr_age', label: '1990년대생 이벤트', conditions: [{kind: 'range', digits: 'YYYYMMDD', from: '19900305', to: '19991231', group: 0}]});
  });

  it('on iOS cancel leaves the end as it was', async () => {
    const root = await render();
    await press(root, 'proofs-age-twenties');
    const before = textOf(byId(root, 'cond-0-0-from')!);
    await pickIos(root, 'cond-0-0-from', new Date(1950, 0, 1), 'cancel');
    expect(textOf(byId(root, 'cond-0-0-from')!)).toBe(before);
    expect(byId(root, 'proofs-age-twenties')!.props.accessibilityState).toEqual({selected: true});
  });

  it('on Android the system date dialog opens within 1900-01-01..today; set changes the end, dismissed does not', async () => {
    mockPlatform.OS = 'android';
    const root = await render();
    await press(root, 'cond-0-0-from');
    expect(mockAndroidOpen).toHaveBeenCalledTimes(1);
    const opts = mockAndroidOpen.mock.calls[0]![0] as {mode: string; minimumDate: Date; maximumDate: Date; onChange: (e: {type: string}, d?: Date) => void};
    expect(opts.mode).toBe('date');
    expect(opts.minimumDate).toEqual(new Date(1900, 0, 1));
    expect(opts.maximumDate.getTime()).toBeLessThanOrEqual(Date.now());
    await act(async () => opts.onChange({type: 'dismissed'}, undefined));
    expect(textOf(byId(root, 'cond-0-0-from')!)).toContain('제한 없음');
    await act(async () => opts.onChange({type: 'set'}, new Date(1980, 6, 1)));
    expect(textOf(byId(root, 'cond-0-0-from')!)).toContain('1980.07.01');
    expect(root.root.findAll((n) => isHost(n, 'Modal'))).toHaveLength(0);
  });

  it('the editor: AND inside a block, OR as a new block, and the request carries exactly those groups', async () => {
    const root = await render();
    await press(root, 'proofs-age-january');
    // Block 0: month 01 AND a year's last digit in 0, 2.
    await press(root, 'cond-add-and-0');
    await press(root, 'cond-0-1-what-yearLast');
    await press(root, 'cond-0-1-digit-2');
    await press(root, 'cond-0-1-digit-0');
    // Block 1: month-day 12.25-01.05 (wrapping). A new block starts with one empty row, active.
    await press(root, 'cond-add-or');
    expect(byId(root, 'cond-1-0')!.props.accessibilityState).toEqual({selected: true});
    expect(byId(root, 'cond-1-0-editing')).toBeDefined();
    await typeIn(root, 'cond-1-0-from', '1225');
    await typeIn(root, 'cond-1-0-to', '01x05');
    expect(byId(root, 'cond-1-0-to')!.props.value).toBe('0105');
    expect(root.root.findAll((n) => n.props.testID === 'cond-or' && isHost(n, 'Text'))).toHaveLength(1);
    await typeIn(root, 'proofs-age-label', '짝수 해 1월생 또는 연말연시생');
    await press(root, 'proofs-try-mdl_kr_age');
    expect(asked()).toEqual({
      scope: 'kproof-app:in-app-proof',
      circuitId: 'mdl_kr_age',
      label: '짝수 해 1월생 또는 연말연시생',
      conditions: [
        {kind: 'range', digits: 'MM', from: '01', to: '01', group: 0},
        {kind: 'set', digits: '___Y', allowed: [0, 2], group: 0},
        {kind: 'range', digits: 'MMDD', from: '1225', to: '0105', group: 1},
      ],
    });
    // Removing the only row of block 1 removes the block and its 또는; block 0's last row becomes active.
    await press(root, 'cond-1-0-remove');
    expect(root.root.findAll((n) => n.props.testID === 'cond-or' && isHost(n, 'Text'))).toHaveLength(0);
    expect(byId(root, 'cond-0-0')!.props.accessibilityState).toEqual({selected: true});
  });

  it("the user's run: 30대, + 그리고 조건, 1월생 → one block; + 또는 묶음 추가, 40대 → two; the title is typed and stays", async () => {
    const root = await render();
    await press(root, 'proofs-age-thirties');
    expect(byId(root, 'proofs-age-label')!.props.value).toBe('30대');
    await press(root, 'cond-add-and-0');
    expect(byId(root, 'cond-0-1')!.props.accessibilityState).toEqual({selected: true});
    await press(root, 'proofs-age-january');
    expect(byId(root, 'cond-0-0-what-date')!.props.accessibilityState).toEqual({selected: true});
    expect(byId(root, 'cond-0-1-what-month')!.props.accessibilityState).toEqual({selected: true});
    // Two presets: nothing is made up for the title; the request waits for one.
    expect(byId(root, 'proofs-age-label')!.props.value).toBe('');
    expect(byId(root, 'proofs-age-label')!.props.placeholder).toBe('예: 1월 생일 이벤트 대상 확인');
    expect(textOf(byId(root, 'proofs-age-problems')!)).toContain('요청 제목을 적으세요.');
    // The missing title does not hide the conditions it would sit above.
    expect(root.root.findAll((n) => n.props.testID === 'proofs-age-line' && isHost(n, 'Text'))).toHaveLength(2);
    await press(root, 'cond-add-or');
    await press(root, 'proofs-age-forties');
    expect(root.root.findAll((n) => n.props.testID === 'cond-or' && isHost(n, 'Text'))).toHaveLength(1);
    // The highlight follows the row being edited.
    expect(byId(root, 'proofs-age-forties')!.props.accessibilityState).toEqual({selected: true});
    await press(root, 'cond-0-0');
    expect(byId(root, 'proofs-age-thirties')!.props.accessibilityState).toEqual({selected: true});
    await typeIn(root, 'proofs-age-label', '1월 생일 이벤트 대상 확인');
    expect(lines(root)).toHaveLength(3);
    await press(root, 'proofs-try-mdl_kr_age');
    expect(asked().label).toBe('1월 생일 이벤트 대상 확인');
    expect(asked().conditions.map((c) => [c.digits, c.group])).toEqual([['YYYYMMDD', 0], ['MM', 0], ['YYYYMMDD', 1]]);
    // Clear all empties the conditions; the typed title stays.
    await press(root, 'cond-clear');
    expect(byId(root, 'proofs-age-label')!.props.value).toBe('1월 생일 이벤트 대상 확인');
    expect(byId(root, 'cond-0-0')!.props.accessibilityState).toEqual({selected: true});
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(true);
  });

  it('16 conditions at most: the add buttons turn off and say why', async () => {
    const root = await render();
    await press(root, 'proofs-age-january');
    for (let i = 1; i < 16; i++) await press(root, 'cond-add-and-0');
    expect(byId(root, 'cond-add-and-0')!.props.disabled).toBe(true);
    expect(byId(root, 'cond-add-or')!.props.disabled).toBe(true);
    expect(textOf(byId(root, 'cond-full')!.parent!)).toContain('조건은 모두 16개까지입니다.');
    // New rows are month-day ranges with no end yet: red with the reason on each row, counted above the button.
    expect(textOf(byId(root, 'cond-0-1-why')!)).toContain('월·일: 범위의 시작이나 끝을 적으세요.');
    expect(textOf(byId(root, 'proofs-age-problems')!)).toContain('조건 15개를 고치거나 빼야 요청할 수 있습니다.');
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(true);
  });

  it('an empty label, a digit set with no digit, and no condition at all are said and cannot be asked for', async () => {
    const root = await render();
    await typeIn(root, 'proofs-age-label', '   ');
    expect(textOf(byId(root, 'proofs-age-problems')!)).toContain('요청 제목을 적으세요.');
    expect(byId(root, 'proofs-try-mdl_kr_age')!.props.disabled).toBe(true);
    await typeIn(root, 'proofs-age-label', '짝수 해');
    await press(root, 'cond-0-0-what-yearLast');
    expect(textOf(byId(root, 'cond-0-0-why')!)).toContain('연도 끝자리: 허용할 숫자를 하나 이상 고르세요.');
    expect(textOf(byId(root, 'proofs-age-problems')!)).toContain('조건 1개를 고치거나 빼야 요청할 수 있습니다.');
    // Removing the only row leaves one empty row to fill (said as a row to fix).
    await press(root, 'cond-0-0-remove');
    expect(byId(root, 'cond-0-0')).toBeDefined();
    expect(textOf(byId(root, 'proofs-age-problems')!)).toContain('조건 1개를 고치거나 빼야 요청할 수 있습니다.');
    expect(byId(root, 'cond-add-or')!.props.disabled).toBe(false);
    expect(mockAsks).toEqual([]);
  });

});

describe('region', () => {
  // The tab shows one question at a time; these tests choose the region one first.
  async function renderRegion(): Promise<ReactTestRenderer> {
    const root = await render();
    await press(root, 'proofs-choose-mdl_kr_region');
    return root;
  }

  it('nothing is picked at first, nothing is taken from the card, and the try button is off', async () => {
    const root = await renderRegion();
    expect(places(root)).toEqual([]);
    expect(byId(root, 'proofs-try-mdl_kr_region')!.props.disabled).toBe(true);
    expect(byId(root, 'proofs-search-input')!.props.value).toBe('');
    expect(mockUrls).toEqual([]);
  });

  it('a search result becomes a place at the chosen depth; only the typed word is sent', async () => {
    const root = await renderRegion();
    await press(root, 'proofs-depth-eupmyeondong');
    await type(root, '가상동');
    await press(root, 'proofs-search');
    expect(mockUrls).toEqual(['https://stg-api.koreanproof.com/api/address/search?q=%EA%B0%80%EC%83%81%EB%8F%99&page=1']);
    // Both results are in the same legal dong: one place to add.
    await press(root, 'proofs-add-경기도 가상시 가상동');
    await press(root, 'proofs-add-경기도 가상시 가상동');
    expect(places(root)).toEqual(['경기도 가상시 가상동']);
    await press(root, 'proofs-try-mdl_kr_region');
    expect(mockAsks).toEqual([{scope: 'kproof-app:in-app-proof', circuitId: 'mdl_kr_region', regions: [{area: '경기도 가상시', dong: '가상동'}]}]);
  });

  it('at the building depth a building is picked before the complex can be added', async () => {
    const root = await renderRegion();
    await press(root, 'proofs-depth-building');
    await type(root, '가상마을');
    await press(root, 'proofs-search');
    const label = '경기도 가상시 가상동 가상마을 아파트';
    expect(byId(root, `proofs-add-${label}`)!.props.disabled).toBe(true);
    await press(root, `proofs-building-${label}-102동`);
    expect(byId(root, `proofs-add-${label}`)!.props.disabled).toBe(false);
    await press(root, `proofs-add-${label}`);
    await press(root, 'proofs-try-mdl_kr_region');
    expect(mockAsks).toEqual([{scope: 'kproof-app:in-app-proof', circuitId: 'mdl_kr_region', regions: [{area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '102동'}]}]);
  });

  it('changing the depth empties the places', async () => {
    const root = await renderRegion();
    await press(root, 'proofs-depth-sido');
    await press(root, 'proofs-sido-경기도');
    expect(places(root)).toEqual(['경기도']);
    await press(root, 'proofs-depth-sigungu');
    expect(places(root)).toEqual([]);
  });

  it('at most 16 places: the 17th si/do is not added', async () => {
    const root = await renderRegion();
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
      const root = await renderRegion();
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
      const root = await renderRegion();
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
      const root = await renderRegion();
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
      const root = await renderRegion();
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
      const root = await renderRegion();
      await search(root);
      await press(root, 'proofs-next');
      expect(pagesRead()).toHaveLength(11);
      expect(countLine(root)).toBe('주소 2,000건에서 고를 곳 1곳 · 1–1번째 · 다음 주소에서 새로 나온 곳이 없습니다');
      expect(byId(root, 'proofs-next')!.props.disabled).toBe(false);
    });

    it('a few places from one page of addresses: no arrows at all', async () => {
      pagesOf({1: [COMPLEX, PLAIN]}, 2);
      const root = await renderRegion();
      await search(root);
      expect(countLine(root)).toBe('주소 2건에서 고를 곳 1곳');
      expect(byId(root, 'proofs-next')).toBeUndefined();
      expect(byId(root, 'proofs-prev')).toBeUndefined();
    });

    it('a new depth starts again at the first ten', async () => {
      pagesOf({1: range(1, 10), 2: range(11, 20)}, 200);
      const root = await renderRegion();
      await search(root);
      await press(root, 'proofs-next');
      await press(root, 'proofs-depth-building');
      expect(countLine(root)).toBe('주소 200건에서 고를 곳 20곳 · 1–10번째');
    });

    it('at the building depth a complex with no building listed is left out and named, at most three by name', async () => {
      const bare = (n: number) => ({...complexNo(n), buildingList: ''});
      pagesOf({1: [COMPLEX, bare(1), bare(2), bare(3), bare(4)]}, 5);
      const root = await renderRegion();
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
    const root = await renderRegion();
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
    const root = await renderRegion();
    await type(root, '경기도');
    await press(root, 'proofs-search');
    expect(session.get().error?.code).toBe('E3005');
    expect(places(root)).toEqual([]);
  });
});

describe('scope', () => {
  async function typeIn(root: ReactTestRenderer, id: string, text: string) {
    await act(async () => {
      byId(root, id)!.props.onChangeText(text);
    });
  }
  it('starts at the in-app scope, is shown on the request card, and the typed scope is the one asked', async () => {
    const root = await render();
    expect(textOf(byId(root, 'proofs-ticket-scope')!)).toBe('kproof-app:in-app-proof');
    expect(byId(root, 'proofs-scope')).toBeUndefined();
    await press(root, 'proofs-scope-toggle');
    await typeIn(root, 'proofs-scope', 'my-shop:adult-check');
    expect(textOf(byId(root, 'proofs-ticket-scope')!)).toBe('my-shop:adult-check');
    await press(root, 'proofs-try-mdl_kr_age');
    expect((mockAsks[mockAsks.length - 1] as {scope: string}).scope).toBe('my-shop:adult-check');
  });

  it('an empty or whitespace-only scope turns the button off and asks nothing', async () => {
    for (const blank of ['', '   ']) {
      const root = await render();
      const before = mockAsks.length;
      await press(root, 'proofs-scope-toggle');
      await typeIn(root, 'proofs-scope', blank);
      expect(byId(root, 'proofs-try-mdl_kr_age')!.props.accessibilityState.disabled).toBe(true);
      await press(root, 'proofs-try-mdl_kr_age');
      expect(mockAsks.length).toBe(before);
    }
  });
});
