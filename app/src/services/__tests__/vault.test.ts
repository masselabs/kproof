import {statementFor} from './statusFixtures';
import {AppError} from '../../errors';
import {EMPTY_VAULT, VAULT_SERVICE, openVault, parseVault, withCard, withIdentity, withoutCard, withoutIdentity, writeVault, type KeychainPort} from '../vault';
import type {StoredCard} from '../importCard';

const PROMPT = {title: 't', cancel: 'c'};

function fakeKeychain(over: Partial<KeychainPort> = {}) {
  const items = new Map<string, {password: string; accessControl: string}>();
  const calls: string[] = [];
  const kc: KeychainPort = {
    getSupportedBiometryType: async () => 'FaceID',
    isPasscodeAuthAvailable: async () => true,
    hasGenericPassword: async ({service}) => items.has(service),
    getGenericPassword: async ({service}) => {
      calls.push('get');
      const it = items.get(service);
      return it ? {password: it.password} : false;
    },
    setGenericPassword: async (_u, password, {service, accessControl}) => {
      calls.push(`set:${accessControl}`);
      items.set(service, {password, accessControl});
      return {service};
    },
    resetGenericPassword: async ({service}) => items.delete(service),
    ...over,
  };
  return {kc, items, calls};
}

const card: StoredCard = {type: 'comrc_v1_5', importedAt: '2026-10-27T00:00:00.000Z', fields: {ci: 'C', name: 'N', birth: '19900101'}};

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  throw new Error('expected a failure');
}

describe('vault', () => {
  test('first run creates an empty vault, then reads it through the prompt', async () => {
    const {kc, calls} = fakeKeychain();
    expect(await openVault(kc, PROMPT)).toEqual(EMPTY_VAULT);
    expect(calls).toEqual(['set:BiometryCurrentSet', 'get']);
  });

  test('biometrics enrolled: BIOMETRY_CURRENT_SET; passcode only: DEVICE_PASSCODE', async () => {
    const bio = fakeKeychain();
    await writeVault(bio.kc, EMPTY_VAULT, null);
    expect(bio.items.get(VAULT_SERVICE)!.accessControl).toBe('BiometryCurrentSet');
    const pass = fakeKeychain({getSupportedBiometryType: async () => null});
    await writeVault(pass.kc, EMPTY_VAULT, null);
    expect(pass.items.get(VAULT_SERVICE)!.accessControl).toBe('DevicePasscode');
  });

  test('no device security is a blocker', async () => {
    const {kc, calls} = fakeKeychain({getSupportedBiometryType: async () => null, isPasscodeAuthAvailable: async () => false});
    expect(await codeOf(openVault(kc, PROMPT))).toBe('E4002');
    expect(await codeOf(writeVault(kc, EMPTY_VAULT, null))).toBe('E4002');
    expect(calls).toEqual([]);
  });

  test('a cancelled prompt leaves it locked', async () => {
    const {kc} = fakeKeychain({
      hasGenericPassword: async () => true,
      getGenericPassword: async () => Promise.reject(new Error('User canceled the operation.')),
    });
    expect(await codeOf(openVault(kc, PROMPT))).toBe('E4001');
  });

  test('an item that exists but cannot be read is E4003', async () => {
    const {kc} = fakeKeychain({hasGenericPassword: async () => true, getGenericPassword: async () => false});
    expect(await codeOf(openVault(kc, PROMPT))).toBe('E4003');
  });

  test('a corrupted vault is reported', async () => {
    const bad = [
      'not json',
      '[]',
      '{"v":2,"cards":[]}',
      '{"v":1}',
      '{"v":1,"cards":[{"type":"toString","importedAt":"x","fields":{}}]}',
      '{"v":1,"cards":[{"type":"comrc_v1_5","importedAt":"x","fields":{"ci":"c","name":"n"}}]}',
      '{"v":1,"cards":[{"type":"comrc_v1_5","importedAt":"x","fields":{"birth":"19900101"}}]}',
      '{"v":1,"cards":[{"type":"comrc_v1_5","importedAt":"x","fields":{"ci":"c","name":"n","birth":1}}]}',
      JSON.stringify({v: 1, cards: [card, card]}),
    ];
    for (const text of bad) {
      expect(() => parseVault(text)).toThrow(AppError);
      try {
        parseVault(text);
      } catch (err) {
        expect((err as AppError).code).toBe('E4003');
      }
    }
    // A card from the direct import holds no ci and is valid.
    expect(parseVault('{"v":1,"cards":[{"type":"comrc_v1_5","importedAt":"x","fields":{"name":"n","birth":"19900101","rrn":"9001011234567"}}]}').cards).toHaveLength(1);
    const {kc, items} = fakeKeychain();
    items.set(VAULT_SERVICE, {password: '{"v":1,"cards":"x"}', accessControl: 'BiometryCurrentSet'});
    expect(await codeOf(openVault(kc, PROMPT))).toBe('E4003');
  });

  test('a Keychain that cannot be queried is E4003, not a cancelled prompt', async () => {
    const {kc} = fakeKeychain({hasGenericPassword: async () => Promise.reject(new Error("Internal error when a required entitlement isn't present."))});
    expect(await codeOf(openVault(kc, PROMPT))).toBe('E4003');
  });

  test('a write that fails is E5001', async () => {
    const {kc} = fakeKeychain({setGenericPassword: async () => false});
    expect(await codeOf(writeVault(kc, EMPTY_VAULT, null))).toBe('E5001');
    const {kc: kc2} = fakeKeychain({setGenericPassword: async () => Promise.reject(new Error('disk'))});
    expect(await codeOf(writeVault(kc2, EMPTY_VAULT, null))).toBe('E5001');
  });

  test('Android: a write refused for want of a recent check prompts once and writes again', async () => {
    const reauth = {prompt: {title: 'save', cancel: 'cancel'}};
    let fails = 1;
    const prompts: string[] = [];
    const {kc, items} = fakeKeychain();
    items.set(VAULT_SERVICE, {password: JSON.stringify(EMPTY_VAULT), accessControl: 'BiometryCurrentSet'});
    const base = kc.setGenericPassword.bind(kc);
    kc.setGenericPassword = async (...a) => {
      if (fails-- > 0) throw new Error('Wrapped error: Keystore operation failed');
      return base(...a);
    };
    const get = kc.getGenericPassword.bind(kc);
    kc.getGenericPassword = async (o) => {
      prompts.push(o.authenticationPrompt.title);
      return get(o);
    };
    const v = withCard(EMPTY_VAULT, {type: 'comrc_v1_5', importedAt: 'x', fields: {name: 'n', birth: '19900101', rrn: '9001011234567'}} as never);
    await writeVault(kc, v, reauth);
    expect(prompts).toEqual(['save']);
    expect(JSON.parse(items.get(VAULT_SERVICE)!.password).cards).toHaveLength(1);
  });

  test('Android: a cancelled re-check is E4001 and a second refusal is E5001; no retry without a prompt or a stored vault', async () => {
    const reauth = {prompt: {title: 'save', cancel: 'cancel'}};
    const refuse = async () => Promise.reject(new Error('Keystore operation failed'));
    const a = fakeKeychain({setGenericPassword: refuse, getGenericPassword: async () => Promise.reject(new Error('cancel'))});
    a.items.set(VAULT_SERVICE, {password: '{}', accessControl: 'BiometryCurrentSet'});
    expect(await codeOf(writeVault(a.kc, EMPTY_VAULT, reauth))).toBe('E4001');
    const b = fakeKeychain({setGenericPassword: refuse});
    b.items.set(VAULT_SERVICE, {password: '{}', accessControl: 'BiometryCurrentSet'});
    expect(await codeOf(writeVault(b.kc, EMPTY_VAULT, reauth))).toBe('E5001');
    let promptsC = 0;
    const c = fakeKeychain({setGenericPassword: refuse, getGenericPassword: async () => { promptsC++; return false; }});
    c.items.set(VAULT_SERVICE, {password: '{}', accessControl: 'BiometryCurrentSet'});
    expect(await codeOf(writeVault(c.kc, EMPTY_VAULT, null))).toBe('E5001');
    const d = fakeKeychain({setGenericPassword: refuse, getGenericPassword: async () => { promptsC++; return false; }});
    expect(await codeOf(writeVault(d.kc, EMPTY_VAULT, reauth))).toBe('E5001');
    expect(promptsC).toBe(0);
  });

  test('round trip, replacing a card of the same type, and deleting a card', async () => {
    const {kc} = fakeKeychain();
    const v1 = withCard(EMPTY_VAULT, card);
    const v2 = withCard(v1, {...card, fields: {...card.fields, name: 'M'}});
    expect(v2.cards).toHaveLength(1);
    await writeVault(kc, v2, null);
    expect(await openVault(kc, PROMPT)).toEqual(v2);
    expect(withoutCard(v2, 'comrc_v1_5').cards).toEqual([]);
  });
});

describe('the server a card was imported through', () => {
  test('kept on the card and read back; a card without one reads as before', async () => {
    const {kc} = fakeKeychain();
    const here: StoredCard = {...card, importedFrom: 'https://api.example.test'};
    await writeVault(kc, withCard(EMPTY_VAULT, here), null);
    expect((await openVault(kc, PROMPT)).cards).toEqual([here]);
    expect('importedFrom' in parseVault(JSON.stringify({v: 1, cards: [card]})).cards[0]).toBe(false);
  });

  test.each([
    ['empty', ''],
    ['blank', ' '],
    ['plain http', 'http://api.example.test'],
    ['with a path', 'https://api.example.test/x'],
    ['with a trailing slash', 'https://api.example.test/'],
    ['upper case', 'https://API.example.test'],
    ['not an origin', 'api.example.test'],
    ['markup', '<script>alert(1)</script>'],
    ['a number', 1],
    ['null', null],
  ])('a malformed one (%s) is E4003', (_label, importedFrom) => {
    expect(() => parseVault(JSON.stringify({v: 1, cards: [{...card, importedFrom}]}))).toThrow(expect.objectContaining({code: 'E4003'}));
  });
});

describe('the phone identity verification in the vault item', () => {
  const identity = {
    statement: {
      v: 1 as const,
      keyId: 'identity-1',
      material: 'ab'.repeat(32),
      name: '홍길동',
      birth: '19900101',
      nationality: 'LOCAL',
      issuedAt: '2026-12-07T00:00:00.000Z',
      expiresAt: '2026-12-08T00:00:00.000Z',
    },
    signature: 'A'.repeat(86),
  };

  test('written and read back in the same item, with the same protection, through the same prompt', async () => {
    const {kc, items, calls} = fakeKeychain();
    await writeVault(kc, withIdentity(withCard(EMPTY_VAULT, card), identity), null);
    expect(items.size).toBe(1);
    expect(items.get(VAULT_SERVICE)!.accessControl).toBe('BiometryCurrentSet');
    expect(await openVault(kc, PROMPT)).toEqual({v: 1, cards: [card], identity});
    expect(calls.filter((c) => c === 'get')).toHaveLength(1);
  });

  test('adding or removing a card keeps it; a newer one replaces it; wiping to the empty vault drops it', () => {
    const v = withIdentity(EMPTY_VAULT, identity);
    expect(withCard(v, card).identity).toEqual(identity);
    expect(withoutCard(withCard(v, card), card.type).identity).toEqual(identity);
    const newer = {...identity, statement: {...identity.statement, expiresAt: '2026-12-09T00:00:00.000Z'}};
    expect(withIdentity(v, newer).identity).toEqual(newer);
    expect(EMPTY_VAULT.identity).toBeUndefined();
  });

  test('deleting it keeps every card; deleting from a vault without one is a no-op', () => {
    const license: StoredCard = {...card, type: 'comdl_v1_5'};
    const v = withIdentity(withCard(withCard(EMPTY_VAULT, card), license), identity);
    const after = withoutIdentity(v);
    expect(after).toEqual({v: 1, cards: v.cards});
    expect('identity' in after).toBe(false);
    expect(withoutIdentity(EMPTY_VAULT)).toEqual(EMPTY_VAULT);
    expect(parseVault(JSON.stringify(after))).toEqual(after);
  });

  test('the server it was verified by round-trips', async () => {
    const {kc} = fakeKeychain();
    const withOrigin = {...identity, origin: 'https://api.example.test'};
    await writeVault(kc, withIdentity(EMPTY_VAULT, withOrigin), null);
    expect((await openVault(kc, PROMPT)).identity).toEqual(withOrigin);
  });

  test('a vault without one reads as before', () => {
    expect(parseVault(JSON.stringify({v: 1, cards: []}))).toEqual(EMPTY_VAULT);
    expect('identity' in parseVault(JSON.stringify({v: 1, cards: []}))).toBe(false);
  });

  test.each([
    ['null', null],
    ['a string', 'x'],
    ['no signature', {statement: identity.statement}],
    ['a short signature', {...identity, signature: 'A'}],
    ['an extra key', {...identity, extra: 1}],
    ['a malformed statement', {...identity, statement: {...identity.statement, material: 'x'}}],
    ['a statement with an extra key', {...identity, statement: {...identity.statement, ci: 'x'}}],
  ])('a stored verification that is %s: E4003, never read as none', (_label, value) => {
    expect(() => parseVault(JSON.stringify({v: 1, cards: [], identity: value}))).toThrow(expect.objectContaining({code: 'E4003'}));
  });

  test('the E4003 detail carries no field value', () => {
    try {
      parseVault(JSON.stringify({v: 1, cards: [], identity: {...identity, statement: {...identity.statement, name: '홍길동\n'}}}));
    } catch (err) {
      expect((err as AppError).detail).not.toContain('홍길동');
      return;
    }
    throw new Error('expected E4003');
  });
});

describe('the credential ids and the status statement on a card', () => {
  test('kept on the card and read back; a card without them reads as before', async () => {
    const {kc} = fakeKeychain();
    const ids = ['vc-synthetic-0001', 'vc-synthetic-0002'];
    const kept: StoredCard = {...card, vcIds: ids, statusStatement: statementFor(ids, Date.UTC(2026, 11, 10))};
    await writeVault(kc, withCard(EMPTY_VAULT, kept), null);
    expect((await openVault(kc, PROMPT)).cards).toEqual([kept]);
    const plain = parseVault(JSON.stringify({v: 1, cards: [card]})).cards[0];
    expect('vcIds' in plain).toBe(false);
    expect('statusStatement' in plain).toBe(false);
  });

  test.each([
    ['empty list', []],
    ['nine ids', Array.from({length: 9}, (_, i) => `vc-${i}`)],
    ['a duplicate', ['vc-a', 'vc-a']],
    ['a blank id', [' ']],
    ['markup', ['<b>']],
    ['a number', [1]],
    ['not a list', 'vc-a'],
    ['null', null],
  ])('malformed ids (%s) are E4003', (_label, vcIds) => {
    expect(() => parseVault(JSON.stringify({v: 1, cards: [{...card, vcIds}]}))).toThrow(expect.objectContaining({code: 'E4003'}));
  });

  test('a statement that does not fit is left off and the card kept: it gets a new one at the next check', () => {
    const ids = ['vc-synthetic-0001', 'vc-synthetic-0002'];
    const st = statementFor(ids, Date.UTC(2026, 11, 10));
    for (const bad of [
      {...st, signatures: st.signatures.slice(0, 1)},
      {...st, keyId: 'A'.repeat(43)},
      {...st, notAfter: '2026-12-16'},
      {...st, extra: 1},
      'x',
      null,
    ]) {
      const read = parseVault(JSON.stringify({v: 1, cards: [{...card, vcIds: ids, statusStatement: bad}]})).cards[0];
      expect(read.vcIds).toEqual(ids);
      expect(read.statusStatement).toBeUndefined();
    }
    // signatures for other ids than the card's: a statement for two credentials on a one-credential card
    expect(parseVault(JSON.stringify({v: 1, cards: [{...card, vcIds: ids.slice(0, 1), statusStatement: st}]})).cards[0].statusStatement).toBeUndefined();
    // a statement on a card without ids is not kept
    expect(parseVault(JSON.stringify({v: 1, cards: [{...card, statusStatement: st}]})).cards[0].statusStatement).toBeUndefined();
  });

  test('a mark written by the earlier per-proof check is ignored, the card kept', () => {
    const read = parseVault(JSON.stringify({v: 1, cards: [{...card, vcIds: ['vc-a'], notValidSince: '2026-12-10T01:02:03.000Z'}]})).cards[0];
    expect('notValidSince' in read).toBe(false);
    expect(read.vcIds).toEqual(['vc-a']);
  });
});
