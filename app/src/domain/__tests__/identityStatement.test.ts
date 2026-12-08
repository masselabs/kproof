import {
  canonicalStatement,
  identityGate,
  identityStatus,
  IdentityStatementError,
  parseIdentityRecord,
  parseStatement,
  prefillFor,
  STATEMENT_KEYS,
  statementFromWire,
} from '../identityStatement';
import {Es256Error, publicKeyFromJwk, verifyEs256} from '../es256';
import {utf8Encode} from '../bytes';
import {keyPair, MATERIAL, NOW, statement} from '../../services/__tests__/identityFixtures';

function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(IdentityStatementError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('the statement shape', () => {
  test('the canonical key order is the sorted order', () => {
    expect([...STATEMENT_KEYS]).toEqual([...STATEMENT_KEYS].sort());
  });

  test('a well-formed statement parses unchanged (ISO times and Unix seconds)', () => {
    const iso = statement();
    expect(parseStatement(iso)).toEqual(iso);
    const secs = statement({issuedAt: 1765065600, expiresAt: 1765152000});
    expect(parseStatement(secs)).toEqual(secs);
  });

  test.each([
    ['not an object', null],
    ['an array', []],
    ['a string', 'x'],
    ['v 2', statement({v: 2})],
    ['v "1"', statement({v: '1'})],
    ['material of 63 characters', statement({material: MATERIAL.slice(1)})],
    ['material of 65 characters', statement({material: `${MATERIAL}0`})],
    ['material not hex', statement({material: 'z'.repeat(64)})],
    ['empty name', statement({name: ''})],
    ['whitespace-only name', statement({name: '   '})],
    ['ideographic-space name', statement({name: '　'})],
    ['name with a newline', statement({name: '홍\n길동'})],
    ['name with a tab', statement({name: '홍\t길동'})],
    ['name with a C1 control', statement({name: '홍\u0085길동'})],
    ['name of 65 bytes', statement({name: 'a'.repeat(65)})],
    ['null name', statement({name: null})],
    ['birth not a date', statement({birth: '19900230'})],
    ['birth with dashes', statement({birth: '1990-01-01'})],
    ['empty nationality', statement({nationality: ''})],
    ['nationality with markup', statement({nationality: '<b>'})],
    ['keyId empty', statement({keyId: ''})],
    ['keyId with a space', statement({keyId: 'a b'})],
    ['ISO time without milliseconds', statement({issuedAt: '2026-12-06T23:59:00Z'})],
    ['ISO time with an offset', statement({issuedAt: '2026-12-07T08:59:00.000+09:00'})],
    ['impossible ISO time', statement({expiresAt: '2026-02-30T00:00:00.000Z'})],
    ['seconds as a fraction', statement({issuedAt: 1.5, expiresAt: 2})],
    ['milliseconds sent as seconds', statement({issuedAt: NOW - 60_000, expiresAt: NOW + 60_000})],
    ['negative seconds', statement({issuedAt: -1, expiresAt: 10})],
    ['one time a string, the other a number', statement({expiresAt: 1765152000})],
    ['expiresAt equal to issuedAt', statement({issuedAt: '2026-12-07T00:00:00.000Z', expiresAt: '2026-12-07T00:00:00.000Z'})],
    ['expiresAt before issuedAt', statement({issuedAt: '2026-12-08T00:00:00.000Z', expiresAt: '2026-12-07T00:00:00.000Z'})],
  ])('refused: %s', (_label, value) => {
    refusal(() => parseStatement(value));
  });

  test.each(['v', 'keyId', 'material', 'name', 'birth', 'nationality', 'issuedAt', 'expiresAt'])('refused: %s missing', (key) => {
    const s = {...statement()} as Record<string, unknown>;
    delete s[key];
    expect(refusal(() => parseStatement(s))).toContain(key);
  });

  test('extra keys are refused, __proto__ / constructor / toString included', () => {
    for (const extra of ['ci', '__proto__', 'constructor', 'toString']) {
      const text = JSON.stringify(statement()).replace(/^\{/, `{${JSON.stringify(extra)}:1,`);
      refusal(() => parseStatement(JSON.parse(text)));
    }
  });

  test('Korean, Latin with spaces, emoji and markup- or SQL-shaped names are data', () => {
    for (const name of ['홍길동', 'HONG GIL DONG', 'Kim 😀 김', "<script>x</script>", "x' OR 1=1 --", '%_\\']) {
      expect(parseStatement(statement({name})).name).toBe(name);
    }
  });

  test('no refusal message carries a field value', () => {
    const values = ['홍길동비밀', '19900230', 'zz'.repeat(32)];
    for (const msg of [
      refusal(() => parseStatement(statement({name: '홍길동비밀\n'}))),
      refusal(() => parseStatement(statement({birth: '19900230'}))),
      refusal(() => parseStatement(statement({material: 'zz'.repeat(32)}))),
    ]) {
      for (const v of values) expect(msg).not.toContain(v);
    }
  });
});

describe('canonical bytes', () => {
  test('sorted keys, compact, UTF-8; equal to sorting the object and JSON.stringify', () => {
    const s = statement({name: 'Kim 😀 김 "q" \\'});
    const sorted = Object.fromEntries(Object.entries(s).sort(([a], [b]) => (a < b ? -1 : 1)));
    expect(canonicalStatement(s)).toBe(JSON.stringify(sorted));
    expect(canonicalStatement(s).startsWith('{"birth":"19900101","expiresAt":')).toBe(true);
  });

  test('statement as canonical text is accepted; text in another key order or with spaces is refused', () => {
    const s = statement();
    expect(statementFromWire(canonicalStatement(s))).toEqual(s);
    refusal(() => statementFromWire(JSON.stringify(s)));
    refusal(() => statementFromWire(JSON.stringify(JSON.parse(canonicalStatement(s)), null, 1)));
    refusal(() => statementFromWire('{'));
    refusal(() => statementFromWire('x'.repeat(16_385)));
  });
});

describe('ES256 against Node\'s own signatures', () => {
  const key = keyPair();
  const pub = publicKeyFromJwk(key.entry.jwk);
  const msg = utf8Encode(canonicalStatement(statement()));

  test('an honest signature verifies, every time (high-S and low-S alike)', () => {
    for (let i = 0; i < 20; i++) expect(verifyEs256(pub, msg, key.sign(msg))).toBe(true);
  });

  test('a flipped message byte, a flipped signature byte, or another key: false', () => {
    const sig = key.sign(msg);
    const other = Uint8Array.from(msg);
    other[5] ^= 1;
    expect(verifyEs256(pub, other, sig)).toBe(false);
    const flipped = (sig[10] === 'A' ? 'B' : 'A');
    expect(verifyEs256(pub, msg, sig.slice(0, 10) + flipped + sig.slice(11))).toBe(false);
    expect(verifyEs256(publicKeyFromJwk(keyPair().entry.jwk), msg, sig)).toBe(false);
  });

  test('a signature that is not 64 bytes of base64url throws', () => {
    for (const bad of ['', 'A'.repeat(85), 'A'.repeat(87), `${'A'.repeat(84)}==`, '+'.repeat(86)]) {
      expect(() => verifyEs256(pub, msg, bad)).toThrow(Es256Error);
    }
  });

  test('keys that are not public P-256 points are refused', () => {
    const jwk = key.entry.jwk;
    for (const bad of [
      null,
      [],
      {...jwk, kty: 'RSA'},
      {...jwk, crv: 'P-384'},
      {...jwk, d: 'AAAA'},
      {...jwk, x: jwk.x.slice(1)},
      {...jwk, y: undefined},
      {...jwk, y: jwk.x}, // not on the curve
    ]) {
      expect(() => publicKeyFromJwk(bad)).toThrow(Es256Error);
    }
  });
});

const ORIGIN = 'https://api.example.test';

describe('status against the device clock', () => {
  const record = (expiresAt: string) => ({statement: statement({issuedAt: '2026-12-01T00:00:00.000Z', expiresAt}), signature: 'A'.repeat(86), origin: ORIGIN});

  test('none / valid / expired, with expiresAt exactly now expired', () => {
    expect(identityStatus(undefined, NOW, ORIGIN)).toEqual({kind: 'none'});
    expect(identityStatus(record(new Date(NOW + 1000).toISOString()), NOW, ORIGIN)).toEqual({kind: 'valid', expiresAtMs: NOW + 1000});
    expect(identityStatus(record(new Date(NOW).toISOString()), NOW, ORIGIN).kind).toBe('expired');
    expect(identityStatus(record(new Date(NOW - 1000).toISOString()), NOW, ORIGIN).kind).toBe('expired');
    expect(identityStatus(record(new Date(NOW + 1).toISOString()), NOW, ORIGIN).kind).toBe('valid');
  });

  test('Unix seconds read the same as the ISO time', () => {
    const secs = {statement: statement({issuedAt: NOW / 1000 - 60, expiresAt: NOW / 1000 + 1}), signature: 'A'.repeat(86), origin: ORIGIN};
    expect(identityStatus(secs, NOW, ORIGIN)).toEqual({kind: 'valid', expiresAtMs: NOW + 1000});
  });

  test('the gate: none, expired, another person, the holder', () => {
    const card = {name: '홍길동', birth: '19900101'};
    const valid = record(new Date(NOW + 60_000).toISOString());
    expect(identityGate(undefined, card, NOW, ORIGIN)).toEqual({kind: 'needed', status: 'none'});
    expect(identityGate(record(new Date(NOW).toISOString()), card, NOW, ORIGIN)).toEqual({kind: 'needed', status: 'expired'});
    expect(identityGate(valid, {...card, birth: '19900102'}, NOW, ORIGIN)).toEqual({kind: 'mismatch'});
    expect(identityGate(valid, {birth: '19900101'}, NOW, ORIGIN)).toEqual({kind: 'mismatch'});
    expect(identityGate(valid, card, NOW, ORIGIN)).toEqual({kind: 'ok', material: MATERIAL, expiresAtMs: NOW + 60_000});
  });

  test('a record verified by another server, or with no server recorded, is none here', () => {
    const valid = record(new Date(NOW + 60_000).toISOString());
    const {origin: _drop, ...noOrigin} = valid;
    for (const other of ['https://stg-api.example.test', 'http://api.example.test', `${ORIGIN}/`, ORIGIN.toUpperCase()]) {
      expect(identityStatus({...valid, origin: other}, NOW, ORIGIN)).toEqual({kind: 'none'});
      expect(identityGate({...valid, origin: other}, {name: '홍길동', birth: '19900101'}, NOW, ORIGIN)).toEqual({kind: 'needed', status: 'none'});
    }
    expect(identityStatus(noOrigin, NOW, ORIGIN)).toEqual({kind: 'none'});
    expect(identityStatus(valid, NOW, ORIGIN).kind).toBe('valid');
  });
});

describe('stored record', () => {
  test('round trip; malformed records are refused', () => {
    const rec = {statement: statement(), signature: 'A'.repeat(86)};
    expect(parseIdentityRecord(JSON.parse(JSON.stringify(rec)))).toEqual(rec);
    for (const bad of [null, {statement: statement()}, {...rec, signature: 'A'}, {...rec, extra: 1}, {...rec, statement: {...statement(), v: 2}}]) {
      refusal(() => parseIdentityRecord(bad));
    }
  });

  test('the server it was verified by is kept; a malformed one refuses the record', () => {
    const rec = {statement: statement(), signature: 'A'.repeat(86), origin: ORIGIN};
    expect(parseIdentityRecord(JSON.parse(JSON.stringify(rec)))).toEqual(rec);
    for (const origin of ['', ' ', 'http://api.example.test', `${ORIGIN}/`, `${ORIGIN}/path`, 'https://API.example.test', 'api.example.test', '<script>', 1, null]) {
      refusal(() => parseIdentityRecord({...rec, origin}));
    }
  });
});

describe('prefill', () => {
  const card = (name: string, birth: string) => ({fields: {name, birth}});

  test('no card: nothing', () => {
    expect(prefillFor([])).toBeNull();
  });

  test('one card, or several naming the same person (NFD and NFC alike): that person, NFC', () => {
    expect(prefillFor([card('홍길동', '19900101')])).toEqual({name: '홍길동', birth: '19900101'});
    expect(prefillFor([card('홍길동'.normalize('NFD'), '19900101'), card('홍길동', '19900101')])).toEqual({name: '홍길동', birth: '19900101'});
  });

  test('cards that disagree on the name or the birth date: nothing', () => {
    expect(prefillFor([card('홍길동', '19900101'), card('김철수', '19900101')])).toBeNull();
    expect(prefillFor([card('홍길동', '19900101'), card('홍길동', '19900102')])).toBeNull();
    expect(prefillFor([card('홍길동', '19900101'), card('홍 길동', '19900101')])).toBeNull();
  });
});
