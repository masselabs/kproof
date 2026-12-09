/**
 * The done screen shows the request it was opened for, and gives way at once
 * to a newer request (a link tapped while it shows, or the app reopened after
 * going back to the service), as ZKProofport's completion screen does.
 *
 * EDGE-CASE MATRIX → coverage
 *   flow      → a different pending request replaces the screen with the request screen
 *   flow      → the same request pending, or none, keeps the screen
 *   integrity → finishing clears only the request it showed; a newer pending request and in-app request stay
 *   integrity → the screen keeps describing its own request after a newer one becomes pending
 *   N/A hostile / large / UTF-8 input: nothing is typed on this screen
 */
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';

const mockNavigate = jest.fn();
const mockDispatch = jest.fn();
let mockParams: Record<string, unknown> = {};

jest.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Modal: () => null,
  Linking: {openURL: async () => undefined},
  StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
  InteractionManager: {runAfterInteractions: (f: () => void) => f()},
}));
jest.mock('react-native-svg', () => ({__esModule: true, default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect', SvgXml: 'SvgXml'}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({navigate: mockNavigate, dispatch: mockDispatch}),
  useRoute: () => ({params: mockParams}),
  StackActions: {replace: (name: string) => ({type: 'REPLACE', payload: {name}})},
}));
jest.mock('../../services/inAppProof', () => ({verifyInAppAnswer: () => new Promise(() => undefined)}));

import i18n from '../../i18n';
import {session} from '../../state/session';
import type {ProofRequest} from '../../domain/request';
import {DoneScreen} from '../DoneScreen';

const req = (requestId: string, dappName: string): ProofRequest => ({
  requestId,
  circuitId: 'mdl_kr_ownership',
  inputs: {circuitId: 'mdl_kr_ownership', scope: 's'},
  callbackUrl: 'https://api.koreanproof.com/api/v1/proof/callback',
  dappName,
  origin: 'link',
  createdAt: '2026-12-09T05:29:00.000Z',
});
const SHOWN = req('11111111-1111-4111-8111-111111111111', '편의점');
const NEWER = req('22222222-2222-4222-8222-222222222222', '다른 서비스');

const isHost = (n: ReactTestInstance, name: string) => (n.type as unknown) === name;

async function render(): Promise<ReactTestRenderer> {
  let root: ReactTestRenderer | undefined;
  await act(async () => {
    root = create(React.createElement(DoneScreen));
  });
  return root!;
}

beforeEach(async () => {
  mockNavigate.mockReset();
  mockDispatch.mockReset();
  mockParams = {card: 'comdl_v1_5', provingMs: 1200, verifyMs: 30, at: '2026-12-09T05:30:00.000Z', request: SHOWN};
  session.setInAppRequest(null);
  session.setPendingRequest(null);
  session.setPendingRequest(SHOWN);
  session.markAnswered(SHOWN.requestId);
  await i18n.changeLanguage('ko');
});

it('keeps showing while its own request is pending', async () => {
  const screen = await render();
  expect(mockDispatch).not.toHaveBeenCalled();
  expect(JSON.stringify(screen.toJSON())).toContain('편의점');
  await act(async () => screen.unmount());
});

it('a newer request becoming pending replaces the screen with the request screen at once', async () => {
  const screen = await render();
  await act(async () => session.setPendingRequest(NEWER));
  expect(mockDispatch).toHaveBeenCalledWith({type: 'REPLACE', payload: {name: 'Request'}});
  // It still describes the request it was opened for until it is replaced.
  expect(JSON.stringify(screen.toJSON())).toContain('편의점');
  await act(async () => screen.unmount());
});

it('the pending request cleared (nothing newer) keeps the screen', async () => {
  const screen = await render();
  await act(async () => session.setPendingRequest(null));
  expect(mockDispatch).not.toHaveBeenCalled();
  await act(async () => screen.unmount());
});

it('finishing clears its own request', async () => {
  session.setInAppRequest({requestId: SHOWN.requestId, deepLink: 'x', circuitId: 'mdl_kr_ownership', inputs: {}});
  const screen = await render();
  const history = screen.root.findAll((n) => isHost(n, 'Pressable')).find((n) => n.props.testID === 'done-history');
  expect(history).toBeDefined();
  await act(async () => history!.props.onPress());
  expect(session.get().pendingRequest).toBeNull();
  expect(session.get().inAppRequest).toBeNull();
  expect(mockNavigate).toHaveBeenCalledWith('Tabs', {screen: 'History'});
  await act(async () => screen.unmount());
});

it('finishing after a newer request arrived leaves the newer one pending', async () => {
  const inAppNewer = {requestId: NEWER.requestId, deepLink: 'x', circuitId: 'mdl_kr_ownership' as const, inputs: {}};
  const screen = await render();
  await act(async () => {
    session.setPendingRequest(NEWER);
    session.setInAppRequest(inAppNewer);
  });
  for (const id of ['done-history', 'done-back']) {
    const b = screen.root.findAll((n) => isHost(n, 'Pressable')).find((n) => n.props.testID === id);
    expect(b).toBeDefined();
    await act(async () => b!.props.onPress());
  }
  expect(session.get().pendingRequest?.requestId).toBe(NEWER.requestId);
  expect(session.get().inAppRequest?.requestId).toBe(NEWER.requestId);
  await act(async () => screen.unmount());
});
