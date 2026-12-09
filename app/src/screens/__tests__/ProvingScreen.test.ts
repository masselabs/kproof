/**
 * After proving: the done screen gets the request it proved, the request stops
 * holding newer ones back, and the person is taken back to the app that asked.
 *
 * EDGE-CASE MATRIX → coverage
 *   contract  → a delivered proof for a link request opens its scheme / shows the "delivered" notice
 *   contract  → a condition-not-met answer (E2002, delivered) goes back only after the error is closed, with the "unmet" notice
 *   origin    → an in-app (self) or scanned request never goes back
 *   race      → a request queued while the answer was sent comes forward, and the app stays for it
 *   failure   → a proof failure (E2004) never goes back: its error is the explanation
 *   failure   → an E2002 the relay did not take never goes back
 *   integrity → the done screen is given the proved request; the session marks it answered
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

const mockReplace = jest.fn();
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockOpened: string[] = [];
const mockNotices: string[] = [];
const mockResult: {value: unknown} = {value: null};

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Modal: () => null,
  StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
  InteractionManager: {runAfterInteractions: (f: () => void) => f()},
}));
jest.mock('react-native-svg', () => ({__esModule: true, default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect', SvgXml: 'SvgXml'}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({replace: mockReplace, navigate: mockNavigate, goBack: mockGoBack}),
  useRoute: () => ({params: {card: 'comdl_v1_5'}}),
}));
jest.mock('../../app/deps', () => ({answerFlowDeps: {}}));
jest.mock('../../services/answerFlow', () => ({approveAndProve: async () => mockResult.value}));
jest.mock('../../services/returnAdapter', () => ({
  returnDeps: {
    openURL: async (url: string) => void mockOpened.push(url),
    moveTaskToBack: async () => false,
    showNotice: (kind: string) => void mockNotices.push(kind),
    log: () => undefined,
  },
}));

import i18n from '../../i18n';
import {session} from '../../state/session';
import type {ProofRequest} from '../../domain/request';
import {ProvingScreen} from '../ProvingScreen';

const REQUEST: ProofRequest = {
  requestId: '11111111-1111-4111-8111-111111111111',
  circuitId: 'mdl_kr_age',
  inputs: {circuitId: 'mdl_kr_age', scope: 's', label: '조건', conditions: [{kind: 'range', digits: 'YYYYMMDD', from: '19000101', to: '20071209', group: 0}]},
  callbackUrl: 'https://api.koreanproof.com/api/v1/proof/callback',
  dappName: '편의점',
  origin: 'link',
  returnScheme: 'mydapp://',
  createdAt: '2026-12-09T05:29:00.000Z',
};
const OTHER: ProofRequest = {...REQUEST, requestId: '22222222-2222-4222-8222-222222222222'};

async function prove(request: ProofRequest, result: unknown): Promise<ReactTestRenderer> {
  mockResult.value = result;
  session.setPendingRequest(null);
  session.setPendingRequest(request);
  session.startProving(request.requestId);
  let root: ReactTestRenderer | undefined;
  await act(async () => {
    root = create(React.createElement(ProvingScreen));
  });
  // The percentage counts to 100 and holds before the done screen.
  await runCounter();
  return root!;
}

/**
 * The percentage moves one step per timer, and each step's timer is set after
 * the render the previous one caused; so time is advanced one tick at a time
 * until the screen has settled (past 100% and the hold before the done screen).
 */
async function runCounter(): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await act(async () => {
      jest.advanceTimersByTime(30);
    });
  }
}

const OK = {ok: true, provingMs: 1000, verifyMs: 20};
const unmet = (kind: string) => ({ok: false, answered: true, code: 'E2002', detail: 'x', outcome: {kind}});

beforeEach(async () => {
  jest.useFakeTimers();
  mockReplace.mockReset();
  mockNavigate.mockReset();
  mockGoBack.mockReset();
  mockOpened.length = 0;
  mockNotices.length = 0;
  session.clearError();
  session.clearReturnNotice();
  await i18n.changeLanguage('ko');
});
afterEach(() => {
  jest.useRealTimers();
});

describe('a delivered proof', () => {
  it('opens the done screen with the proved request, marks it answered and goes back to the app that asked', async () => {
    const screen = await prove(REQUEST, OK);
    expect(mockReplace).toHaveBeenCalledWith('Done', expect.objectContaining({request: REQUEST, card: 'comdl_v1_5'}));
    expect(session.pendingIsAnswered()).toBe(true);
    expect(session.get().provingRequestId).toBeNull();
    await act(async () => undefined);
    expect(mockOpened).toEqual(['mydapp://']);
    await act(async () => screen.unmount());
  });

  it('without a scheme, where the app cannot move back, shows the delivered notice', async () => {
    const screen = await prove({...REQUEST, returnScheme: undefined}, OK);
    await act(async () => undefined);
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual(['delivered']);
    await act(async () => screen.unmount());
  });

  it.each(['self', 'scan'] as const)('from %s stays on the done screen', async (origin) => {
    const screen = await prove({...REQUEST, origin}, OK);
    await act(async () => undefined);
    expect(mockReplace).toHaveBeenCalledWith('Done', expect.anything());
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual([]);
    await act(async () => screen.unmount());
  });

  it('a request that waited behind it comes forward, and the app stays for it', async () => {
    mockResult.value = OK;
    session.setPendingRequest(null);
    session.setPendingRequest(REQUEST);
    session.startProving(REQUEST.requestId);
    session.setQueuedRequest(OTHER);
    let screen: ReactTestRenderer | undefined;
    await act(async () => {
      screen = create(React.createElement(ProvingScreen));
    });
    await runCounter();
    expect(session.get().pendingRequest?.requestId).toBe(OTHER.requestId);
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual([]);
    await act(async () => screen!.unmount());
  });
});

describe('a request the ID does not meet', () => {
  it('goes back with the unmet notice only after the person closes the error', async () => {
    const screen = await prove({...REQUEST, returnScheme: undefined}, unmet('delivered'));
    expect(session.get().error?.code).toBe('E2002');
    expect(mockNotices).toEqual([]);
    await act(async () => session.clearError());
    expect(mockNotices).toEqual(['unmet']);
    await act(async () => screen.unmount());
  });

  it('an E2002 answer the relay did not take stays here', async () => {
    const screen = await prove(REQUEST, unmet('network-error'));
    await act(async () => session.clearError());
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual([]);
    await act(async () => screen.unmount());
  });

  it('a proof that failed for another reason (E2004) stays here', async () => {
    const screen = await prove(REQUEST, {ok: false, answered: true, code: 'E2004', detail: 'x', outcome: {kind: 'delivered'}});
    await act(async () => session.clearError());
    expect(mockOpened).toEqual([]);
    expect(mockNotices).toEqual([]);
    await act(async () => screen.unmount());
  });
});
