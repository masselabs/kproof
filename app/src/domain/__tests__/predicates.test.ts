import type {RequestInputs} from '../request';
import {canProve, requestFeasibility, type CardForCheck} from '../predicates';
import {addressPrefix, detailFirstWord, referenceFirstItem, referenceLastItemCompact} from '../regions';
import type {BirthCondition} from '@kproof/sdk';
import type {SignedClaims} from '../signedEntry';

/** A whole-date range condition; '00000000' / '99999999' are the open ends. */
const dates = (from: string, to: string, group = 0): BirthCondition => ({kind: 'range', digits: 'YYYYMMDD', from, to, group});
/** An age request asking these conditions. */
const ageOf = (...conditions: BirthCondition[]) => ({circuitId: 'mdl_kr_age' as const, scope: 's', label: '조건', conditions});

const card: CardForCheck = {name: '홍길동', birth: '20070315', address: '전북특별자치도 전주시 완산구 효자로 225', signedEntries: true};
/** Predicates only ask whether the entries are kept (services/proofMaterial.ts reads them). */
const KEPT = {} as SignedClaims;

describe('feasibility before proving', () => {
  // A real card in production: no registration number, no CI, and name + birth is not accepted.
  const realCard = {name: '홍길동', birth: '20070315', address: '경기도 성남시', signedEntries: true};
  const ownership = {circuitId: 'mdl_kr_ownership' as const, scope: 's'};

  test('the request screen: a card from another server must be imported again, before anything else', () => {
    const here = 'https://api.example.test';
    const stored = {type: 'comdl_v1_5' as const, importedAt: 'x', importedFrom: here, fields: {name: '홍길동', birth: '20070315', address: '경기도 성남시'}, signedClaims: KEPT};
    expect(requestFeasibility(stored, here, ownership).ok).toBe(true);
    for (const from of ['https://stg-api.example.test', `${here}/`, 'http://api.example.test']) {
      expect(requestFeasibility({...stored, importedFrom: from}, here, ownership)).toMatchObject({ok: false, why: 'importAgain'});
    }
    const {importedFrom: _drop, ...legacy} = stored;
    expect(requestFeasibility(legacy, here, ownership)).toMatchObject({ok: false, why: 'importAgain'});
    // A card from here still answers to what the card itself decides.
    expect(requestFeasibility(stored, here, ageOf(dates('00000000', '20070314')))).toMatchObject({ok: false, why: 'birthOutside'});
  });

  test('a card that keeps no signed entries (imported before they were kept) is refused for every request', () => {
    const old = {...realCard, signedEntries: false};
    expect(canProve(old, ownership)).toMatchObject({ok: false, why: 'noNullifierSource'});
    expect(canProve(old, ageOf(dates('00000000', '99999999')))).toMatchObject({ok: false, why: 'noNullifierSource'});
    expect(canProve(old, {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '경기도'}]})).toMatchObject({ok: false, why: 'noNullifierSource'});
    const here = 'https://api.example.test';
    const stored = {type: 'comdl_v1_5' as const, importedAt: 'x', importedFrom: here, fields: {name: '홍길동', birth: '20070315'}};
    expect(requestFeasibility(stored, here, ownership)).toMatchObject({ok: false, why: 'noNullifierSource'});
    expect(requestFeasibility({...stored, signedClaims: KEPT}, here, ownership).ok).toBe(true);
  });

  // The same rule as circuits/mdl/kr-age (some group whose conditions all hold), for a card born 2007-03-15.
  test('age: the card birth date against the conditions, as the circuit decides', () => {
    const out = {ok: false, why: 'birthOutside'};
    expect(canProve(card, ageOf(dates('20070101', '20071231'))).ok).toBe(true);
    expect(canProve(card, ageOf(dates('20070315', '20070315'))).ok).toBe(true);
    expect(canProve(card, ageOf(dates('20070315', '99999999'))).ok).toBe(true);
    expect(canProve(card, ageOf(dates('00000000', '20070315'))).ok).toBe(true);
    expect(canProve(card, ageOf(dates('20070316', '99999999')))).toMatchObject(out);
    expect(canProve(card, ageOf(dates('00000000', '20070314')))).toMatchObject(out);
    // Month-day, wrapping across the year end: 03.15 is inside 12.25-03.15 and outside 12.25-03.14.
    const md = (from: string, to: string, group = 0): BirthCondition => ({kind: 'range', digits: 'MMDD', from, to, group});
    expect(canProve(card, ageOf(md('1225', '0315'))).ok).toBe(true);
    expect(canProve(card, ageOf(md('1225', '0314')))).toMatchObject(out);
    // The year's last digit 7 as a set.
    const last = (allowed: number[], group = 0): BirthCondition => ({kind: 'set', digits: '___Y', allowed, group});
    expect(canProve(card, ageOf(last([1, 3, 5, 7, 9]))).ok).toBe(true);
    expect(canProve(card, ageOf(last([0, 2, 4, 6, 8])))).toMatchObject(out);
    // AND in a group: both must hold; OR across groups: one group is enough.
    expect(canProve(card, ageOf(last([7]), md('0301', '0331')))).toMatchObject({ok: true});
    expect(canProve(card, ageOf(last([7]), md('0101', '0131')))).toMatchObject(out);
    expect(canProve(card, ageOf(md('0101', '0131', 0), md('0301', '0331', 1))).ok).toBe(true);
    expect(canProve(card, ageOf(md('0101', '0131', 0), last([0], 1)))).toMatchObject(out);
    // Not eight digits: the circuit refuses it, so does the check.
    expect(canProve({...card, birth: '2007031'}, ageOf(dates('20070101', '99999999')))).toMatchObject(out);
    expect(canProve({...card, birth: '2007-03-'}, ageOf(dates('20070101', '99999999')))).toMatchObject(out);
  });

  test('region: the leading words of the address, and the legal dong, against the listed areas', () => {
    const region = (regions: {area: string; dong?: string; complex?: string; building?: string}[]) => ({circuitId: 'mdl_kr_region' as const, scope: 's', regions});
    const real = {...card, address: '경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)'};
    expect(canProve(card, region([{area: '전북특별자치도'}])).ok).toBe(true);
    expect(canProve(card, region([{area: '경기도'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    expect(canProve(real, region([{area: '경기도 성남시 분당구'}])).ok).toBe(true);
    expect(canProve(real, region([{area: '경기도 성남시 수정구'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    expect(canProve(real, region([{area: '서울특별시 강남구'}, {area: '경기도 성남시'}])).ok).toBe(true);
    expect(canProve(real, region([{area: '경기도 성남시', dong: '가상동'}])).ok).toBe(true);
    expect(canProve(real, region([{area: '경기도 성남시', dong: '101동'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    expect(canProve(card, region([{area: '전북특별자치도 전주시', dong: '효자동'}]))).toMatchObject({ok: false, why: 'noDong'});
    // Complex (compared without spaces) and building.
    expect(canProve(real, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트'}])).ok).toBe(true);
    expect(canProve(real, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을 아파트'}])).ok).toBe(true);
    expect(canProve(real, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '다른마을아파트'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    expect(canProve(real, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트', building: '101동'}])).ok).toBe(true);
    expect(canProve(real, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트', building: '102동'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    expect(canProve(real, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트', building: '1001호'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    expect(canProve(real, region([
      {area: '경기도 성남시 분당구', dong: '가상동', complex: '다른마을아파트', building: '101동'},
      {area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트', building: '101동'},
    ])).ok).toBe(true);
    const noRef = {...card, address: '경기도 성남시 분당구 가상로 100, 101동 1001호'};
    expect(canProve(noRef, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트'}]))).toMatchObject({ok: false, why: 'noDong'});
    // Outside any complex the reference is the dong alone: it never stands in for a complex.
    const dongOnly = {...card, address: '경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동)'};
    expect(canProve(dongOnly, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상동'}]))).toMatchObject({ok: false, why: 'noComplex'});
    const eupNoRef = {...card, address: '경기도 가상군 가상읍 가상로 5, 101동 1001호'};
    expect(canProve(eupNoRef, region([{area: '경기도 가상군 가상읍', complex: '가상아파트'}]))).toMatchObject({ok: false, why: 'noComplex'});
    const noDetail = {...card, address: '경기도 성남시 분당구 가상로 100 (가상동, 가상마을아파트)'};
    expect(canProve(noDetail, region([{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을아파트', building: '101동'}]))).toMatchObject({ok: false, why: 'noBuilding'});
    const eupCard = {...card, address: '경기도 가상군 가상읍 가상로 5, 101동 1001호 (가상아파트)'};
    expect(canProve(eupCard, region([{area: '경기도 가상군 가상읍', complex: '가상아파트', building: '101동'}])).ok).toBe(true);
    expect(canProve({...card, address: '전라북도 전주시'}, region([{area: '전북특별자치도'}])).ok).toBe(false);
    expect(canProve({...card, address: '경기도'}, region([{area: '경기도 성남시'}]))).toMatchObject({ok: false, why: 'regionDiffers'});
    const noAddress = {...card, address: undefined};
    expect(canProve(noAddress, region([{area: '경기도'}]))).toEqual({ok: false, why: 'noAddress', reason: 'card has no address'});
  });

  // The same inputs as circuits/mdl/kr-region/scripts/post-build.sh: the app must
  // decide exactly what the circuit decides, before the prover runs.
  test('the address readers agree with the circuit cases', () => {
    const addr = '경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)';
    expect(addressPrefix(addr, 1)).toBe('경기도');
    expect(addressPrefix(addr, 3)).toBe('경기도 성남시 분당구');
    expect(addressPrefix(addr, 4)).toBe('경기도 성남시 분당구 가상로');
    expect(addressPrefix('  \t경기도  \t 성남시 분당구', 2)).toBe('경기도 성남시');
    expect(addressPrefix('경기도 성남시 분당구', 4)).toBeNull();
    expect(addressPrefix('', 1)).toBeNull();
    expect(addressPrefix('경기도성남시분당구', 1)).toBe('경기도성남시분당구');
    expect(addressPrefix('경기도 가나다라마바사아자차카타파하가나다시 가상로 1', 2)).toBe('경기도 가나다라마바사아자차카타파하가나다시');
    expect(addressPrefix('경기도 가나다라마바사아자차카타파하가나다시A 가상로 1', 2)).toBeNull();
    expect(addressPrefix('경기도 성남시\u0000 분당구', 2)).toBe('경기도 성남시');
    expect(() => addressPrefix(addr, 0)).toThrow(/1 to 4/);
    expect(() => addressPrefix(addr, 5)).toThrow(/1 to 4/);

    expect(referenceFirstItem(addr)).toBe('가상동');
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100 (가상동)')).toBe('가상동');
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100 (  가상동 ,  가상마을아파트 )   ')).toBe('가상동');
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100 (가상동, 가상마을(2단지))')).toBe('가상동');
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100, 101동 1001호')).toBeNull();
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100 (가상동) 1001호')).toBeNull();
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100 가상동)')).toBeNull();
    expect(referenceFirstItem('경기도 성남시 분당구 가상로 100 (, 가상마을아파트)')).toBeNull();
    expect(referenceFirstItem('')).toBeNull();
    expect(referenceFirstItem(`경기도 성남시 (${'가'.repeat(22)})`)).toBeNull();

    // Complex and building, the same cases as post-build.sh group F.
    expect(referenceLastItemCompact(addr, false)).toBe('가상마을아파트');
    expect(referenceLastItemCompact('경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을 아파트)', false)).toBe('가상마을아파트');
    expect(referenceLastItemCompact('경기도 가상군 가상읍 가상로 5, 101동 1001호 (가상아파트)', false)).toBe('가상아파트');
    expect(referenceLastItemCompact('경기도 성남시 분당구 가상로 100 (가상동, 가상마을(2단지))', false)).toBe('가상마을(2단지)');
    expect(referenceLastItemCompact('경기도 성남시 분당구 가상로 100 (가상동)', false)).toBe('가상동');
    expect(referenceLastItemCompact('경기도 성남시 분당구 가상로 100 (가상동)', true)).toBeNull();
    expect(referenceLastItemCompact(addr, true)).toBe('가상마을아파트');
    expect(referenceLastItemCompact('경기도 성남시 분당구 가상로 100, 101동 1001호', false)).toBeNull();
    expect(referenceLastItemCompact('경기도 성남시 분당구 가상로 100 (가상동, )', false)).toBeNull();
    expect(referenceLastItemCompact(`경기도 성남시 (가상동, ${'가'.repeat(22)})`, false)).toBeNull();
    // The circuit's read windows, the same boundaries as post-build.sh.
    const sp = (n: number) => ' '.repeat(n);
    expect(referenceFirstItem(`경기도 성남시 분당구 가상로 100 (${sp(86)}가상동, 가상마을아파트)`)).toBe('가상동');
    expect(referenceFirstItem(`경기도 성남시 분당구 가상로 100 (${sp(87)}가상동, 가상마을아파트)`)).toBeNull();
    expect(referenceLastItemCompact(`경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동,${sp(75)}가상마을아파트)`, true)).toBe('가상마을아파트');
    expect(referenceLastItemCompact(`경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동,${sp(76)}가상마을아파트)`, true)).toBeNull();
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100, 가나다라마바사아자차AB 1001호 (가상동, 가상마을아파트)')).toBe('가나다라마바사아자차AB');
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100, 가나다라마바사아자차ABC 1001호 (가상동, 가상마을아파트)')).toBeNull();
    expect(detailFirstWord(`경기도 성남시 분당구 가상로 100,${sp(40)}101동 1001호 (가상동, 가상마을아파트)`)).toBe('101동');
    expect(detailFirstWord(addr)).toBe('101동');
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100,\t101동\t1001호 (가상동, 가상마을아파트)')).toBe('101동');
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100, 101동1001호 (가상동, 가상마을아파트)')).toBe('101동1001호');
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100 (가상동, 가상마을아파트)')).toBeNull();
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100, 101동 1001호')).toBeNull();
    expect(detailFirstWord('경기도 성남시 분당구 가상로 100,  (가상동, 가상마을아파트)')).toBeNull();
    expect(detailFirstWord(`경기도 성남시 가상로 1, ${'가'.repeat(11)} (가상동, 가상마을아파트)`)).toBeNull();
  });

  test('ownership needs nothing more', () => {
    expect(canProve(card, {circuitId: 'mdl_kr_ownership', scope: 's'}).ok).toBe(true);
  });

  test('a card without signed entries cannot answer any request, before any other check', () => {
    const noSlot = {...card, signedEntries: false};
    const requests: RequestInputs[] = [
      {circuitId: 'mdl_kr_ownership', scope: 's'},
      ageOf(dates('00000000', '20250101')),
      {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '경기도'}]},
    ];
    for (const request of requests) {
      const f = canProve(noSlot, request);
      expect(f.ok).toBe(false);
      expect(f.ok === false && f.why).toBe('noNullifierSource');
    }
  });
});
