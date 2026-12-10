/// <reference types="node" />
/**
 * The issuer-keys client, the check over a whole submission, the policy flag
 * in both settings, the record as stored and read back, and its lines on the
 * card. The whole import with the check in it: idImport.test.ts.
 */
import {p256} from '@noble/curves/nist';
import {AppError} from '../../errors';
import {fetchIssuerKeys, IssuerKeysError, ISSUER_KEYS_RETRY_DELAYS_MS} from '../issuerKeys';
import {
  checkIssuerSignatures,
  describeSignatures,
  enforceSignaturePolicy,
  parseSignatureRecord,
  REJECT_ON_SIGNATURE_FAILURE,
  type IssuerSignatureRecord,
} from '../issuerSignatureCheck';
import {parseVault} from '../vault';
import i18next, {type TFunction} from 'i18next';
import ko from '../../i18n/locales/ko.json';
import en from '../../i18n/locales/en.json';
import {signatureIssuerDids, signatureLines} from '../../ui/signature';
import {ISSUER_DID, ISSUER_KEYS_ANSWER, ISSUER_SECRET, signEntry} from './idAppFake';

const ORIGIN = 'https://server.test';
const NOW = new Date('2026-12-10T00:00:00Z');

type Answer = {status: number; body: unknown} | 'throw' | 'badjson';
function server(answers: Answer[] | Answer) {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const list = Array.isArray(answers) ? answers : null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    urls.push(url);
    inits.push(init);
    const a = list ? list.shift()! : (answers as Answer);
    if (a === 'throw') throw new TypeError('Network request failed');
    if (a === 'badjson') return {status: 200, json: async () => { throw new SyntaxError('x'); }} as unknown as Response;
    return {status: a.status, json: async () => a.body} as unknown as Response;
  }) as unknown as typeof fetch;
  const sleeps: number[] = [];
  return {deps: {fetch: fetchImpl, serverOrigin: ORIGIN, sleep: async (ms: number) => void sleeps.push(ms)}, urls, inits, sleeps};
}

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(IssuerKeysError);
    return (e as IssuerKeysError).kind;
  }
  return 'resolved';
}

describe('issuer keys client', () => {
  it('asks by the DID only (a GET with no body) and passes the keys through', async () => {
    const s = server({status: 200, body: ISSUER_KEYS_ANSWER});
    const keys = await fetchIssuerKeys(s.deps, ISSUER_DID);
    expect(keys).toEqual([{id: `${ISSUER_DID}#iss.1`, curve: 'P-256', status: 'valid', publicKey: ISSUER_KEYS_ANSWER.keys[0].publicKey}]);
    expect(s.urls).toEqual([`${ORIGIN}/sp/v1/issuer-keys?did=${encodeURIComponent(ISSUER_DID)}`]);
    expect(s.inits[0].method).toBe('GET');
    expect(s.inits[0].body).toBeUndefined();
  });

  it('no network: three tries, then network', async () => {
    const s = server('throw');
    expect(await kindOf(fetchIssuerKeys(s.deps, ISSUER_DID))).toBe('network');
    expect(s.urls).toHaveLength(3);
    expect(s.sleeps).toEqual([...ISSUER_KEYS_RETRY_DELAYS_MS]);
    // A dropped first try, then an answer: the keys.
    const t = server(['throw', {status: 200, body: ISSUER_KEYS_ANSWER}]);
    expect(await fetchIssuerKeys(t.deps, ISSUER_DID)).toHaveLength(1);
  });

  it('a cancelled import does not keep retrying', async () => {
    const s = server('throw');
    const c = new AbortController();
    c.abort();
    expect(await kindOf(fetchIssuerKeys(s.deps, ISSUER_DID, c.signal))).toBe('network');
    expect(s.urls).toHaveLength(1);
  });

  it('an unknown DID is unknown_did; a server or chain failure is network or http by status', async () => {
    expect(await kindOf(fetchIssuerKeys(server({status: 404, body: {reason: 'unknown_did'}}).deps, ISSUER_DID))).toBe('unknown_did');
    expect(await kindOf(fetchIssuerKeys(server({status: 404, body: {reason: 'not_found'}}).deps, ISSUER_DID))).toBe('http');
    expect(await kindOf(fetchIssuerKeys(server({status: 504, body: {reason: 'issuer_keys_timeout'}}).deps, ISSUER_DID))).toBe('network');
    expect(await kindOf(fetchIssuerKeys(server({status: 502, body: {}}).deps, ISSUER_DID))).toBe('network');
    for (const status of [400, 429, 500]) expect(await kindOf(fetchIssuerKeys(server({status, body: {}}).deps, ISSUER_DID))).toBe('http');
  });

  it('refuses a malformed answer, and a DID that is not one, without asking', async () => {
    const key = ISSUER_KEYS_ANSWER.keys[0];
    const offCurve = `04${'11'.repeat(64)}`;
    const bodies: unknown[] = [
      null, [], 'x', {}, {...ISSUER_KEYS_ANSWER, did: 'did:kr:mobileid:OtherGovKeyAbcd1234'}, {...ISSUER_KEYS_ANSWER, keys: 'k'},
      {...ISSUER_KEYS_ANSWER, keys: Array.from({length: 33}, () => key)},
      ...[{publicKey: `02${'ab'.repeat(32)}`}, {publicKey: key.publicKey.toUpperCase()}, {publicKey: offCurve}, {curve: 'P-384'}, {status: 1}, {id: ''}, {id: 7}]
        .map((o) => ({...ISSUER_KEYS_ANSWER, keys: [{...key, ...o}]})),
    ];
    for (const body of bodies) expect(await kindOf(fetchIssuerKeys(server({status: 200, body}).deps, ISSUER_DID))).toBe('malformed');
    expect(await kindOf(fetchIssuerKeys(server('badjson').deps, ISSUER_DID))).toBe('malformed');
    const s = server({status: 200, body: ISSUER_KEYS_ANSWER});
    for (const did of ['', 'did:', 'did:kr', 'DID:kr:x', 'did:kr:a b', `${ISSUER_DID}&x=1`, `${ISSUER_DID}#key`, `did:kr:${'a'.repeat(200)}`, `${ISSUER_DID}\n`]) {
      expect(await kindOf(fetchIssuerKeys(s.deps, did))).toBe('malformed');
    }
    expect(s.urls).toEqual([]);
  });
});

/** Invented values only. */
function entry(type: string, value: string, issuer = ISSUER_DID): Record<string, unknown> {
  const e: Record<string, unknown> = {
    id: 'a1b2c3d4-0000-4000-8000-0000000000a1',
    assertion: {code: 'devtestmdl2'},
    issuer: {id: issuer},
    credentialSubject: {id: 'did:kr:mobileid:TestHoLderKeyAbcd1234', privacy: [{type, value}]},
  };
  return {...e, proof: {signatureValue: signEntry(e)}};
}
const PERSONAL = {name: '홍길동', birth: '19900101', address: '가상시 가상동 1-2'};
const entries = () => [entry('name', PERSONAL.name), entry('birth', PERSONAL.birth), entry('address', PERSONAL.address)];

describe('checking a submission', () => {
  it('every entry verifies; the keys are fetched once per issuer; nothing personal is in the record or its log line', async () => {
    const s = server({status: 200, body: ISSUER_KEYS_ANSWER});
    const rec = await checkIssuerSignatures(s.deps, entries(), NOW);
    expect(rec.outcome).toBe('verified');
    expect(rec.checkedAt).toBe(NOW.toISOString());
    expect(rec.items.map((i) => [i.item, i.candidate, i.keyMatches])).toEqual([['name', 'sdk', true], ['birth', 'sdk', true], ['address', 'sdk', true]]);
    expect(s.urls).toHaveLength(1);
    const text = `${JSON.stringify(rec)}\n${describeSignatures(rec)}`;
    for (const v of [...Object.values(PERSONAL), 'TestHoLderKeyAbcd1234', 'a1b2c3d4-0000']) expect(text).not.toContain(v);
    expect(describeSignatures(rec)).toBe(`issuer signatures verified: devtestmdl2/name=sdk | devtestmdl2/birth=sdk | devtestmdl2/address=sdk; issuer ${ISSUER_DID}`);
  });

  it('one bad entry fails the whole check; the rest still verify', async () => {
    const bad = entry('address', PERSONAL.address);
    (bad.proof as {signatureValue: string}).signatureValue = signEntry({...bad, proof: undefined, id: 'other'}, ISSUER_SECRET);
    const rec = await checkIssuerSignatures(server({status: 200, body: ISSUER_KEYS_ANSWER}).deps, [entries()[0], bad], NOW);
    expect(rec.outcome).toBe('failed');
    expect(rec.items[1]).toMatchObject({item: 'address', candidate: 'none', keyMatches: false, failure: 'no_candidate'});
  });

  it('no network is unchecked, an unknown issuer and a missing issuer are failures, a broken answer is unchecked', async () => {
    expect((await checkIssuerSignatures(server('throw').deps, entries(), NOW)).outcome).toBe('unchecked');
    expect((await checkIssuerSignatures(server({status: 404, body: {reason: 'unknown_did'}}).deps, entries(), NOW)).outcome).toBe('failed');
    const noIssuer = await checkIssuerSignatures(server({status: 200, body: ISSUER_KEYS_ANSWER}).deps, [entry('name', 'x', 'not a did')], NOW);
    expect(noIssuer.items[0].failure).toBe('no_issuer');
    expect(noIssuer.outcome).toBe('failed');
    const broken = await checkIssuerSignatures(server({status: 200, body: {}}).deps, entries(), NOW);
    expect(broken.outcome).toBe('unchecked');
    expect(broken.items[0].failure).toBe('keys_unavailable');
  });

  it('nothing to check is a failure, not a pass', async () => {
    for (const e of [[], undefined, 'x', [null, 5, []]]) expect((await checkIssuerSignatures(server('throw').deps, e, NOW)).outcome).toBe('failed');
  });

  it('a different issuer per entry is asked for separately', async () => {
    const otherDid = 'did:kr:mobileid:SecondGovKeyAbcd1234';
    // The second issuer's DID document holds a key of its own; the entry naming it was signed with the first issuer's key.
    const otherKey = Buffer.from(p256.getPublicKey(p256.utils.randomPrivateKey(), false)).toString('hex');
    const otherAnswer = {did: otherDid, format: 'v2', keys: [{...ISSUER_KEYS_ANSWER.keys[0], id: `${otherDid}#iss`, publicKey: otherKey}]};
    const s = server([{status: 200, body: ISSUER_KEYS_ANSWER}, {status: 200, body: otherAnswer}]);
    const rec = await checkIssuerSignatures(s.deps, [entry('name', 'x'), entry('address', 'y', otherDid)], NOW);
    expect(s.urls).toEqual([ISSUER_DID, otherDid].map((d) => `${ORIGIN}/sp/v1/issuer-keys?did=${encodeURIComponent(d)}`));
    expect(rec.items.map((i) => i.keyMatches)).toEqual([true, false]);
  });
});

const record = (outcome: IssuerSignatureRecord['outcome'], failure?: 'no_candidate' | 'network'): IssuerSignatureRecord => ({
  checkedAt: NOW.toISOString(),
  outcome,
  items: [
    {item: 'name', credential: 'devtestmdl2', issuerDid: ISSUER_DID, candidate: 'sdk', keyMatches: true, signedSha256: 'ab'.repeat(32)},
    ...(failure ? [{item: 'address', credential: 'devtestmdl2', issuerDid: ISSUER_DID, candidate: 'none' as const, keyMatches: false, failure}] : []),
  ],
});

describe('the policy flag', () => {
  it('ships in reject mode (switched 2026-12-10 after real IDs verified on both environments)', () => {
    expect(REJECT_ON_SIGNATURE_FAILURE).toBe(true);
  });

  it('measure mode: nothing is refused', () => {
    for (const r of [record('verified'), record('failed', 'no_candidate'), record('unchecked', 'network'), record('error')]) {
      expect(() => enforceSignaturePolicy(r, false)).not.toThrow();
    }
  });

  it('reject mode: a failure is E6012, keys that could not be fetched or a broken check are E6013 (try again), verified passes', () => {
    expect(() => enforceSignaturePolicy(record('verified'), true)).not.toThrow();
    const code = (r: IssuerSignatureRecord) => {
      try {
        enforceSignaturePolicy(r, true);
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        return (e as AppError).code;
      }
      return 'passed';
    };
    expect(code(record('failed', 'no_candidate'))).toBe('E6012');
    expect(code(record('unchecked', 'network'))).toBe('E6013');
    expect(code(record('error'))).toBe('E6013');
    expect(() => enforceSignaturePolicy({...record('verified'), outcome: 'bogus' as never}, true)).toThrow(/Unknown signature outcome 'bogus'/);
  });
});

describe('the stored record', () => {
  it('reads back what was written, through the vault', () => {
    const r = record('failed', 'no_candidate');
    expect(parseSignatureRecord(JSON.parse(JSON.stringify(r)))).toEqual(r);
    const card = {type: 'comdl_v1_5' as const, importedAt: NOW.toISOString(), fields: {name: '홍길동', birth: '19900101'}, issuerSignature: r};
    expect(parseVault(JSON.stringify({v: 1, cards: [card]})).cards[0].issuerSignature).toEqual(r);
  });

  it('a record this build did not write is left off and the card is kept; nothing extra rides along', () => {
    const r = record('verified');
    const bad: unknown[] = [
      null, 'x', [], {...r, outcome: 'ok'}, {...r, checkedAt: 'yesterday'}, {...r, items: 'x'}, {...r, items: Array.from({length: 65}, () => r.items[0])},
      ...[{item: '홍길동'}, {item: ''}, {credential: '가상'}, {issuerDid: 'did:x'}, {candidate: 'other'}, {keyMatches: 'yes'}, {signedSha256: 'zz'}, {failure: 'x'}]
        .map((o) => ({...r, items: [{...r.items[0], ...o}]})),
    ];
    for (const b of bad) expect(parseSignatureRecord(b)).toBeNull();
    const extra = parseSignatureRecord({...r, name: '홍길동', items: [{...r.items[0], value: '홍길동'}]});
    expect(JSON.stringify(extra)).not.toContain('홍길동');
    const card = {type: 'comdl_v1_5', importedAt: NOW.toISOString(), fields: {name: 'a', birth: '19900101'}, issuerSignature: {outcome: 'x'}};
    const parsed = parseVault(JSON.stringify({v: 1, cards: [card]})).cards[0];
    expect(parsed.issuerSignature).toBeUndefined();
    expect(parsed.fields.name).toBe('a');
  });
});

describe('on the card', () => {
  let t: TFunction;
  beforeAll(async () => {
    const inst = i18next.createInstance();
    await inst.init({lng: 'ko', resources: {ko: {translation: ko}}, interpolation: {escapeValue: false}});
    t = inst.t;
  });

  it('shows each item, the failures with their reason, and an unchecked state by its cause', () => {
    expect(signatureLines(t, undefined)).toEqual([]);
    expect(signatureLines(t, record('verified'))).toEqual(['정부 서명 확인: 이름 ✓']);
    expect(signatureLines(t, record('failed', 'no_candidate'))).toEqual(['정부 서명 확인: 이름 ✓', '확인 실패: 주소 (일치하는 서명 대상 없음)']);
    expect(signatureLines(t, record('unchecked', 'network'))).toEqual(['서명 확인 못 함 (네트워크)']);
    expect(signatureLines(t, record('error'))).toEqual(['서명 확인 못 함 (오류)']);
    // A rule other than the library's own is named, so a real ID shows which one matched.
    const other = {...record('verified'), items: record('verified').items.map((i) => ({...i, candidate: 'fullSorted' as const}))};
    expect(signatureLines(t, other)).toEqual(['정부 서명 확인: 이름 ✓ (fullSorted)']);
    // Signed and envelope byte counts are kept in the record but not shown.
    const sized = {...record('verified'), items: record('verified').items.map((i) => ({...i, signedBytes: 506, envelopeBytes: 497}))};
    expect(signatureLines(t, sized)).toEqual(['정부 서명 확인: 이름 ✓']);
    const many: IssuerSignatureRecord = {
      ...record('verified'),
      items: ['name', 'birth', 'address', 'dlphotoimage+unknownclaim'].map((item) => ({...record('verified').items[0], item})),
    };
    expect(signatureLines(t, many)).toEqual(['정부 서명 확인: 이름 ✓, 생년월일 ✓, 주소 ✓, 사진·unknownclaim ✓']);
  });
});

it('p256 is the curve the fake issuer signs with', () => {
  expect(p256.getPublicKey(ISSUER_SECRET, false)).toHaveLength(65);
});

describe('the issuer DID on the card', () => {
  it('lists each issuer DID the stored result names once, in full, and none when there is no result or no DID', async () => {
    expect(signatureIssuerDids(undefined)).toEqual([]);
    const rec = record('failed', 'no_candidate');
    expect(signatureIssuerDids(rec)).toEqual([ISSUER_DID]);
    const two = {...rec, items: [...rec.items, {...rec.items[0], issuerDid: 'did:kr:mobileid:OtherIssuer'}, {...rec.items[0], issuerDid: null}]};
    expect(signatureIssuerDids(two)).toEqual([ISSUER_DID, 'did:kr:mobileid:OtherIssuer']);
    const inst = i18next.createInstance();
    await inst.init({lng: 'en', resources: {en: {translation: en}, ko: {translation: ko}}, interpolation: {escapeValue: false}});
    expect(inst.t('home.signature.issuerDid', {did: ISSUER_DID})).toBe(`Issuer DID: ${ISSUER_DID}`);
    expect(inst.t('home.signature.issuerDid', {did: ISSUER_DID, lng: 'ko'})).toBe(`발급기관 DID: ${ISSUER_DID}`);
  });
});
