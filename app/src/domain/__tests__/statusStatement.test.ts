import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {fromHex, toHex} from '../bytes';
import {
  isStatusDate,
  kstDate,
  lowSSignature,
  parseCardStatusStatement,
  statementValidOn,
  statusKeyId,
  statusMessage,
  statusProofParts,
  StatusStatementError,
  verifyStatusStatement,
  STATUS_MSG_BYTES,
} from '../statusStatement';
import {signStatus, statementFor, STATUS_KEY_ID, STATUS_PUBLIC, STATUS_SECRET} from '../../services/__tests__/statusFixtures';

const VC = 'urn:uuid:3f1c2a9e-0000-4000-8000-000000000001';
const IDS = ['vc-synthetic-0001', 'vc-synthetic-0002'];
const kstMidnight = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - 9 * 3600_000;
const N = p256.Point.CURVE().n;

describe('status_msg', () => {
  test('is 56 bytes: tag, sha256(id), not_before and not_after as u32 big-endian', () => {
    const msg = statusMessage(VC, '20261210', '20261216');
    expect(msg).toHaveLength(STATUS_MSG_BYTES);
    expect(STATUS_MSG_BYTES).toBe(56);
    // 20261210 = 0x0135295a, 20261216 = 0x01352960
    expect(toHex(msg)).toBe(
      '6b70726f6f662d7374617475732d7631' +
        '2b7b1f8807fca1c7508cc1056fc5aa0f025e561973c5b85e6c10253fecfe3e56' +
        '0135295a' +
        '01352960',
    );
    expect(toHex(statusMessage('신분증-vc', '20261210', '20261216').subarray(16, 48))).toBe('0c82fb731f009e40c881666439c3711420c7953c33ec9cfcb976bc31eb45dd72');
  });

  // circuits/mdl/kr-issuer-sig/src/vectors.nr status_key_and_message_match_the_generator.
  test('sha256 of the message for the library VC id, window 20261201..20261231, is the circuit vector', () => {
    expect(toHex(sha256(statusMessage('a1b2c3d4-0000-4000-8000-0000000000a1', '20261201', '20261231')))).toBe(
      '665b7f20801b78a3ece0756755736682bfaaf23b26dba5425aa2c558aa18b8f7',
    );
  });

  test('a statement signed over the earlier 64-byte layout (ASCII dates) does not verify', () => {
    const notBefore = '20261210';
    const notAfter = '20261216';
    const old = Uint8Array.from([...statusMessage(IDS[0], notBefore, notAfter).subarray(0, 48), ...new TextEncoder().encode(notBefore + notAfter)]);
    expect(old).toHaveLength(64);
    const sig = p256.sign(sha256(old), STATUS_SECRET, {prehash: false, lowS: true});
    const oldSig = `${sig.r.toString(16).padStart(64, '0')}${sig.s.toString(16).padStart(64, '0')}`;
    const st = {keyId: STATUS_KEY_ID, publicKey: STATUS_PUBLIC, notBefore, notAfter, signatures: [oldSig]};
    expect(verifyStatusStatement(st, [IDS[0]])).toBe(false);
  });

  test('refuses dates that are not 8 ASCII digits', () => {
    for (const bad of ['2026121', '2026-12-10', '２０２６１２１０', '']) expect(() => statusMessage(VC, bad, '20261216')).toThrow(StatusStatementError);
  });
});

describe('KST days', () => {
  test('the day turns at 15:00 UTC', () => {
    expect(kstDate(Date.UTC(2026, 11, 10, 14, 59, 59, 999))).toBe('20261210');
    expect(kstDate(Date.UTC(2026, 11, 10, 15, 0, 0, 0))).toBe('20261211');
    expect(kstDate(kstMidnight(2027, 1, 1) - 1)).toBe('20261231');
  });

  test('a statement is valid on its first and last day and not a day outside', () => {
    const st = statementFor(IDS, kstMidnight(2026, 12, 28));
    expect([st.notBefore, st.notAfter]).toEqual(['20261228', '20270103']);
    expect(statementValidOn(st, '20261228')).toBe(true);
    expect(statementValidOn(st, '20270103')).toBe(true);
    expect(statementValidOn(st, '20261227')).toBe(false);
    expect(statementValidOn(st, '20270104')).toBe(false);
    expect(statementValidOn(undefined, '20261228')).toBe(false);
  });

  test('isStatusDate: real calendar days only', () => {
    for (const ok of ['20261231', '20280229', '20260101']) expect(isStatusDate(ok)).toBe(true);
    for (const bad of ['20270229', '20261301', '20261200', '20261232', '19991231', '2026123', 20261231, null]) expect(isStatusDate(bad)).toBe(false);
  });
});

describe('the key id', () => {
  test('is the RFC 7638 thumbprint, computed the way the server computes it (Node crypto JWK export)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodeCrypto = require('crypto') as typeof import('crypto');
    const {publicKey} = nodeCrypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
    const jwk = publicKey.export({format: 'jwk'});
    const serverId = nodeCrypto.createHash('sha256').update(JSON.stringify({crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y})).digest('base64url');
    const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('hex');
    expect(statusKeyId(point)).toBe(serverId);
    expect(statusKeyId(STATUS_PUBLIC)).toBe(STATUS_KEY_ID);
  });
});

describe('verifyStatusStatement', () => {
  test('every signature for its own id', () => {
    const st = statementFor(IDS, kstMidnight(2026, 12, 10));
    expect(verifyStatusStatement(st, IDS)).toBe(true);
    // swapped ids, other window, other key, a flipped byte: all refused
    expect(verifyStatusStatement(st, [...IDS].reverse())).toBe(false);
    expect(verifyStatusStatement({...st, notAfter: '20261217'}, IDS)).toBe(false);
    const other = p256.utils.randomPrivateKey();
    expect(verifyStatusStatement({...st, signatures: IDS.map((id) => signStatus(id, st.notBefore, st.notAfter, other))}, IDS)).toBe(false);
    const flipped = st.signatures[0].slice(0, 10) + (st.signatures[0][10] === '0' ? '1' : '0') + st.signatures[0].slice(11);
    expect(verifyStatusStatement({...st, signatures: [flipped, st.signatures[1]]}, IDS)).toBe(false);
    expect(verifyStatusStatement(st, IDS.slice(0, 1))).toBe(false);
  });

  test('a high-s signature is accepted (the server may return either form)', () => {
    const st = statementFor(IDS, kstMidnight(2026, 12, 10));
    const high = {...st, signatures: IDS.map((id) => signStatus(id, st.notBefore, st.notAfter, undefined, true))};
    expect(verifyStatusStatement(high, IDS)).toBe(true);
  });
});

describe('lowSSignature (for the circuit)', () => {
  test('a high s becomes n - s; a low s is unchanged; both still verify', () => {
    const st = statementFor(['vc-a'], kstMidnight(2026, 12, 10));
    const high = signStatus('vc-a', st.notBefore, st.notAfter, undefined, true);
    const low = lowSSignature(high);
    expect(BigInt(`0x${toHex(low.subarray(32))}`) <= N >> 1n).toBe(true);
    expect(toHex(low)).toBe(st.signatures[0]);
    expect(toHex(lowSSignature(st.signatures[0]))).toBe(st.signatures[0]);
    const digest = sha256(statusMessage('vc-a', st.notBefore, st.notAfter));
    expect(p256.verify(low, digest, fromHex(STATUS_PUBLIC), {prehash: false, lowS: true, format: 'compact'})).toBe(true);
  });

  test('refuses r or s of 0 or >= n, and anything but 64 bytes of hex', () => {
    const nHex = N.toString(16).padStart(64, '0');
    for (const bad of [`${'00'.repeat(32)}${'11'.repeat(32)}`, `${'11'.repeat(32)}${'00'.repeat(32)}`, `${nHex}${'11'.repeat(32)}`, `${'11'.repeat(32)}${nHex}`, 'ab', `${'AB'.repeat(64)}`]) {
      expect(() => lowSSignature(bad)).toThrow(StatusStatementError);
    }
  });

  test('statusProofParts: message, key halves and low-s signature for one credential', () => {
    const st = statementFor(IDS, kstMidnight(2026, 12, 10));
    const parts = statusProofParts({...st, signatures: IDS.map((id) => signStatus(id, st.notBefore, st.notAfter, undefined, true))}, IDS, IDS[1]);
    expect(toHex(parts.message)).toBe(toHex(statusMessage(IDS[1], st.notBefore, st.notAfter)));
    expect([parts.notBefore, parts.notAfter]).toEqual([20261210, 20261216]);
    expect(toHex(parts.keyX) + toHex(parts.keyY)).toBe(STATUS_PUBLIC.slice(2));
    // The high-s signature comes back as the low-s one the fixture signs by default.
    expect(toHex(parts.signature)).toBe(st.signatures[1]);
    expect(() => statusProofParts(st, IDS, 'vc-synthetic-0003')).toThrow(StatusStatementError);
    expect(() => statusProofParts(st, IDS, '')).toThrow(StatusStatementError);
  });
});

describe('parseCardStatusStatement (vault read)', () => {
  const st = statementFor(IDS, kstMidnight(2026, 12, 10));
  test('a well-formed statement for the card ids is read back', () => {
    expect(parseCardStatusStatement(JSON.parse(JSON.stringify(st)), IDS)).toEqual(st);
  });
  test.each([
    ['not an object', 'x'],
    ['an array', []],
    ['an extra field', {...st, vcIds: IDS}],
    ['a missing field', {keyId: st.keyId, publicKey: st.publicKey, notBefore: st.notBefore, notAfter: st.notAfter}],
    ['a key id of another key', {...st, keyId: 'A'.repeat(43)}],
    ['a compressed key', {...st, publicKey: `02${STATUS_PUBLIC.slice(2, 66)}`}],
    ['upper-case key hex', {...st, publicKey: STATUS_PUBLIC.toUpperCase()}],
    ['an impossible date', {...st, notAfter: '20261332'}],
    ['an ISO date', {...st, notBefore: '2026-12-10'}],
    ['ends before it starts', {...st, notBefore: '20261217', notAfter: '20261210'}],
    ['too few signatures', {...st, signatures: st.signatures.slice(0, 1)}],
    ['too many signatures', {...st, signatures: [...st.signatures, st.signatures[0]]}],
    ['a short signature', {...st, signatures: [st.signatures[0].slice(2), st.signatures[1]]}],
    ['a non-hex signature', {...st, signatures: ['zz'.repeat(64), st.signatures[1]]}],
    ['null', null],
  ])('%s is refused', (_label, value) => {
    expect(() => parseCardStatusStatement(value, IDS)).toThrow(StatusStatementError);
  });
});
