/**
 * The status check overlay (ui/StatusCheckOverlay.tsx), with React Native
 * stood in for and fake timers.
 *
 * EDGE-CASE MATRIX → coverage
 *   boundary  → a check answered at once still shows "checking" for MIN_CHECKING_MS, then
 *               "valid" for VALID_MS, then nothing; one ms short of each is still the step before
 *   boundary  → a check slower than MIN_CHECKING_MS goes to "valid" as soon as it ends
 *   failure   → a failed check closes the overlay at once (the card says "needs a check")
 *   failure   → a revoked ID closes it at once (the error sheet explains; no stacked sheets)
 *   empty     → nothing due (no check started, result absent): never shown
 *   race      → a second check starting during "valid" goes back to "checking" and the
 *               first check's timers do not hide it
 *   UTF-8     → both languages carry their own words
 *   N/A authz / hostile / large input: no input on this element
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

jest.mock('react-native', () => {
  const R = require('react');
  return {
    View: 'View',
    Text: 'Text',
    ActivityIndicator: 'ActivityIndicator',
    Modal: ({visible, children}: {visible: boolean; children: unknown}) => (visible ? R.createElement('Modal', null, children) : null),
    StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
  };
});
jest.mock('react-native-svg', () => ({__esModule: true, default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect', SvgXml: 'SvgXml'}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));

import i18n from '../../i18n';
import {session} from '../../state/session';
import {MIN_CHECKING_MS, StatusCheckOverlay, VALID_MS} from '../StatusCheckOverlay';

const shown = (root: ReactTestRenderer): 'checking' | 'valid' | null => {
  const ids = root.root.findAll((n) => typeof n.props.testID === 'string' && (n.type as unknown) === 'View').map((n) => n.props.testID as string);
  if (ids.includes('status-overlay-valid')) return 'valid';
  if (ids.includes('status-overlay-checking')) return 'checking';
  return null;
};
const text = (root: ReactTestRenderer): string =>
  root.root
    .findAll((n) => (n.type as unknown) === 'Text')
    .map((n) => [n.props.children].flat(3).filter((c) => typeof c === 'string').join(''))
    .join(' | ');

async function mount(): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(StatusCheckOverlay));
  });
  return root;
}
const set = (s: Parameters<typeof session.setStatusCheck>[0]) => act(() => session.setStatusCheck(s));
const advance = (ms: number) => act(() => void jest.advanceTimersByTime(ms));

beforeEach(async () => {
  jest.useFakeTimers();
  await i18n.changeLanguage('ko');
  session.setStatusCheck({checking: false, failed: []});
});
afterEach(() => jest.useRealTimers());

it('nothing due: never shown', async () => {
  const root = await mount();
  expect(shown(root)).toBeNull();
  await set({checking: false, failed: []});
  expect(shown(root)).toBeNull();
});

it('a quick valid check: checking for the minimum, then valid, then gone', async () => {
  const root = await mount();
  await set({checking: true, failed: []});
  expect(shown(root)).toBe('checking');
  expect(root.root.findAll((n) => (n.type as unknown) === 'ActivityIndicator')).toHaveLength(1);
  expect(text(root)).toContain('신분증 유효성 확인 중');
  await set({checking: false, failed: [], result: 'valid'});
  await advance(MIN_CHECKING_MS - 1);
  expect(shown(root)).toBe('checking');
  await advance(1);
  expect(shown(root)).toBe('valid');
  expect(text(root)).toContain('유효한 신분증입니다');
  await advance(VALID_MS - 1);
  expect(shown(root)).toBe('valid');
  await advance(1);
  expect(shown(root)).toBeNull();
});

it('a slow valid check goes to valid as soon as it ends', async () => {
  const root = await mount();
  await set({checking: true, failed: []});
  await advance(MIN_CHECKING_MS + 5000);
  expect(shown(root)).toBe('checking');
  await set({checking: false, failed: [], result: 'valid'});
  await advance(0);
  expect(shown(root)).toBe('valid');
});

it.each(['failed', 'revoked'] as const)('a %s check closes it at once', async (result) => {
  const root = await mount();
  await set({checking: true, failed: []});
  await set({checking: false, failed: result === 'failed' ? ['comrc_v1_5'] : [], result});
  expect(shown(root)).toBeNull();
  await advance(MIN_CHECKING_MS + VALID_MS);
  expect(shown(root)).toBeNull();
});

it('a new check during "valid" shows checking again and is not hidden by the old timers', async () => {
  const root = await mount();
  await set({checking: true, failed: []});
  await set({checking: false, failed: [], result: 'valid'});
  await advance(MIN_CHECKING_MS);
  expect(shown(root)).toBe('valid');
  await set({checking: true, failed: []});
  expect(shown(root)).toBe('checking');
  await advance(VALID_MS * 3);
  expect(shown(root)).toBe('checking');
});

it('English words', async () => {
  await i18n.changeLanguage('en');
  const root = await mount();
  await set({checking: true, failed: []});
  expect(text(root)).toContain('Checking your ID');
});

it('an import\'s check is quiet: no overlay', async () => {
  const root = await mount();
  await set({checking: true, failed: [], quiet: true});
  expect(shown(root)).toBeNull();
});

it('steps aside while the error sheet is shown, and is not a native Modal', async () => {
  const root = await mount();
  await set({checking: true, failed: []});
  expect(shown(root)).toBe('checking');
  expect(root.root.findAll((n) => (n.type as unknown) === 'Modal')).toHaveLength(0);
  await act(() => session.showError('E3001', 'x'));
  expect(shown(root)).toBeNull();
  await act(() => session.clearError());
  expect(shown(root)).toBe('checking');
});
