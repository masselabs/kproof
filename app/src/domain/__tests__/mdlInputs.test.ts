import type {RequestInputs} from '../request';
import {keccak_256} from '@noble/hashes/sha3';
import {toHex, utf8Encode} from '../bytes';
import {buildCircuitInputs, FLAT_LENGTH, nullifierParts, type CardSecrets} from '../mdlInputs';
import {canProve, requestFeasibility, slotForRequestCheck} from '../predicates';
import {identitySlot} from '../ciSlot';
import {addressPrefix, detailFirstWord, referenceFirstItem, referenceLastItemCompact} from '../regions';
import {regionSetBytes, regionSetHash} from '@kproof/sdk';

const CI = 'TestCi0123456789TestCi0123456789TestCi0123456789TestCi0123456789TestCi0123456789ABCDEF==';
const card: CardSecrets = {
  ciSlot: utf8Encode(CI),
  name: '홍길동',
  birth: '20070315',
  telno: '01012345678',
  sex: 'M',
  address: '전북특별자치도 전주시 완산구 효자로 225',
};

const toBytes = (xs: string[]) => Uint8Array.from(xs.map(Number));

describe('circuit inputs', () => {
  test('keccak is Ethereum keccak-256, not SHA3-256', () => {
    expect(toHex(keccak_256(new Uint8Array()))).toBe('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  });

  test('flat lengths match the main() signatures', () => {
    expect(buildCircuitInputs(card, {circuitId: 'mdl_kr_ownership', scope: 's'})).toHaveLength(FLAT_LENGTH.mdl_kr_ownership);
    expect(buildCircuitInputs(card, {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20071208'})).toHaveLength(FLAT_LENGTH.mdl_kr_age);
    expect(buildCircuitInputs(card, {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '전북특별자치도'}]})).toHaveLength(
      FLAT_LENGTH.mdl_kr_region,
    );
    // region: scope 32, nullifier 32, region_set 32, ci 88, address 256, level 1, with_dong 1, with_complex 1, with_building 1, regions 16 x 32
    expect(FLAT_LENGTH).toEqual({mdl_kr_ownership: 274, mdl_kr_age: 162, mdl_kr_region: 956});
  });

  test('nullifier = keccak(keccak(ci slot, 88 bytes) || keccak(scope))', () => {
    const p = nullifierParts(card.ciSlot, 'demo.koreanproof.com');
    const ci = new Uint8Array(88);
    ci.set(utf8Encode(CI));
    const expected = keccak_256(Uint8Array.from([...keccak_256(ci), ...keccak_256(utf8Encode('demo.koreanproof.com'))]));
    expect(toHex(p.nullifier)).toBe(toHex(expected));
    expect(toHex(nullifierParts(card.ciSlot, 'other').nullifier)).not.toBe(toHex(expected));
  });

  test('field order per circuit', () => {
    const age = buildCircuitInputs(card, {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20071208'});
    const base = nullifierParts(card.ciSlot, 's');
    expect(toBytes(age.slice(0, 32))).toEqual(base.scope);
    expect(toBytes(age.slice(32, 64))).toEqual(base.nullifier);
    expect(age.slice(64, 66)).toEqual(['0', '20071208']); // open start is 0
    const both = buildCircuitInputs(card, {circuitId: 'mdl_kr_age', scope: 's', birthFrom: '20070101', birthTo: '20071231'});
    expect(both.slice(64, 66)).toEqual(['20070101', '20071231']);
    const onlyFrom = buildCircuitInputs(card, {circuitId: 'mdl_kr_age', scope: 's', birthFrom: '20070101'});
    expect(onlyFrom.slice(64, 66)).toEqual(['20070101', '99999999']); // open end is 99999999
    expect(toBytes(age.slice(66, 154))).toEqual(base.ci);
    expect(String.fromCharCode(...toBytes(age.slice(154)))).toBe('20070315');

    const own = buildCircuitInputs(card, {circuitId: 'mdl_kr_ownership', scope: 's'});
    expect(own[64]).toBe('0'); // disclose_flags: anonymous
    expect(own.slice(65, 97).every((x) => x === '0')).toBe(true); // owner_commit
    expect(own[own.length - 1]).toBe(String('M'.charCodeAt(0)));

    const one = [{area: '전북특별자치도'}];
    const region = buildCircuitInputs(card, {circuitId: 'mdl_kr_region', scope: 's', regions: one});
    expect(toBytes(region.slice(64, 96))).toEqual(regionSetHash(one));
    expect(region.slice(184, 440).length).toBe(256);
    expect(region[440]).toBe('1'); // level: one word
    expect(region[441]).toBe('0'); // no dong
    expect(region[442]).toBe('0'); // no complex
    expect(region[443]).toBe('0'); // no building
    expect(toBytes(region.slice(444))).toEqual(regionSetBytes(one));

    const dongs = [{area: '서울특별시 강남구', dong: '역삼동'}, {area: '전북특별자치도 전주시', dong: '효자동'}];
    const withDong = buildCircuitInputs(card, {circuitId: 'mdl_kr_region', scope: 's', regions: dongs});
    expect(withDong[440]).toBe('2');
    expect(withDong[441]).toBe('1');
    expect(withDong[442]).toBe('0');
    expect(toBytes(withDong.slice(64, 96))).toEqual(regionSetHash(dongs));

    const units = [{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을 아파트', building: '101동'}];
    const withUnit = buildCircuitInputs(card, {circuitId: 'mdl_kr_region', scope: 's', regions: units});
    expect(withUnit.slice(440, 444)).toEqual(['3', '1', '1', '1']);
    expect(toBytes(withUnit.slice(444))).toEqual(regionSetBytes(units));
    const eup = [{area: '경기도 가상군 가상읍', complex: '가상아파트'}];
    expect(buildCircuitInputs(card, {circuitId: 'mdl_kr_region', scope: 's', regions: eup}).slice(440, 444)).toEqual(['3', '0', '1', '0']);
  });

  test('oversized fields and a missing address are refused', () => {
    for (const n of [0, 87, 89, 176]) {
      expect(() => buildCircuitInputs({...card, ciSlot: new Uint8Array(n)}, {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20250101'})).toThrow(/88/);
    }
    const noAddress = {...card, address: undefined};
    expect(() => buildCircuitInputs(noAddress, {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '경기도'}]})).toThrow(/address/);
  });
});

describe('feasibility before proving', () => {
  // A real card in production: no registration number, no CI, and name + birth is not accepted.
  const realCard = {name: '홍길동', birth: '20070315', address: '경기도 성남시'};
  const ownership = {circuitId: 'mdl_kr_ownership' as const, scope: 's'};

  test('without a valid identity verification the check defers to it, so the button reaches the verification', () => {
    for (const gate of [{kind: 'needed', status: 'none'}, {kind: 'needed', status: 'expired'}, {kind: 'mismatch'}] as const) {
      expect(slotForRequestCheck(gate)).toBe('identity');
      expect(canProve({...realCard, ciSlot: slotForRequestCheck(gate)}, ownership).ok).toBe(true);
    }
  });

  test('with a valid verification the check uses its material', () => {
    const material = 'ab'.repeat(32);
    expect(slotForRequestCheck({kind: 'ok', material, expiresAtMs: 1})).toEqual(identitySlot(material));
  });

  test('deferring to the verification still checks what the card itself decides (age)', () => {
    const card2 = {...realCard, ciSlot: 'identity' as const};
    expect(canProve(card2, {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20071208'}).ok).toBe(true);
    expect(canProve(card2, {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20070314'})).toMatchObject({ok: false, why: 'birthOutside'});
  });

  test('the request screen: a card from another server must be imported again, before anything else', () => {
    const here = 'https://api.example.test';
    const stored = {type: 'comdl_v1_5' as const, importedAt: 'x', importedFrom: here, fields: {name: '홍길동', birth: '20070315', address: '경기도 성남시'}};
    const needed = {kind: 'needed', status: 'none'} as const;
    expect(requestFeasibility(stored, needed, here, ownership).ok).toBe(true);
    for (const from of ['https://stg-api.example.test', `${here}/`, 'http://api.example.test']) {
      expect(requestFeasibility({...stored, importedFrom: from}, needed, here, ownership)).toMatchObject({ok: false, why: 'importAgain'});
    }
    const {importedFrom: _drop, ...legacy} = stored;
    expect(requestFeasibility(legacy, needed, here, ownership)).toMatchObject({ok: false, why: 'importAgain'});
    // A card from here still answers to what the card itself decides.
    expect(requestFeasibility(stored, needed, here, {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20070314'})).toMatchObject({ok: false, why: 'birthOutside'});
  });

  test('nothing to fill the slot is still refused', () => {
    expect(canProve(realCard, ownership)).toMatchObject({ok: false, why: 'noNullifierSource'});
  });

  // The same boundaries as circuits/mdl/kr-age/scripts/post-build.sh, for a card born 2007-03-15.
  test('age: the birth date inside the requested range, ends included', () => {
    const range = (birthFrom?: string, birthTo?: string) => ({circuitId: 'mdl_kr_age' as const, scope: 's', ...(birthFrom && {birthFrom}), ...(birthTo && {birthTo})});
    expect(canProve(card, range('20070101', '20071231')).ok).toBe(true);
    expect(canProve(card, range('20070315', '20070315')).ok).toBe(true);
    expect(canProve(card, range('20070315')).ok).toBe(true);
    expect(canProve(card, range(undefined, '20070315')).ok).toBe(true);
    expect(canProve(card, range('20070316'))).toMatchObject({ok: false, why: 'birthOutside'});
    expect(canProve(card, range(undefined, '20070314'))).toMatchObject({ok: false, why: 'birthOutside'});
    expect(canProve({...card, birth: '2007031'}, range('20070101'))).toMatchObject({ok: false, why: 'birthOutside'});
    expect(canProve({...card, birth: '2007-03-'}, range('20070101'))).toMatchObject({ok: false, why: 'birthOutside'});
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

  test('a card without a ci slot cannot answer any request, before any other check', () => {
    const noSlot = {...card, ciSlot: undefined};
    const requests: RequestInputs[] = [
      {circuitId: 'mdl_kr_ownership', scope: 's'},
      {circuitId: 'mdl_kr_age', scope: 's', birthTo: '20250101'},
      {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '경기도'}]},
    ];
    for (const request of requests) {
      const f = canProve(noSlot, request);
      expect(f.ok).toBe(false);
      expect(f.ok === false && f.why).toBe('noNullifierSource');
    }
  });
});
