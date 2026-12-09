import {getEnv} from '../../config/env';
import {AppError} from '../../errors';
import {encodeBase64Url, utf8Encode, decodeBase64Url, utf8Decode} from '../bytes';
import {MAX_DATA_LENGTH, currentInputs, parseProofRequestUrl} from '../request';

const staging = getEnv('staging');
const ID = '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const CALLBACK = 'https://stg-api.koreanproof.com/api/v1/proof/callback';

/** The age request's label and conditions as a service writes them (adult today). */
const ADULT = {label: '만 19세 이상', conditions: [{kind: 'range', digits: 'YYYYMMDD', from: '00000000', to: '20071208', group: 0}]};

function base(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requestId: ID,
    circuitId: 'mdl_kr_age',
    inputs: {scope: 'demo.koreanproof.com', ...ADULT},
    callbackUrl: CALLBACK,
    dappName: 'KProof 데모',
    createdAt: '2026-10-27T12:00:00.000Z',
    ...over,
  };
}

function link(obj: unknown): string {
  return `kproof://proof-request?data=${encodeBase64Url(utf8Encode(JSON.stringify(obj)))}`;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  throw new Error('expected a refusal');
}

function parse(obj: unknown) {
  return parseProofRequestUrl(link(obj), staging);
}

describe('bytes helpers', () => {
  test('base64url round trip, including Korean and emoji', () => {
    const text = '서울특별시 🦊 mixed ABC';
    expect(utf8Decode(decodeBase64Url(encodeBase64Url(utf8Encode(text)))!)).toBe(text);
  });
  test('invalid UTF-8 is refused', () => {
    expect(utf8Decode(Uint8Array.from([0xc0, 0x80]))).toBeNull();
    expect(utf8Decode(Uint8Array.from([0xe0, 0x80]))).toBeNull();
    expect(utf8Decode(Uint8Array.from([0xff]))).toBeNull();
  });
});

describe('parseProofRequestUrl', () => {
  test('accepts a well-formed request', () => {
    const r = parse(base());
    expect(r.circuitId).toBe('mdl_kr_age');
    expect(r.inputs).toEqual({circuitId: 'mdl_kr_age', scope: 'demo.koreanproof.com', ...ADULT});
    expect(r.callbackUrl).toBe(CALLBACK);
  });

  test('refuses a link without data', () => {
    expect(codeOf(() => parseProofRequestUrl('kproof://proof-request?', staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl('kproof://proof-request?data=', staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl('kproof://proof-request?data=a&data=b', staging))).toBe('E1001');
  });

  test('refuses non-base64url data', () => {
    for (const bad of ['ab+c', 'ab/c', 'abc=', 'ab c', 'ab%20c', 'a']) {
      expect(codeOf(() => parseProofRequestUrl(`kproof://proof-request?data=${bad}`, staging))).toBe('E1001');
    }
  });

  test('refuses data that is not a JSON object', () => {
    const raw = (t: string) => `kproof://proof-request?data=${encodeBase64Url(utf8Encode(t))}`;
    expect(codeOf(() => parseProofRequestUrl(raw('not json'), staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl(raw('[1,2]'), staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl(raw('"text"'), staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl(raw('null'), staging))).toBe('E1001');
  });

  test('refuses another route', () => {
    const data = link(base()).split('?')[1];
    expect(codeOf(() => parseProofRequestUrl(`kproof://other?${data}`, staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl(`https://stg-api.koreanproof.com/proof-request?${data}`, staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl(`zkproofport://proof-request?${data}`, staging))).toBe('E1001');
  });

  test('refuses an oversized payload', () => {
    const okData = 'A'.repeat(MAX_DATA_LENGTH);
    // 16384 characters passes the size gate (and then fails as non-JSON, not as oversized).
    expect(codeOf(() => parseProofRequestUrl(`kproof://proof-request?data=${okData}`, staging))).toBe('E1001');
    expect(codeOf(() => parseProofRequestUrl(`kproof://proof-request?data=${okData}A`, staging))).toBe('E1006');
    expect(codeOf(() => parseProofRequestUrl(`kproof://proof-request?data=${'A'.repeat(1_000_000)}`, staging))).toBe('E1006');
  });

  test('requestId must be a v4 UUID', () => {
    expect(codeOf(() => parse(base({requestId: undefined})))).toBe('E1001');
    expect(codeOf(() => parse(base({requestId: 'abc'})))).toBe('E1001');
    expect(codeOf(() => parse(base({requestId: ID.toUpperCase()})))).toBe('E1001');
    expect(codeOf(() => parse(base({requestId: '3f1c2a4b-5d6e-1f70-8a9b-0c1d2e3f4a5b'})))).toBe('E1001');
  });

  test('unknown circuit ids are refused by name', () => {
    for (const id of ['toString', '__proto__', 'constructor', '', 'coinbase_attestation', 'MDL_KR_AGE', 42, null]) {
      expect(codeOf(() => parse(base({circuitId: id})))).toBe('E1002');
    }
    try {
      parse(base({circuitId: 'toString'}));
    } catch (err) {
      expect((err as AppError).detail).toContain("'toString'");
    }
  });

  test('callbackUrl host must be on the allow-list', () => {
    for (const url of [
      'https://stg-api.koreanproof.com.evil.com/api/v1/proof/callback',
      'https://evil.com/stg-api.koreanproof.com/api/v1/proof/callback',
      'https://stg-api.koreanproof.com@evil.com/api/v1/proof/callback',
      'https://evil.com\\@stg-api.koreanproof.com/api/v1/proof/callback',
      'https://api.koreanproof.com/api/v1/proof/callback',
      'https://STG-API.koreanproof.com/api/v1/proof/callback',
      'http://localhost:8080/api/v1/proof/callback', // development only
      'https://xn--stg-api-.koreanproof.com/api/v1/proof/callback',
    ]) {
      expect(codeOf(() => parse(base({callbackUrl: url})))).toBe('E1004');
    }
    expect(codeOf(() => parse(base({callbackUrl: undefined})))).toBe('E1004');
    expect(codeOf(() => parse(base({callbackUrl: 42})))).toBe('E1004');
  });

  test('the development row allows the local relay and staging', () => {
    const dev = getEnv('development');
    const local = link(base({callbackUrl: 'http://localhost:8080/api/v1/proof/callback'}));
    expect(parseProofRequestUrl(local, dev).callbackUrl).toBe('http://localhost:8080/api/v1/proof/callback');
    expect(parseProofRequestUrl(link(base()), dev).callbackUrl).toBe(CALLBACK);
  });

  test('callbackUrl must be exactly the relay callback', () => {
    for (const url of [
      'http://stg-api.koreanproof.com/api/v1/proof/callback',
      'https://stg-api.koreanproof.com:8443/api/v1/proof/callback',
      'https://stg-api.koreanproof.com:443/api/v1/proof/callback',
      'https://stg-api.koreanproof.com/api/v1/proof/callback/',
      'https://stg-api.koreanproof.com/api/v1/proof/other',
      'https://stg-api.koreanproof.com/api/v1/proof/callback?x=1',
      'https://stg-api.koreanproof.com/api/v1/proof/callback#x',
      'ftp://stg-api.koreanproof.com/api/v1/proof/callback',
    ]) {
      expect(codeOf(() => parse(base({callbackUrl: url})))).toBe('E1004');
    }
  });

  test('scope rules', () => {
    const withScope = (scope: unknown) => base({inputs: {scope, ...ADULT}});
    expect(codeOf(() => parse(base({inputs: {...ADULT}})))).toBe('E1005');
    for (const s of [42, null, '', '   ', 'a'.repeat(257), 'line\nbreak', 'tab\there', 'nul\u0000', 'sep x', 'c1\u0085']) {
      expect(codeOf(() => parse(withScope(s)))).toBe('E1005');
    }
    expect(parse(withScope('a'.repeat(256))).inputs.scope).toHaveLength(256);
    expect(parse(withScope('😀'.repeat(256))).inputs.scope).toBe('😀'.repeat(256));
  });

  test('a top-level scope must equal inputs.scope', () => {
    expect(codeOf(() => parse(base({scope: 'other'})))).toBe('E1005');
    expect(parse(base({scope: 'demo.koreanproof.com'})).inputs.scope).toBe('demo.koreanproof.com');
  });

  test('age: a label and 1 to 16 conditions under the SDK rules', () => {
    const age = (inputs: Record<string, unknown>) => base({inputs: {scope: 's', ...inputs}});
    const range = (digits: string, from: string, to: string, group = 0) => ({kind: 'range', digits, from, to, group});
    const set = (allowed: unknown, group = 0, digits = '___Y') => ({kind: 'set', digits, allowed, group});
    for (const ok of [
      ADULT,
      {label: '1월 30일 생일', conditions: [range('MMDD', '0130', '0130')]},
      {label: '연말연시생', conditions: [range('MMDD', '1225', '0105')]},
      {label: '짝수 해 1월생', conditions: [set([0, 2, 4, 6, 8]), range('MM', '01', '01')]},
      {label: '1월생 또는 12월생', conditions: [range('MM', '01', '01', 0), range('MM', '12', '12', 15)]},
      {label: '가'.repeat(80), conditions: Array.from({length: 16}, (_, i) => range('DD', '01', '31', i % 16))},
      {label: '  앞뒤 공백  ', conditions: [range('YYYY', '1985', '1985')]},
    ]) {
      const r = parse(age(ok));
      expect(r.inputs).toEqual({circuitId: 'mdl_kr_age', scope: 's', label: ok.label.trim(), conditions: ok.conditions});
    }
    const one = [range('MM', '01', '01')];
    for (const bad of [
      {},
      {label: '1월생'},
      {conditions: one},
      {label: '', conditions: one},
      {label: '   ', conditions: one},
      {label: '가'.repeat(81), conditions: one},
      {label: '줄\n바꿈', conditions: one},
      {label: 7, conditions: one},
      {label: '1월생', conditions: []},
      {label: '1월생', conditions: Array.from({length: 17}, () => one[0])},
      {label: '1월생', conditions: [range('MM', '1', '01')]},
      {label: '1월생', conditions: [range('MM', '01', '013')]},
      {label: '1월생', conditions: [range('MX', '01', '01')]},
      {label: '1월생', conditions: [range('MM', '01', '01', 16)]},
      {label: '1월생', conditions: [set([], 0)]},
      {label: '1월생', conditions: [set([1, 1], 0)]},
      {label: '1월생', conditions: [set([10], 0)]},
      {label: '1월생', conditions: [set([1], 0, 'MM')]},
      {label: '1월생', conditions: [{...one[0], extra: 1}]},
      {label: '1월생', conditions: [{kind: 'other', digits: 'MM', group: 0}]},
      // The shapes of earlier versions are refused, not read as conditions.
      {birthTo: '20071208'},
      {ageThreshold: 19},
      {...ADULT, birthTo: '20071208'},
    ]) {
      expect(codeOf(() => parse(age(bad)))).toBe('E1005');
    }
  });

  test('stored records of earlier age shapes read as an earlier version, today\'s as themselves', () => {
    expect(currentInputs({circuitId: 'mdl_kr_age', scope: 's', birthTo: '20071208'})).toBeNull();
    expect(currentInputs({circuitId: 'mdl_kr_age', scope: 's', birthFrom: '19850101', birthTo: '19851231'})).toBeNull();
    expect(currentInputs({circuitId: 'mdl_kr_age', scope: 's', ageThreshold: 19, currentYear: 2026})).toBeNull();
    expect(currentInputs({circuitId: 'mdl_kr_age', scope: 's', ...ADULT})).toEqual({circuitId: 'mdl_kr_age', scope: 's', ...ADULT});
  });

  test('region: a list of areas under the SDK rules (first word a current si/do, 1 to 4 words, dong from 2 words, up to 16)', () => {
    const region = (regions: unknown) => base({circuitId: 'mdl_kr_region', inputs: {scope: 's', regions}});
    for (const ok of ['전북특별자치도', '강원특별자치도', '서울특별시', '제주특별자치도']) {
      expect(parse(region([{area: ok}])).inputs).toEqual({circuitId: 'mdl_kr_region', scope: 's', regions: [{area: ok}]});
    }
    // Spaces are folded and names normalised, as the circuit compares them.
    expect(parse(region([{area: ' 서울특별시  강남구 ', dong: '역삼동'}])).inputs).toEqual({
      circuitId: 'mdl_kr_region',
      scope: 's',
      regions: [{area: '서울특별시 강남구', dong: '역삼동'}],
    });
    for (const bad of [
      [{area: '전라북도'}],
      [{area: '강원도'}],
      [{area: '서울'}],
      [{area: ''}],
      [{area: 'Seoul'}],
      [{area: 1}],
      [{area: '경기도', dong: '정자동'}],
      [{area: '경기도'}, {area: '경기도 성남시'}],
      [{area: '경기도'}, {area: '경기도'}],
      [{area: '경기도', extra: 1}],
      Array.from({length: 17}, (_, i) => ({area: `서울특별시 구${i}`})),
      [],
      '경기도',
      null,
    ]) {
      expect(codeOf(() => parse(region(bad)))).toBe('E1005');
    }
  });

  test('unknown input keys are refused', () => {
    expect(codeOf(() => parse(base({inputs: {scope: 's', birthTo: '20071208', regions: [{area: '경기도'}]}})))).toBe('E1005');
    expect(
      codeOf(() => parse(base({circuitId: 'mdl_kr_ownership', inputs: {scope: 's', birthTo: '20071208'}}))),
    ).toBe('E1005');
    expect(codeOf(() => parse(base({inputs: ['scope']})))).toBe('E1005');
    expect(codeOf(() => parse(base({inputs: null})))).toBe('E1005');
  });

  test('display text rules', () => {
    expect(codeOf(() => parse(base({dappName: 'a'.repeat(101)})))).toBe('E1005');
    expect(codeOf(() => parse(base({dappName: 'two\nlines'})))).toBe('E1005');
    expect(codeOf(() => parse(base({dappName: '   '})))).toBe('E1005');
    expect(codeOf(() => parse(base({dappName: 7})))).toBe('E1005');
    expect(codeOf(() => parse(base({message: 'm'.repeat(501)})))).toBe('E1005');
    expect(codeOf(() => parse(base({message: 'bell\u0007'})))).toBe('E1005');
    expect(parse(base({message: 'two\nlines\tok'})).message).toBe('two\nlines\tok');
    expect(parse(base({dappName: 'a'.repeat(100)})).dappName).toHaveLength(100);
  });

  test('keeps Korean and emoji text', () => {
    const r = parse(base({dappName: '한국 서비스 🇰🇷', message: '나이 확인 부탁드립니다 🙏', inputs: {scope: '스코프-✓', label: '만 19세 이상 🙂', conditions: ADULT.conditions}}));
    expect(r.dappName).toBe('한국 서비스 🇰🇷');
    expect(r.message).toBe('나이 확인 부탁드립니다 🙏');
    expect(r.inputs.scope).toBe('스코프-✓');
    expect(r.inputs.circuitId === 'mdl_kr_age' && r.inputs.label).toBe('만 19세 이상 🙂');
  });

  test('keeps hostile text as data', () => {
    const hostile = `<script>alert(1)</script>'; DROP TABLE x;-- %_\\`;
    const r = parse(base({dappName: hostile, inputs: {scope: hostile, label: hostile, conditions: ADULT.conditions}}));
    expect(r.dappName).toBe(hostile);
    expect(r.inputs.scope).toBe(hostile);
    // A label is text to show, never markup or a command.
    expect(r.inputs.circuitId === 'mdl_kr_age' && r.inputs.label).toBe(hostile);
  });

  test('returnScheme rules', () => {
    expect(parse(base({returnScheme: 'MyDapp://'})).returnScheme).toBe('mydapp://');
    for (const bad of ['https://', 'http://', 'bank://pay?to=x', 'mydapp://path', 'mydapp:', 'javascript://', ' mydapp://', '', 3]) {
      expect(codeOf(() => parse(base({returnScheme: bad})))).toBe('E1005');
    }
  });

  test('createdAt must be a time', () => {
    expect(codeOf(() => parse(base({createdAt: 'yesterday'})))).toBe('E1001');
    expect(codeOf(() => parse(base({createdAt: undefined})))).toBe('E1001');
  });
});
