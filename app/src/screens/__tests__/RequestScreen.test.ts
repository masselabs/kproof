/**
 * Declining a request the card cannot answer (a region request for another
 * building), with React Native, navigation and the relay stood in for. On
 * 2026-12-09 the app closed when the person pressed decline on such a request
 * on a production iPhone; this follows the same path to the History screen.
 */
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';

const mockNavigate = jest.fn();
const mockStore = new Map<string, string>();
const mockSent: unknown[] = [];
const mockRelay = {down: false};

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  FlatList: ({data, renderItem}: {data: unknown[]; renderItem: (a: {item: unknown; index: number}) => unknown}) =>
    require('react').createElement('View', null, data.map((item, index) => renderItem({item, index}))),
  Modal: () => null,
  StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
  InteractionManager: {runAfterInteractions: (f: () => void) => f()},
}));
const mockOpened: string[] = [];
const mockNotices: string[] = [];
jest.mock('../../services/returnAdapter', () => ({
  returnDeps: {
    openURL: async (url: string) => void mockOpened.push(url),
    moveTaskToBack: async () => false,
    showNotice: (kind: string) => void mockNotices.push(kind),
    log: () => undefined,
  },
}));
jest.mock('react-native-svg', () => ({__esModule: true, default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect', SvgXml: 'SvgXml'}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('@react-navigation/native', () => {
  const R = require('react');
  return {
    useNavigation: () => ({navigate: mockNavigate}),
    useFocusEffect: (f: () => void) => R.useEffect(f, []),
  };
});
jest.mock('../../app/deps', () => {
  const kv = {getItem: async (k: string) => mockStore.get(k) ?? null, setItem: async (k: string, v: string) => void mockStore.set(k, v)};
  const answered = {has: async () => false, add: async () => undefined};
  return {
    kv,
    answerFlowDeps: {
      relay: {
        fetch: async (_url: string, init: {body: string}) => {
          if (mockRelay.down) throw new Error('offline');
          mockSent.push(JSON.parse(init.body));
          return {ok: true, status: 200, json: async () => ({status: 'cancelled'}), text: async () => ''};
        },
        answered,
        log: () => undefined,
      },
      history: kv,
      now: () => new Date('2026-12-09T05:30:00Z'),
      log: () => undefined,
      importOrigin: 'https://api.koreanproof.com',
      identityOrigin: 'https://api.koreanproof.com',
    },
  };
});

import i18n from '../../i18n';
import {session} from '../../state/session';
import type {ProofRequest} from '../../domain/request';
import {RequestScreen} from '../RequestScreen';
import {HistoryScreen} from '../HistoryScreen';

const CARD = {
  type: 'comdl_v1_5' as const,
  importedAt: '2026-12-08T00:00:00.000Z',
  importedFrom: 'https://api.koreanproof.com',
  fields: {ci: 'C1', name: '홍길동', birth: '19850615', address: '경기도 가상시 가상로 100, 101동 1001호 (가상동, 가상마을아파트)'},
  // The screen asks only whether entries are kept (domain/predicates.ts); the proof path reads them.
  signedClaims: {},
};

const REQUEST: ProofRequest = {
  requestId: '11111111-1111-4111-8111-111111111111',
  circuitId: 'mdl_kr_region',
  inputs: {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '경기도 가상시', dong: '가상동', complex: '가상마을 아파트', building: '102동'}]},
  callbackUrl: 'https://api.koreanproof.com/api/v1/callback',
  dappName: 'KProof 데모',
  createdAt: '2026-12-09T05:29:00.000Z',
};

const isHost = (n: ReactTestInstance, name: string) => (n.type as unknown) === name;

async function render(component: React.ComponentType): Promise<ReactTestRenderer> {
  let root: ReactTestRenderer | undefined;
  await act(async () => {
    root = create(React.createElement(component));
  });
  return root!;
}

beforeEach(async () => {
  mockStore.clear();
  mockSent.length = 0;
  mockNavigate.mockReset();
  session.clearError();
  session.unlocked({v: 1, cards: [CARD]} as never);
  session.setPendingRequest(REQUEST);
  await i18n.changeLanguage('ko');
});

// What the 2026-12-08 production test left on the phone: records in the shapes
// of the time, a region request by si/do and an age request by threshold.
const OLDER = [
  {requestId: 'a', inputs: {circuitId: 'mdl_kr_region', scope: 's', targetRegion: '경기도'}, result: 'sent', at: '2026-12-08T11:00:00.000Z', card: 'comdl_v1_5'},
  {requestId: 'b', inputs: {circuitId: 'mdl_kr_age', scope: 's', ageThreshold: 19, currentYear: 2026}, result: 'sent', at: '2026-12-08T10:00:00.000Z'},
];

it('declining a request the card cannot answer sends the decline and the History screen shows it', async () => {
  mockStore.set('@kproof:history', JSON.stringify(OLDER));
  const screen = await render(RequestScreen);
  const decline = screen.root.findAll((n) => isHost(n, 'Pressable')).find((n) => n.props.testID === 'decline');
  expect(decline).toBeDefined();
  await act(async () => {
    await decline!.props.onPress();
  });
  expect(mockNavigate).toHaveBeenCalledWith('Tabs', {screen: 'History'});
  expect(session.get().error).toBeNull();
  const history = await render(HistoryScreen);
  const shown = JSON.stringify(history.toJSON());
  expect(shown).toContain('가상마을 아파트');
  // Both older records are listed as older, not read as today's shapes.
  expect(shown.split('이전 버전의 기록')).toHaveLength(3);
  expect(shown).not.toContain('undefined');
  // and kept as they were written.
  const stored = JSON.parse(mockStore.get('@kproof:history')!);
  expect(stored.slice(1)).toEqual(OLDER);
  await act(async () => {
    screen.unmount();
    history.unmount();
  });
});

/**
 * The request screen leaves the request's condition to proving.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → a card that does not meet the condition can still approve (the circuit decides; answerFlow.test.ts covers the E2002 answer)
 *   contract  → no "cannot prove" panel for an unmet condition
 *   boundary  → one card / two cards / none: the list, the choice, the import button
 *   flow      → a card imported through another server offers "add again" (AddId with replace), approve held
 *   flow      → no card: "add an ID" goes to AddId and the pending request stays
 *   N/A hostile / large / UTF-8 input: nothing is typed on this screen
 */
const RESIDENT = {...CARD, type: 'comrc_v1_5' as const};
const pressable = (root: ReactTestRenderer, id: string) => root.root.findAll((n) => isHost(n, 'Pressable')).find((n) => n.props.testID === id);
const shownText = (root: ReactTestRenderer) => JSON.stringify(root.toJSON());

describe('the request screen and the request condition', () => {
  it('a card that does not meet the condition can approve, and no "cannot prove" panel is shown', async () => {
    const screen = await render(RequestScreen);
    const approve = pressable(screen, 'approve');
    expect(approve).toBeDefined();
    expect(approve!.props.disabled).toBe(false);
    expect(shownText(screen)).not.toContain('증명할 수 없습니다');
    expect(shownText(screen)).not.toContain('다시 가져와야');
    await act(async () => screen.unmount());
  });

  it('lists the imported cards and switches the one used', async () => {
    session.unlocked({v: 1, cards: [CARD, RESIDENT]} as never);
    const screen = await render(RequestScreen);
    const dl = pressable(screen, 'use-card-comdl_v1_5');
    const rc = pressable(screen, 'use-card-comrc_v1_5');
    expect(dl && rc).toBeTruthy();
    const selected = () => ['comdl_v1_5', 'comrc_v1_5'].filter((k) => pressable(screen, `use-card-${k}`)!.props.accessibilityState.selected);
    expect(selected()).toHaveLength(1);
    const other = selected()[0] === 'comdl_v1_5' ? 'comrc_v1_5' : 'comdl_v1_5';
    await act(async () => pressable(screen, `use-card-${other}`)!.props.onPress());
    expect(selected()).toEqual([other]);
    // Both types are on the phone: nothing more to add.
    expect(pressable(screen, 'add-other-card')).toBeUndefined();
    await act(async () => screen.unmount());
  });

  it('with one card, offers adding another type, which keeps the request pending', async () => {
    const screen = await render(RequestScreen);
    await act(async () => pressable(screen, 'add-other-card')!.props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('AddId');
    expect(session.get().pendingRequest?.requestId).toBe(REQUEST.requestId);
    await act(async () => screen.unmount());
  });

  it('a card imported while the request is open becomes the one used', async () => {
    const screen = await render(RequestScreen);
    expect(pressable(screen, 'use-card-comdl_v1_5')!.props.accessibilityState.selected).toBe(true);
    await act(async () => session.setVault({v: 1, cards: [CARD, RESIDENT]} as never));
    expect(pressable(screen, 'use-card-comrc_v1_5')!.props.accessibilityState.selected).toBe(true);
    expect(pressable(screen, 'use-card-comdl_v1_5')!.props.accessibilityState.selected).toBe(false);
    expect(pressable(screen, 'approve')!.props.disabled).toBe(false);
    await act(async () => screen.unmount());
  });

  it('a card imported through another server holds approve and offers adding it again in place', async () => {
    session.unlocked({v: 1, cards: [{...CARD, importedFrom: 'https://stg-api.koreanproof.com'}]} as never);
    const screen = await render(RequestScreen);
    expect(pressable(screen, 'approve')).toBeUndefined();
    expect(shownText(screen)).toContain('이 신분증은 다시 가져와야 합니다');
    await act(async () => pressable(screen, 'reimport')!.props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('AddId', {replace: 'comdl_v1_5'});
    expect(session.get().pendingRequest?.requestId).toBe(REQUEST.requestId);
    await act(async () => screen.unmount());
  });

  it('a card imported before signed entries were kept holds approve and offers adding it again in place', async () => {
    const {signedClaims: _drop, ...old} = CARD;
    session.unlocked({v: 1, cards: [old]} as never);
    const screen = await render(RequestScreen);
    expect(pressable(screen, 'approve')).toBeUndefined();
    expect(shownText(screen)).toContain('이 신분증은 다시 가져와야 증명할 수 있습니다');
    await act(async () => pressable(screen, 'reimport')!.props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('AddId', {replace: 'comdl_v1_5'});
    await act(async () => screen.unmount());
  });

  it('no card: "add an ID" goes to the import and the request stays pending', async () => {
    session.unlocked({v: 1, cards: []} as never);
    const screen = await render(RequestScreen);
    expect(shownText(screen)).toContain('이 요청으로 돌아와');
    await act(async () => pressable(screen, 'go-add')!.props.onPress());
    expect(mockNavigate).toHaveBeenCalledWith('AddId');
    expect(session.get().pendingRequest?.requestId).toBe(REQUEST.requestId);
    await act(async () => screen.unmount());
  });
});

/**
 * An age request: the service's label as the headline, and under it every
 * condition written out by the SDK, groups joined by 또는. The label is the
 * service's own words; the lines are what is actually asked.
 *   integrity → every condition is shown, none hidden behind the label
 *   boundary  → an 80-character label and 16 conditions (16 groups) are all on screen
 *   hostile   → a label of markup is shown as text
 */
describe('an age request on the request screen', () => {
  const lineTexts = (root: ReactTestRenderer) =>
    root.root.findAll((n) => n.props.testID === 'request-condition-line' && isHost(n, 'Text')).map((n) => n.children.filter((c) => typeof c === 'string').join(''));
  const age = (label: string, conditions: unknown[]): ProofRequest => ({
    ...REQUEST,
    circuitId: 'mdl_kr_age',
    inputs: {circuitId: 'mdl_kr_age', scope: 's', label, conditions} as never,
  });

  it('shows the label large and every condition line under it, groups joined by 또는', async () => {
    session.setPendingRequest(
      age('20대 1월생 이벤트', [
        {kind: 'range', digits: 'YYYYMMDD', from: '19961210', to: '20061209', group: 0},
        {kind: 'range', digits: 'MM', from: '01', to: '01', group: 0},
        {kind: 'set', digits: '___Y', allowed: [0, 2, 4, 6, 8], group: 1},
      ]),
    );
    const screen = await render(RequestScreen);
    const all = shownText(screen);
    expect(all).toContain('20대 1월생 이벤트');
    expect(lineTexts(screen)).toEqual(['생년월일 1996.12.10–2006.12.09', '1월생', '출생 연도 끝자리 0·2·4·6·8 중 하나']);
    expect(screen.root.findAll((n) => n.props.testID === 'request-condition-or' && isHost(n, 'Text'))).toHaveLength(1);
    expect(all).toContain('그리고');
    await act(async () => screen.unmount());
  });

  it('an 80-character label and 16 conditions are all on screen', async () => {
    const label = '가나다라마바사아자차'.repeat(8);
    const conditions = Array.from({length: 16}, (_, i) => ({kind: 'range', digits: 'DD', from: String(i + 1).padStart(2, '0'), to: String(i + 1).padStart(2, '0'), group: i}));
    session.setPendingRequest(age(label, conditions));
    const screen = await render(RequestScreen);
    expect(shownText(screen)).toContain(label);
    expect(lineTexts(screen)).toHaveLength(16);
    expect(lineTexts(screen)[15]).toBe('16일생');
    expect(screen.root.findAll((n) => n.props.testID === 'request-condition-or' && isHost(n, 'Text'))).toHaveLength(15);
    await act(async () => screen.unmount());
  });

  it('shows the scope the duplicate-check values are made for, as text', async () => {
    for (const scope of ['my-shop:adult-check', '<b>가게</b>:성인']) {
      session.setPendingRequest({...age('성인', [{kind: 'range', digits: 'YYYYMMDD', from: '00000000', to: '20071209', group: 0}]), inputs: {circuitId: 'mdl_kr_age', scope, label: '성인', conditions: [{kind: 'range', digits: 'YYYYMMDD', from: '00000000', to: '20071209', group: 0}]} as never});
      const screen = await render(RequestScreen);
      const node = screen.root.findAll((n) => n.props.testID === 'request-scope' && isHost(n, 'Text'))[0];
      expect(node?.children.join('')).toBe(scope);
      expect(shownText(screen)).toContain('서비스 범위(scope)');
    }
  });

  it('a label of markup is shown as text', async () => {
    const hostile = '<b>만 19세</b> & \'; DROP';
    session.setPendingRequest(age(hostile, [{kind: 'range', digits: 'YYYYMMDD', from: '00000000', to: '20071209', group: 0}]));
    const screen = await render(RequestScreen);
    expect(screen.root.findAll((n) => isHost(n, 'Text') && n.children.includes(hostile))).toHaveLength(1);
    expect(lineTexts(screen)).toEqual(['생년월일 2007.12.09 이하']);
    await act(async () => screen.unmount());
  });
});

/**
 * Going back to the app that asked after the person declines.
 *
 * EDGE-CASE MATRIX → coverage
 *   contract → a link request with a scheme opens it; without one shows the "declined" notice (iOS stand-in)
 *   origin   → a scanned or in-app request never goes back
 *   failure  → a decline the relay did not take (network error) does not go back: the error is shown here
 */
describe('after declining', () => {
  beforeEach(() => {
    mockOpened.length = 0;
    mockNotices.length = 0;
  });
  let n = 0;
  const declineOn = async (shape: ProofRequest) => {
    // A fresh id each time: a request id is answered once per run.
    const request = {...shape, requestId: `33333333-3333-4333-8333-${String(++n).padStart(12, '0')}`};
    session.setPendingRequest(null);
    session.setPendingRequest(request);
    const screen = await render(RequestScreen);
    await act(async () => {
      await pressable(screen, 'decline')!.props.onPress();
    });
    await act(async () => screen.unmount());
  };

  it('a request from a link with a scheme opens that scheme', async () => {
    await declineOn({...REQUEST, origin: 'link', returnScheme: 'mydapp://'});
    expect(mockOpened).toEqual(['mydapp://']);
    expect(mockNotices).toEqual([]);
  });

  it('a request from a link without a scheme shows the declined notice where the app cannot move back', async () => {
    await declineOn({...REQUEST, origin: 'link'});
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual(['declined']);
  });

  it('a decline the relay did not take stays here, with its error', async () => {
    mockRelay.down = true;
    try {
      await declineOn({...REQUEST, origin: 'link', returnScheme: 'mydapp://'});
    } finally {
      mockRelay.down = false;
    }
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual([]);
    expect(session.get().error).not.toBeNull();
    session.clearError();
  });

  it.each(['scan', 'self'] as const)('a request from %s stays here', async (origin) => {
    await declineOn({...REQUEST, origin, returnScheme: 'mydapp://'});
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual([]);
  });
});
