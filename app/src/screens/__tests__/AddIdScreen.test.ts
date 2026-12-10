/// <reference types="node" />
/**
 * The add-ID picker, with React Native, the Keychain, the server and the mobile
 * ID app stood in for. The real import flow runs; the server's session request
 * is the spy that shows which service code the chosen card type was sent with.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → the picker lists exactly the card types the environment row maps, in display order
 *   integrity → the shipped staging row offers the resident card and the driver licence
 *   integrity → a type already stored is shown, disabled, and cannot be picked; the other type still imports
 *   boundary  → every offered type stored: no row can be picked, the button says so and stays disabled
 *   race      → a pick whose type arrives in the vault before Open is dropped; nothing is sent
 *   race      → deleting a stored card while the picker is open makes its row pickable again
 *   contract  → each offered type, once picked, sends ITS code in the session request
 *   contract  → picking a different type changes the code sent (a request ignoring the choice fails)
 *   integrity → the ID app returning another card type is E6007 naming both; nothing stored
 *   empty     → nothing picked: the button is disabled and nothing is sent
 *   UTF-8     → both languages render the offered names
 *   N/A authz / large input: no roles and no free-text input on this screen
 */
import type {IdImportDeps} from '../../services/idImport';
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';
import type {IdImportRow} from '../../config/env';

const mockGoBack = jest.fn();
let mockRow: IdImportRow | null = null;
let mockDeps: IdImportDeps | null = null;
let mockWrites: string[] = [];

jest.mock('react-native', () => {
  const R = require('react');
  return {
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
    Modal: ({visible, children}: {visible: boolean; children: unknown}) => (visible ? R.createElement('Modal', null, children) : null),
    StyleSheet: {create: (s: unknown) => s, absoluteFill: {}, absoluteFillObject: {}},
  };
});
jest.mock('react-native-svg', () => ({__esModule: true, default: 'Svg', Svg: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect', SvgXml: 'SvgXml'}));
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));
let mockRouteParams: {replace: string} | undefined;
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({goBack: mockGoBack}), useRoute: () => ({params: mockRouteParams})}));
jest.mock('../../config/buildEnv', () => {
  const actual = jest.requireActual('../../config/env');
  return {
    currentEnv: () => {
      const row = actual.getEnv('staging');
      return mockRow === null ? row : {...row, idImport: mockRow};
    },
  };
});
const mockStatusRun = jest.fn(async (_reason: string) => undefined);
jest.mock('../../app/deps', () => ({idImportDeps: () => mockDeps, statusCheck: {run: (reason: string) => mockStatusRun(reason)}, writeReauth: () => null}));
jest.mock('../../services/keychainAdapter', () => ({
  keychain: {
    getSupportedBiometryType: async () => 'FaceID',
    isPasscodeAuthAvailable: async () => true,
    hasGenericPassword: async () => true,
    getGenericPassword: async () => false,
    setGenericPassword: async (_user: string, password: string) => {
      mockWrites.push(password);
      return {};
    },
    resetGenericPassword: async () => true,
  },
}));

import i18n from '../../i18n';
import {session} from '../../state/session';
import {fakeIdApp, fakeServer, FakeSessionKey, IDENTITY, NO_ATTESTATION} from '../../services/__tests__/idAppFake';
import {AddIdScreen} from '../AddIdScreen';

const TWO_TYPES: IdImportRow = {
  serverOrigin: 'https://server.test',
  services: {comdl_v1_5: 'kproof.test-dl', comrc_v1_5: 'kproof.1'},
  android: {idAppScheme: 'mobileid', idAppPackage: 'kr.go.mobileid.tbe', walletScheme: null, walletPackage: null},
  ios: {idAppScheme: 'tMobileID'},
  ciSlotPrecedence: ['name_birth_rrn', 'ci', 'name_birth_test'],
};

const CREDENTIAL_FOR = {comrc_v1_5: 'identitycard', comdl_v1_5: 'mdriverlic'} as const;

/** Wires the real import flow to a fake server and a fake ID app that returns `returns`. */
function wire(row: IdImportRow, returns: keyof typeof CREDENTIAL_FOR) {
  mockRow = row;
  const srv = fakeServer();
  const idApp = fakeIdApp({credentials: [{...IDENTITY, code: CREDENTIAL_FOR[returns]}]});
  mockDeps = {row, fetch: srv.fetch, sessionKey: new FakeSessionKey(), idApp, attestation: NO_ATTESTATION, now: () => Date.parse('2026-11-06T04:30:00Z'), log: () => {}, whenActive: async () => {}, sleep: async () => {}};
  return {srv, idApp};
}

function isHost(n: ReactTestInstance, name: string): boolean {
  return (n.type as unknown) === name;
}

function choices(root: ReactTestRenderer): string[] {
  return root.root
    .findAll((n) => isHost(n, 'Pressable') && typeof n.props.testID === 'string' && n.props.testID.startsWith('addid-choice-'))
    .map((n) => String(n.props.testID).replace('addid-choice-', ''));
}

function pressable(root: ReactTestRenderer, pick: (n: ReactTestInstance) => boolean): ReactTestInstance {
  const found = root.root.findAll((n) => isHost(n, 'Pressable') && pick(n));
  if (found.length !== 1) throw new Error(`expected one pressable, found ${found.length}`);
  return found[0];
}

function openButton(root: ReactTestRenderer): ReactTestInstance {
  return pressable(root, (n) => n.props.accessibilityRole === 'button' && n.props.testID === undefined && n.props.accessibilityLabel === undefined);
}

function textOf(node: ReactTestInstance): string {
  return node
    .findAll((n) => isHost(n, 'Text'))
    .map((n) => n.children.filter((c) => typeof c === 'string').join(''))
    .join(' ');
}

async function render(): Promise<ReactTestRenderer> {
  let root: ReactTestRenderer | undefined;
  await act(async () => {
    root = create(React.createElement(AddIdScreen));
  });
  return root!;
}

async function pickAndOpen(root: ReactTestRenderer, key: string): Promise<void> {
  await act(async () => {
    pressable(root, (n) => n.props.testID === `addid-choice-${key}`).props.onPress();
  });
  await act(async () => {
    await openButton(root).props.onPress();
  });
}

beforeEach(async () => {
  mockRow = null;
  mockDeps = null;
  mockWrites = [];
  mockGoBack.mockReset();
  mockStatusRun.mockClear();
  mockRouteParams = undefined;
  session.clearError();
  session.unlocked({v: 1, cards: []});
  await i18n.changeLanguage('ko');
});

describe('the picker', () => {
  it('the shipped staging row offers the resident card and the driver licence', async () => {
    const root = await render();
    expect(choices(root)).toEqual(['comrc_v1_5', 'comdl_v1_5']);
  });

  it.each(['ko', 'en'] as const)('lists exactly the mapped types, in display order (%s)', async (lang) => {
    await i18n.changeLanguage(lang);
    mockRow = TWO_TYPES;
    const root = await render();
    expect(choices(root)).toEqual(['comrc_v1_5', 'comdl_v1_5']);
    const text = textOf(root.root);
    expect(text).toContain(i18n.t('cardTypes.comrc_v1_5.name'));
    expect(text).toContain(i18n.t('cardTypes.comdl_v1_5.name'));
    for (const hidden of ['comnh_v1_5', 'comdc_v1_5', 'coresidence_v1_5'] as const) expect(text).not.toContain(i18n.t(`cardTypes.${hidden}.name`));
  });

  it('nothing picked: the open button is disabled and nothing is sent', async () => {
    const {srv} = wire(TWO_TYPES, 'comrc_v1_5');
    const root = await render();
    expect(openButton(root).props.disabled).toBe(true);
    await act(async () => {
      await openButton(root).props.onPress();
    });
    expect(srv.calls).toHaveLength(0);
  });
});

const STORED = (type: 'comrc_v1_5' | 'comdl_v1_5') => ({type, importedAt: '2026-11-25T09:00:00Z', fields: {name: '홍길동', birth: '19900101'}});

function row(root: ReactTestRenderer, key: string): ReactTestInstance {
  return pressable(root, (n) => n.props.testID === `addid-choice-${key}`);
}

describe('a type already stored', () => {
  it.each(['ko', 'en'] as const)('is shown disabled with the replace note and cannot be picked (%s)', async (lang) => {
    await i18n.changeLanguage(lang);
    const {srv} = wire(TWO_TYPES, 'comrc_v1_5');
    session.unlocked({v: 1, cards: [STORED('comrc_v1_5')]});
    const root = await render();
    expect(choices(root)).toEqual(['comrc_v1_5', 'comdl_v1_5']);
    expect(row(root, 'comrc_v1_5').props.disabled).toBe(true);
    expect(row(root, 'comrc_v1_5').props.accessibilityState).toEqual({selected: false, disabled: true});
    expect(textOf(row(root, 'comrc_v1_5'))).toContain(i18n.t('addId.already'));
    expect(row(root, 'comdl_v1_5').props.disabled).toBe(false);
    // Even if a press reaches the row, it does not become the pick.
    await act(async () => {
      row(root, 'comrc_v1_5').props.onPress();
    });
    expect(row(root, 'comrc_v1_5').props.accessibilityState.selected).toBe(false);
    expect(openButton(root).props.disabled).toBe(true);
    await act(async () => {
      await openButton(root).props.onPress();
    });
    expect(srv.calls).toHaveLength(0);
  });

  it('opened to add a stored card again (replace), that type is offered and already chosen', async () => {
    const {srv} = wire(TWO_TYPES, 'comrc_v1_5');
    session.unlocked({v: 1, cards: [STORED('comrc_v1_5')]});
    mockRouteParams = {replace: 'comrc_v1_5'};
    const root = await render();
    expect(row(root, 'comrc_v1_5').props.disabled).toBe(false);
    expect(row(root, 'comrc_v1_5').props.accessibilityState.selected).toBe(true);
    expect(openButton(root).props.disabled).toBe(false);
    void srv;
  });

  it('leaves the other type importable, and both end up stored', async () => {
    const {srv} = wire(TWO_TYPES, 'comdl_v1_5');
    session.unlocked({v: 1, cards: [STORED('comrc_v1_5')]});
    const root = await render();
    await pickAndOpen(root, 'comdl_v1_5');
    expect(srv.calls.filter((c) => c.path === '/sp/v1/sessions')[0].body.svcCode).toBe('kproof.test-dl');
    expect(session.get().error).toBeNull();
    expect(session.get().vault?.cards.map((c) => c.type).sort()).toEqual(['comdl_v1_5', 'comrc_v1_5']);
  });

  it('every offered type stored: nothing can be picked and the button says so', async () => {
    const {srv} = wire(TWO_TYPES, 'comrc_v1_5');
    session.unlocked({v: 1, cards: [STORED('comrc_v1_5'), STORED('comdl_v1_5')]});
    const root = await render();
    expect(row(root, 'comrc_v1_5').props.disabled).toBe(true);
    expect(row(root, 'comdl_v1_5').props.disabled).toBe(true);
    expect(openButton(root).props.disabled).toBe(true);
    expect(textOf(openButton(root))).toBe(i18n.t('addId.allAdded'));
    await act(async () => {
      await openButton(root).props.onPress();
    });
    expect(srv.calls).toHaveLength(0);
  });

  it('a pick whose type reaches the vault before Open is dropped', async () => {
    const {srv} = wire(TWO_TYPES, 'comdl_v1_5');
    const root = await render();
    await act(async () => {
      row(root, 'comdl_v1_5').props.onPress();
    });
    expect(openButton(root).props.disabled).toBe(false);
    await act(async () => {
      session.setVault({v: 1, cards: [STORED('comdl_v1_5')]});
    });
    expect(openButton(root).props.disabled).toBe(true);
    await act(async () => {
      await openButton(root).props.onPress();
    });
    expect(srv.calls).toHaveLength(0);
  });

  it('deleting the stored card while the picker is open makes its row pickable again', async () => {
    wire(TWO_TYPES, 'comrc_v1_5');
    session.unlocked({v: 1, cards: [STORED('comrc_v1_5')]});
    const root = await render();
    expect(row(root, 'comrc_v1_5').props.disabled).toBe(true);
    await act(async () => {
      session.setVault({v: 1, cards: []});
    });
    expect(row(root, 'comrc_v1_5').props.disabled).toBe(false);
    expect(textOf(row(root, 'comrc_v1_5'))).toContain(i18n.t('addId.sourceApp'));
  });
});

describe('the session request carries the picked type\'s service code', () => {
  it.each([
    ['comrc_v1_5', 'kproof.1'],
    ['comdl_v1_5', 'kproof.test-dl'],
  ] as const)('picking %s sends %s and stores that card', async (key, code) => {
    const {srv} = wire(TWO_TYPES, key);
    const root = await render();
    await pickAndOpen(root, key);
    const sessions = srv.calls.filter((c) => c.path === '/sp/v1/sessions');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].body.svcCode).toBe(code);
    expect(session.get().error).toBeNull();
    expect(session.get().vault?.cards.map((c) => c.type)).toEqual([key]);
    expect(mockWrites).toHaveLength(1);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    // the new card's first status statement is asked for right away
    expect(mockStatusRun).toHaveBeenCalledWith('import');
  });

  it('the ID app returning another type is E6007 naming both; nothing is stored', async () => {
    const {srv} = wire(TWO_TYPES, 'comrc_v1_5');
    const root = await render();
    await pickAndOpen(root, 'comdl_v1_5');
    expect(srv.calls.filter((c) => c.path === '/sp/v1/sessions')[0].body.svcCode).toBe('kproof.test-dl');
    const error = session.get().error;
    expect(error?.code).toBe('E6007');
    expect(error?.detail).toContain(i18n.t('cardTypes.comdl_v1_5.name'));
    expect(error?.detail).toContain(i18n.t('cardTypes.comrc_v1_5.name'));
    expect(session.get().vault?.cards).toEqual([]);
    expect(mockWrites).toHaveLength(0);
    expect(mockGoBack).not.toHaveBeenCalled();
  });
});
