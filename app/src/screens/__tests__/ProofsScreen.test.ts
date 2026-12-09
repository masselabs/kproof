/**
 * The 증명 tab's in-app proofs: age presets and picking places by search, with
 * React Native, the server and the in-app request stood in for.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → each age preset makes the request's birth range (birthRangeForAge today); the line under it says who it admits
 *   integrity → the in-app request carries exactly the picked places, in order
 *   contract  → a search result becomes a place at the chosen depth; the same place twice is one place
 *   boundary  → 16 places at most (17 si/do offered); add is off at 16
 *   boundary  → at the building depth a building must be picked before add is on
 *   state     → changing the depth empties the places
 *   empty     → no place: the try button is off
 *   failure   → a refused search shows its ErrorModal code (E3005 too broad)
 *   privacy   → nothing from the card's address is prefilled or sent; only the typed word reaches the server
 *   N/A authz / large input: no roles here; the server caps the search word
 */
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';

const mockAsks: unknown[] = [];
const mockUrls: string[] = [];
let mockAnswer: {status: number; body: unknown} = {status: 200, body: {total: 0, page: 1, items: []}};

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  TextInput: 'TextInput',
  StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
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

  it('a refused search shows its code in the ErrorModal and adds nothing', async () => {
    mockAnswer = {status: 400, body: {error: 'x', reason: 'too_broad'}};
    const root = await render();
    await type(root, '경기도');
    await press(root, 'proofs-search');
    expect(session.get().error?.code).toBe('E3005');
    expect(places(root)).toEqual([]);
  });
});
