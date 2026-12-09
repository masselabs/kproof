/// <reference types="node" />
/**
 * The government signature on a credential entry: the SIG_R1 format, the
 * serialisations, key recovery, and -- against vectors the verifier library
 * itself wrote (scripts/check-issuer-signature.sh) -- that the app's text is
 * byte for byte the library's. KPROOF_ISSUER_SIGNATURE_VECTORS points at a
 * fresh file; otherwise the committed fixture is read.
 */
import {readFileSync} from 'fs';
import {join} from 'path';
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {decodeBase58, encodeBase58} from '../base58';
import {toHex, utf8Encode} from '../bytes';
import {encodeSigR1, parseSigR1, recoverP256, SigR1Error} from '../sigR1';
import {CANDIDATES, CANDIDATE_NAMES, checkEntry, itemOf, signedText, type CandidateName, type IssuerKey} from '../issuerSignature';

function sign(text: string, secret: Uint8Array): string {
  const sig = p256.sign(sha256(utf8Encode(text)), secret, {prehash: false});
  const rs = sig.toCompactRawBytes();
  return encodeSigR1({recoveryId: sig.recovery as 0 | 1 | 2 | 3, r: rs.slice(0, 32), s: rs.slice(32)});
}

const SECRET = p256.utils.randomPrivateKey();
const PUBLIC = toHex(p256.getPublicKey(SECRET, false));
const ISSUER = 'did:kr:mobileid:TestGovKeyAbcd1234xyz';
const KEYS: IssuerKey[] = [{id: `${ISSUER}#iss`, curve: 'P-256', status: 'valid', publicKey: PUBLIC}];

/** Invented values only. */
function entry(claimType = 'address', value = '가상시 가상동 1-2 <A&B>=C \'q\' "dq" 😀'): Record<string, unknown> {
  return {
    '@context': ['https://www.w3.org/2018/credentials/v1'],
    id: 'a1b2c3d4-0000-4000-8000-0000000000a1',
    type: ['VerifiableCredential'],
    version: '2.0',
    issuanceDate: '2026-01-01T00:00:00',
    expirationDate: '2030-12-31T23:59:59',
    assertion: {name: '운전면허증', code: 'devtestmdl2', level: 2, extraA: {z: 1}},
    issuer: {name: '가상 발급기관', id: ISSUER},
    credentialSubject: {privacy: [{value, type: claimType, encrypt: false}], id: 'did:kr:mobileid:TestHoLderKeyAbcd1234'},
    zzExtra: [3, 1],
    vcDef: null,
  };
}

describe('SIG_R1', () => {
  const sig = {recoveryId: 1 as const, r: Uint8Array.from({length: 32}, (_, i) => i + 1), s: Uint8Array.from({length: 32}, (_, i) => 200 - i)};

  it('round-trips: prefix, 65 bytes, a RIPEMD-160 checksum over data || "R1", header 31 + recovery id', () => {
    const text = encodeSigR1(sig);
    expect(text.startsWith('SIG_R1_')).toBe(true);
    const raw = decodeBase58(text.slice(7))!;
    expect(raw).toHaveLength(69);
    expect(raw[0]).toBe(32);
    expect(parseSigR1(text)).toEqual(sig);
    for (const id of [0, 1, 2, 3] as const) expect(parseSigR1(encodeSigR1({...sig, recoveryId: id})).recoveryId).toBe(id);
  });

  it('refuses everything else without echoing it', () => {
    const good = encodeSigR1(sig);
    const raw = decodeBase58(good.slice(7))!;
    const withByte = (i: number, b: number) => {
      const c = raw.slice();
      c[i] = b;
      return `SIG_R1_${encodeBase58(c)}`;
    };
    const bad: unknown[] = [
      undefined, null, 5, {}, '', 'SIG_R1_', good.replace('SIG_R1_', 'SIG_K1_'), good.replace('SIG_R1_', 'sig_r1_'), good.slice(7),
      `${good}0`, `SIG_R1_${good.slice(7).replace(/./, 'l')}`, `${good} `, good.slice(0, -1), `SIG_R1_${'1'.repeat(200)}`,
      withByte(68, raw[68] ^ 1), withByte(10, raw[10] ^ 1), withByte(0, 27), withByte(0, 30), withByte(0, 35), withByte(0, 0),
      `SIG_R1_${encodeBase58(raw.slice(0, 68))}`, '<script>alert(1)</script>', 'SIG_R1_%_\\',
    ];
    for (const b of bad) {
      expect(() => parseSigR1(b)).toThrow(SigR1Error);
      try {
        parseSigR1(b);
      } catch (e) {
        if (typeof b === 'string' && b.length > 10) expect((e as Error).message).not.toContain(b);
      }
    }
  });

  it('recovers the key that signed, and another key for other bytes', () => {
    const text = 'synthetic bytes 홍길동';
    const s = parseSigR1(sign(text, SECRET));
    expect(toHex(recoverP256(s, sha256(utf8Encode(text))))).toBe(PUBLIC);
    expect(toHex(recoverP256(s, sha256(utf8Encode(`${text} `))))).not.toBe(PUBLIC);
    expect(() => recoverP256(s, new Uint8Array(31))).toThrow(SigR1Error);
    expect(() => recoverP256({...s, r: new Uint8Array(32)}, sha256(utf8Encode(text)))).toThrow(SigR1Error);
  });
});

describe('the serialisations', () => {
  it('sdk: model fields only, nulls dropped, keys sorted at every depth, no HTML escaping', () => {
    expect(CANDIDATES.sdk(entry())).toBe(
      '{"@context":["https://www.w3.org/2018/credentials/v1"],"assertion":{"code":"devtestmdl2","level":2,"name":"운전면허증"},' +
        '"credentialSubject":{"id":"did:kr:mobileid:TestHoLderKeyAbcd1234","privacy":[{"type":"address","value":"가상시 가상동 1-2 <A&B>=C \'q\' \\"dq\\" 😀"}]},' +
        '"expirationDate":"2030-12-31T23:59:59","id":"a1b2c3d4-0000-4000-8000-0000000000a1","issuanceDate":"2026-01-01T00:00:00",' +
        `"issuer":{"id":"${ISSUER}","name":"가상 발급기관"},"type":["VerifiableCredential"],"version":"2.0"}`,
    );
  });

  it('escapes like Gson: control characters, U+2028/2029; HTML escaping only in its own variant', () => {
    const e = entry('address', 'a\tb\nc\u0001d\u007fe f g\\h/<>&=\'');
    expect(CANDIDATES.sdk(e)).toContain('"value":"a\\tb\\nc\\u0001d\u007fe\\u2028f\\u2029g\\\\h/<>&=\'"');
    expect(CANDIDATES.sdkHtmlEscaped(e)).toContain('g\\\\h/\\u003c\\u003e\\u0026\\u003d\\u0027"');
  });

  it('full variants keep every received field; receivedOrder keeps the order received', () => {
    const e = entry();
    expect(CANDIDATES.fullSorted(e)).toContain('"zzExtra":[3,1]');
    expect(CANDIDATES.fullSorted(e)).toContain('"vcDef":null');
    expect(CANDIDATES.fullSorted(e)).toContain('"assertion":{"code":"devtestmdl2","extraA":{"z":1},"level":2,"name":"운전면허증"}');
    expect(CANDIDATES.fullSortedHtmlEscaped(e)).toContain('\\u003cA\\u0026B\\u003e\\u003dC');
    expect(CANDIDATES.receivedOrder(e).startsWith('{"@context":[')).toBe(true);
    expect(CANDIDATES.receivedOrder(e)).toContain('"assertion":{"name":"운전면허증","code":"devtestmdl2"');
    for (const name of CANDIDATE_NAMES) expect(CANDIDATES[name](e)).not.toContain('proof');
  });

  it('a value the library\'s model cannot hold has no sdk serialisation; the others still exist', () => {
    for (const odd of [
      {...entry(), issuer: ISSUER},
      {...entry(), assertion: {code: 'devtestmdl2', level: 2.5}},
      {...entry(), type: ['VerifiableCredential', null]},
      {...entry(), credentialSubject: {id: 'x', privacy: 'p'}},
    ]) {
      expect(signedText(odd, 'sdk')).toBeNull();
      expect(signedText(odd, 'sdkHtmlEscaped')).toBeNull();
      expect(signedText(odd, 'fullSorted')).not.toBeNull();
    }
    // Gson reads a number into a String field as its text; a logo type it does not know is omitted.
    expect(signedText({...entry(), version: 2}, 'sdk')).toContain('"version":"2"');
    expect(signedText({...entry(), issuer: {id: ISSUER, logo: {type: 'svg', data: 'x'}}}, 'sdk')).toContain('"logo":{"data":"x"}');
  });
});

describe('checking one entry', () => {
  const signed = (e: Record<string, unknown>, candidate: CandidateName = 'sdk', secret = SECRET): Record<string, unknown> => ({...e, proof: {signatureValue: sign(CANDIDATES[candidate](e), secret)}});

  it('a signature over the library\'s text verifies, records the hash of that text and no value', () => {
    const e = entry();
    const r = checkEntry(signed(e), KEYS);
    expect(r).toEqual({item: 'address', credential: 'devtestmdl2', issuerDid: ISSUER, candidate: 'sdk', keyMatches: true, signedSha256: toHex(sha256(utf8Encode(CANDIDATES.sdk(e)))), signedBytes: utf8Encode(CANDIDATES.sdk(e)).length, envelopeBytes: 487});
    expect(JSON.stringify(r)).not.toContain('가상시');
  });

  it('names whichever serialisation matched', () => {
    for (const c of CANDIDATE_NAMES.filter((n) => n !== 'sdk' && n !== 'sdkHtmlEscaped')) {
      expect(checkEntry(signed(entry(), c), KEYS).candidate).toBe(c);
    }
    expect(checkEntry(signed(entry(), 'sdkHtmlEscaped'), KEYS).candidate).toBe('sdkHtmlEscaped');
  });

  it('fails, by reason, on another key, a revoked key, a key of another curve, no or a malformed signature', () => {
    const other = p256.utils.randomPrivateKey();
    expect(checkEntry(signed(entry(), 'sdk', other), KEYS)).toMatchObject({candidate: 'none', keyMatches: false, failure: 'no_candidate'});
    expect(checkEntry(signed(entry()), [{...KEYS[0], status: 'revoked'}])).toMatchObject({keyMatches: false, failure: 'revoked_key'});
    expect(checkEntry(signed(entry()), [{...KEYS[0], curve: 'secp256k1'}])).toMatchObject({keyMatches: false, failure: 'no_candidate'});
    expect(checkEntry(signed(entry()), [])).toMatchObject({failure: 'no_candidate'});
    expect(checkEntry(entry(), KEYS)).toMatchObject({failure: 'no_signature'});
    expect(checkEntry({...entry(), proof: {signatureValue: 'SIG_R1_test_0'}}, KEYS)).toMatchObject({failure: 'bad_signature'});
    // Changing one character of the claim after signing: the signature no longer recovers the issuer's key.
    const tampered = signed(entry());
    (tampered.credentialSubject as {privacy: Array<{value: string}>}).privacy[0].value = '가상시 다른동';
    expect(checkEntry(tampered, KEYS).failure).toBe('no_candidate');
  });

  it('records a claim type or code only when it is name-shaped, never a value in its place', () => {
    const e = {...entry('홍길동'), assertion: {code: '19900101 가상'}, issuer: {id: 'did:kr:<script>'}};
    expect(itemOf(e)).toEqual({item: '?', credential: '?', issuerDid: null});
  });
});

interface VectorFile {
  publicKeyUncompressedHex: string;
  cases: Array<{name: string; vc: Record<string, unknown>; signedText: string; signedSha256: string}>;
}
const vectorPath = process.env.KPROOF_ISSUER_SIGNATURE_VECTORS ?? join(__dirname, 'fixtures', 'issuer-signature-vectors.json');
const vectors = JSON.parse(readFileSync(vectorPath, 'utf8')) as VectorFile;

describe('against the verifier library\'s own vectors', () => {
  it('has vectors', () => {
    expect(vectors.cases.length).toBeGreaterThanOrEqual(6);
  });

  for (const c of vectors.cases) {
    it(`${c.name}: the same text, and the library's signature recovers its key`, () => {
      expect(CANDIDATES.sdk(c.vc)).toBe(c.signedText);
      expect(toHex(sha256(utf8Encode(c.signedText)))).toBe(c.signedSha256);
      const keys: IssuerKey[] = [{id: 'k', curve: 'P-256', status: 'valid', publicKey: vectors.publicKeyUncompressedHex}];
      expect(checkEntry(c.vc, keys)).toMatchObject({candidate: 'sdk', keyMatches: true, signedSha256: c.signedSha256});
    });
  }
});
