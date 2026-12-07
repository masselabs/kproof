import {toHex} from '../bytes';
import {
  CI_SLOT_MATERIALS,
  CI_SLOT_PRECEDENCE,
  checkPrecedence,
  CiSlotError,
  ciSlotForCheck,
  ciSlotForProof,
  ciSlotOfCard,
  IDENTITY_SLOT_MATERIAL,
  identitySlot,
  isCiText,
  selectCiSlot,
  type SlotFields,
} from '../ciSlot';

const NAME = '홍길동';
const BIRTH = '19900101';
const RRN = '9001011234567';
const CI = `${'Ab0+/'.repeat(17)}x==`;
const base = {name: NAME, birth: BIRTH};
/** A row for real users: no name + birth material. */
const REAL = ['name_birth_rrn', 'ci'] as const;
/** A test environment's row (config/env.ts). */
const TEST = ['name_birth_rrn', 'ci', 'name_birth_test'] as const;

// Independently computed: the preimage built in Python (unicodedata NFC, UTF-8),
// hashed with foundry's `cast keccak`; slot = 0x01 || hash || 55 zero bytes.
const GOLDEN = [
  {name: '홍길동', birth: '19900101', rrn: '9001011234567', hash: '76fb96a7128d5f9142c3efaada959da472b7a5ed0cb3f38e6b364a3c8ba4105a'},
  {name: 'Kim 😀 김', birth: '20000229', rrn: '0002293000000', hash: '9680baa0c0779108ce70455a9bd7f37b09db8818a7f0e5a5c20460c5c222b45c'},
];
const slotHex = (hash: string) => `01${hash}${'00'.repeat(55)}`;

function refused(fields: SlotFields): string {
  try {
    selectCiSlot(REAL, fields);
  } catch (e) {
    expect(e).toBeInstanceOf(CiSlotError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('which material fills the slot', () => {
  test('the order is a table: registration number, then CI, then the test material', () => {
    expect(CI_SLOT_PRECEDENCE).toEqual(['name_birth_rrn', 'ci', 'name_birth_test']);
    expect(Object.keys(CI_SLOT_MATERIALS).sort()).toEqual([...CI_SLOT_PRECEDENCE].sort());
  });

  test('registration number only -> name_birth_rrn', () => {
    expect(selectCiSlot(REAL, {...base, rrn: RRN}).source).toBe('name_birth_rrn');
  });

  test('CI only -> the CI itself, as 88 ASCII bytes', () => {
    const slot = selectCiSlot(REAL, {...base, ci: CI});
    expect(slot.source).toBe('ci');
    expect(String.fromCharCode(...slot.bytes)).toBe(CI);
  });

  test('registration number AND CI -> the registration number wins, and the output ignores the CI', () => {
    const both = selectCiSlot(REAL, {...base, rrn: RRN, ci: CI});
    expect(both.source).toBe('name_birth_rrn');
    expect(toHex(both.bytes)).toBe(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes));
  });

  test('neither, in a row without the test material -> refused', () => {
    expect(refused(base)).toMatch(/carries none of: name_birth_rrn, ci/);
  });

  test('a present but malformed registration number is an error, never a step to the CI', () => {
    expect(refused({...base, rrn: '123', ci: CI})).toMatch(/13 digits/);
  });
});

describe('name + birth + registration number: layout and determinism', () => {
  test.each(GOLDEN)('golden vector for $name', ({name, birth, rrn, hash}) => {
    const slot = selectCiSlot(REAL, {name, birth, rrn});
    expect(slot.bytes).toHaveLength(88);
    expect(toHex(slot.bytes)).toBe(slotHex(hash));
  });

  test('the same input gives the same bytes on every call', () => {
    const a = toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes);
    for (let i = 0; i < 5; i++) expect(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes)).toBe(a);
  });

  test('NFD and NFC spellings of a name give the same bytes (Korean and Latin)', () => {
    const nfd = NAME.normalize('NFD');
    expect(nfd).not.toBe(NAME);
    expect(toHex(selectCiSlot(REAL, {name: nfd, birth: BIRTH, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes));
    expect(toHex(selectCiSlot(REAL, {name: 'José', birth: BIRTH, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot(REAL, {name: 'José', birth: BIRTH, rrn: RRN}).bytes));
  });

  test('every field changes the bytes', () => {
    const ref = toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes);
    expect(toHex(selectCiSlot(REAL, {name: '홍길순', birth: BIRTH, rrn: RRN}).bytes)).not.toBe(ref);
    expect(toHex(selectCiSlot(REAL, {name: NAME, birth: '19900101', rrn: '9001012234567'}).bytes)).not.toBe(ref);
    expect(toHex(selectCiSlot(REAL, {name: NAME, birth: '20900101', rrn: RRN}).bytes)).not.toBe(ref);
  });

  test('Korean, emoji, mixed scripts and markup- or SQL-shaped names are data', () => {
    for (const name of ['김', 'Kim 😀 김', 'Иван 李 홍', "<b>홍</b>' OR 1=1 --", '%_\\']) {
      expect(selectCiSlot(REAL, {name, birth: BIRTH, rrn: RRN}).bytes).toHaveLength(88);
    }
  });

  test('name length: 64 bytes after NFC accepted, 65 refused; a long NFD name that composes to 64 is accepted', () => {
    expect(selectCiSlot(REAL, {name: '가'.repeat(21) + 'a', birth: BIRTH, rrn: RRN}).bytes).toHaveLength(88);
    expect(refused({name: '가'.repeat(21) + 'ab', birth: BIRTH, rrn: RRN})).toMatch(/65 bytes after NFC; at most 64/);
    expect(refused({name: '가'.repeat(43), birth: BIRTH, rrn: RRN})).toMatch(/at most 64/);
    const nfd = ('가'.repeat(21) + 'a').normalize('NFD'); // 127 bytes before NFC
    expect(toHex(selectCiSlot(REAL, {name: nfd, birth: BIRTH, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot(REAL, {name: '가'.repeat(21) + 'a', birth: BIRTH, rrn: RRN}).bytes));
  });
});

describe('missing, empty, whitespace and malformed fields (each separately)', () => {
  const ok = {...base, rrn: RRN};
  test.each([
    ['name', 'undefined', {...ok, name: undefined}, /name is missing/],
    ['name', 'null', {...ok, name: null}, /name is not text/],
    ['name', 'empty', {...ok, name: ''}, /name is empty/],
    ['name', 'whitespace', {...ok, name: ' \t '}, /name is only whitespace/],
    ['name', 'ideographic space', {...ok, name: '　'}, /name is only whitespace/],
    ['name', 'a number', {...ok, name: 7}, /name is not text/],
    ['name', 'newline inside', {...ok, name: '홍\n길동'}, /control character/],
    ['name', 'tab inside', {...ok, name: '홍\t길동'}, /control character/],
    ['name', 'C1 control', {...ok, name: '홍\u0085'}, /control character/],
    ['name', 'lone surrogate', {...ok, name: '홍\ud800'}, /lone surrogate/],
    ['birth', 'undefined', {...ok, birth: undefined}, /birth is missing/],
    ['birth', 'null', {...ok, birth: null}, /birth is not text/],
    ['birth', 'empty', {...ok, birth: ''}, /birth is empty/],
    ['birth', 'whitespace', {...ok, birth: '        '}, /birth is only whitespace/],
    ['birth', 'with dashes', {...ok, birth: '1990-01-01'}, /YYYYMMDD/],
    ['birth', '30 February', {...ok, birth: '20000230', rrn: '0002301234567'}, /YYYYMMDD/],
    ['rrn', 'null', {...base, rrn: null}, /rrn is not text/],
    ['rrn', 'empty', {...base, rrn: ''}, /rrn is empty/],
    ['rrn', 'whitespace', {...base, rrn: '             '}, /only whitespace/],
    ['rrn', '12 digits', {...base, rrn: '900101123456'}, /13 digits/],
    ['rrn', '14 digits', {...base, rrn: '90010112345678'}, /13 digits/],
    ['rrn', 'with a dash', {...base, rrn: '900101-123456'}, /13 digits/],
    ['rrn', 'a letter', {...base, rrn: '900101123456X'}, /13 digits/],
    ['rrn', 'full-width digits', {...base, rrn: '９００１０１１２３４５６７'}, /13 digits/],
    ['rrn', 'another birth date', {...base, rrn: '9001021234567'}, /does not start with the birth date/],
    ['rrn', 'another century, same YYMMDD', {name: NAME, birth: '20900101', rrn: RRN}, null],
    ['ci', 'null', {...base, ci: null}, /ci is not text/],
    ['ci', 'empty', {...base, ci: ''}, /ci is empty/],
    ['ci', 'whitespace', {...base, ci: ' '.repeat(88)}, /only whitespace/],
    ['ci', '87 characters', {...base, ci: `${'A'.repeat(85)}==`}, /88 base64/],
    ['ci', '89 characters', {...base, ci: `${'A'.repeat(87)}==`}, /88 base64/],
    ['ci', 'no padding', {...base, ci: 'A'.repeat(88)}, /88 base64/],
    ['ci', 'URL-safe alphabet', {...base, ci: `${'-_'.repeat(43)}==`}, /88 base64/],
  ])('%s %s', (_f, _case, fields, detail) => {
    if (detail === null) {
      // The century digit is not checked against the birth year: only YYMMDD is.
      expect(selectCiSlot(REAL, fields as SlotFields).source).toBe('name_birth_rrn');
      return;
    }
    expect(refused(fields as SlotFields)).toMatch(detail);
  });

  test('the check digit is not validated (numbers since October 2020 end in random digits)', () => {
    for (const last of '0123456789') expect(selectCiSlot(REAL, {...base, rrn: `900101123456${last}`}).source).toBe('name_birth_rrn');
  });

  test('an error message never carries a field value', () => {
    const cases: SlotFields[] = [
      {name: '홍\u0007길동', birth: BIRTH, rrn: RRN},
      {...base, rrn: '9001021234567'},
      {...base, rrn: '90010212345'},
      {...base, ci: `${'Q'.repeat(85)}==`},
      {name: '가'.repeat(30), birth: BIRTH, rrn: RRN},
    ];
    for (const f of cases) {
      const m = refused(f);
      for (const v of [String(f.name), BIRTH, String(f.rrn), String(f.ci), '홍', '9001']) if (v !== 'undefined') expect(m).not.toContain(v);
    }
  });
});

describe('domain separation', () => {
  test('a derived slot starts with tag 0x01, a byte no CI can hold', () => {
    const derived = selectCiSlot(REAL, {...base, rrn: RRN}).bytes;
    expect(derived[0]).toBe(0x01);
    expect(derived.slice(33).every((b) => b === 0)).toBe(true);
    const ci = selectCiSlot(REAL, {...base, ci: CI}).bytes;
    for (const b of ci) expect(b >= 0x2b && b <= 0x7a).toBe(true);
    expect(isCiText(String.fromCharCode(...derived))).toBe(false);
  });

  test('the two materials never produce the same bytes for the same person', () => {
    expect(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes)).not.toBe(toHex(selectCiSlot(REAL, {...base, ci: CI}).bytes));
  });

  test('the label is part of the hash: changing it changes every derived slot', () => {
    const before = toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes);
    const row = CI_SLOT_MATERIALS.name_birth_rrn as {label: string};
    const saved = row.label;
    try {
      Object.defineProperty(row, 'label', {value: 'other', configurable: true, writable: true});
      expect(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes)).not.toBe(before);
    } finally {
      Object.defineProperty(row, 'label', {value: saved, configurable: true, writable: true});
    }
    expect(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes)).toBe(before);
  });
});

describe('a stored card', () => {
  test('the recorded material is used when the fields still select it', () => {
    expect(ciSlotOfCard(REAL, {...base, rrn: RRN, ciSource: 'name_birth_rrn'}).source).toBe('name_birth_rrn');
    expect(ciSlotOfCard(REAL, {...base, ci: CI, ciSource: 'ci'}).source).toBe('ci');
  });

  test.each([
    ['no recorded material', {...base, rrn: RRN}, /ci source 'undefined'/],
    ['__proto__', {...base, rrn: RRN, ciSource: '__proto__'}, /ci source '__proto__'/],
    ['toString', {...base, rrn: RRN, ciSource: 'toString'}, /ci source 'toString'/],
    ['an unknown material', {...base, rrn: RRN, ciSource: 'name_birth'}, /Known: name_birth_rrn, ci/],
    ['recorded CI, fields now carry a registration number', {...base, rrn: RRN, ci: CI, ciSource: 'ci'}, /records ci but its fields select name_birth_rrn/],
    ['recorded registration number, none stored', {...base, ciSource: 'name_birth_rrn'}, /carries none of/],
    ['recorded name + birth in a row that does not accept it', {...base, ciSource: 'name_birth_test'}, /does not accept it|which this environment does not accept/],
  ])('%s is refused', (_n, fields, detail) => {
    expect(() => ciSlotOfCard(REAL, fields as Record<string, string>)).toThrow(detail);
    expect(ciSlotForCheck(REAL, fields as Record<string, string>)).toBeUndefined();
  });
});

describe('the engine', () => {
  test('an engine whose normalize() does nothing is refused rather than hashing NFD bytes', () => {
    jest.isolateModules(() => {
      const real = String.prototype.normalize;
      // eslint-disable-next-line no-extend-native
      String.prototype.normalize = function (this: string) {
        return String(this);
      };
      try {
        const mod = require('../ciSlot') as typeof import('../ciSlot');
        expect(() => mod.selectCiSlot(REAL, {...base, rrn: RRN})).toThrow(/does not apply Unicode NFC/);
        expect(mod.selectCiSlot(REAL, {...base, ci: CI}).source).toBe('ci');
      } finally {
        // eslint-disable-next-line no-extend-native
        String.prototype.normalize = real;
      }
    });
  });
});

describe('name + birth (test environments only)', () => {
  // Independently computed: the preimage built in Python (unicodedata NFC, UTF-8),
  // hashed with foundry's `cast keccak`; slot = 0x02 || hash || 55 zero bytes.
  const TEST_GOLDEN = [
    {name: '홍길동', birth: '19900101', hash: '4b900a7324c9c73cf4e785a079776399869af3af8c0e16562fe09c7cbe6088ef'},
    {name: 'Kim 😀 김', birth: '20000229', hash: '6cefd38b9de5b8984cf97e393fb3e43935972e20241742845631071b60644731'},
  ];

  test.each(TEST_GOLDEN)('golden vector for $name', ({name, birth, hash}) => {
    const slot = selectCiSlot(TEST, {name, birth});
    expect(slot.source).toBe('name_birth_test');
    expect(toHex(slot.bytes)).toBe(`02${hash}${'00'.repeat(55)}`);
  });

  test('a registration number or CI still wins over it', () => {
    expect(selectCiSlot(TEST, {...base, rrn: RRN}).source).toBe('name_birth_rrn');
    expect(selectCiSlot(TEST, {...base, ci: CI}).source).toBe('ci');
    expect(toHex(selectCiSlot(TEST, {...base, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot(REAL, {...base, rrn: RRN}).bytes));
  });

  test('its tag keeps it apart from every other material', () => {
    const test = selectCiSlot(TEST, base).bytes;
    expect(test[0]).toBe(0x02);
    expect(test[0]).not.toBe(CI_SLOT_MATERIALS.name_birth_rrn.tag);
    // A CI is 88 bytes in 0x2B..0x7A, so it can never start with 0x02.
    expect(selectCiSlot(TEST, {...base, ci: CI}).bytes[0]).toBeGreaterThanOrEqual(0x2b);
  });

  test('one person gets one value: the same name and birth always give the same bytes, NFC or NFD', () => {
    const a = toHex(selectCiSlot(TEST, base).bytes);
    for (let i = 0; i < 3; i++) expect(toHex(selectCiSlot(TEST, base).bytes)).toBe(a);
    expect(toHex(selectCiSlot(TEST, {name: NAME.normalize('NFD'), birth: BIRTH}).bytes)).toBe(a);
  });

  test('a different name or birth gives a different value', () => {
    const a = toHex(selectCiSlot(TEST, base).bytes);
    expect(toHex(selectCiSlot(TEST, {name: '홍길순', birth: BIRTH}).bytes)).not.toBe(a);
    expect(toHex(selectCiSlot(TEST, {name: NAME, birth: '19900102'}).bytes)).not.toBe(a);
  });

  test.each([
    ['empty name', {name: '', birth: BIRTH}, /name is empty/],
    ['whitespace name', {name: '  ', birth: BIRTH}, /only whitespace/],
    ['control character', {name: '홍\u0000길동', birth: BIRTH}, /control character/],
    ['no birth', {name: NAME}, /birth is missing/],
    ['impossible birth', {name: NAME, birth: '19900230'}, /YYYYMMDD/],
    ['name over the circuit limit', {name: '가'.repeat(22), birth: BIRTH}, /at most/],
  ])('a malformed %s is refused, never silently hashed', (_n, fields, detail) => {
    expect(() => selectCiSlot(TEST, fields as SlotFields)).toThrow(detail);
  });

  test('a stored card recorded with it proves in a test row and is refused in a real row', () => {
    const card = {...base, ciSource: 'name_birth_test'};
    expect(ciSlotOfCard(TEST, card).source).toBe('name_birth_test');
    expect(() => ciSlotOfCard(REAL, card)).toThrow(/does not accept/);
    expect(ciSlotForCheck(REAL, card)).toBeUndefined();
    expect(ciSlotForCheck(TEST, card)).toBeDefined();
  });

  test('a card recorded with it that now carries a registration number must be imported again', () => {
    expect(() => ciSlotOfCard(TEST, {...base, rrn: RRN, ciSource: 'name_birth_test'})).toThrow(/records name_birth_test but its fields select name_birth_rrn/);
  });
});

describe('an environment\'s material list', () => {
  test.each([
    ['empty', [], /empty/],
    ['an unknown material', ['name_birth_rrn', 'name_birth'], /names 'name_birth'/],
    ['a repeat', ['ci', 'ci'], /not a subset/],
    ['the test material before the others', ['name_birth_test', 'name_birth_rrn'], /not a subset/],
    ['CI before the registration number', ['ci', 'name_birth_rrn'], /not a subset/],
  ])('%s is refused', (_n, list, detail) => {
    expect(() => checkPrecedence(list)).toThrow(detail);
    expect(() => selectCiSlot(list as never, {...base, rrn: RRN})).toThrow(detail);
    expect(() => ciSlotOfCard(list as never, {...base, rrn: RRN, ciSource: 'name_birth_rrn'})).toThrow(detail);
  });

  test.each([[REAL], [TEST], [['ci']], [['name_birth_test']]])('%j is accepted', (list) => {
    expect(checkPrecedence(list)).toEqual(list);
  });
});

describe('the phone identity verification material comes first', () => {
  const MATERIAL = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  // Independently computed with foundry's `cast keccak` over
  // ascii('kproof:ci-slot:identity:v1') || 0x00 || material; slot = 0x03 || hash || 55 zero bytes.
  const GOLDEN_IDENTITY = [
    {material: MATERIAL, hash: 'eb4e221d7a088123ad3872bb50d70dfbdccf52ce156dcd675773dee83282d023'},
    {material: 'FFEEDDCCBBAA99887766554433221100ffeeddccbbaa99887766554433221100', hash: '9ef838b287fe0770b264b18ca1ad17af00510b869e87a32120b4ebc002c0c484'},
  ];

  test.each(GOLDEN_IDENTITY)('golden vector for material $material (either hex case)', ({material, hash}) => {
    expect(toHex(identitySlot(material))).toBe(`03${hash}${'00'.repeat(55)}`);
    expect(toHex(identitySlot(material.toUpperCase()))).toBe(`03${hash}${'00'.repeat(55)}`);
  });

  test('with a material, it fills the slot whatever the card carries, in every environment row', () => {
    for (const precedence of [REAL, TEST]) {
      for (const fields of [
        {...base, rrn: RRN, ciSource: 'name_birth_rrn'},
        {...base, ci: CI, ciSource: 'ci'},
        {...base, ciSource: 'name_birth_test'},
        {...base}, // no recorded material at all
        {...base, ciSource: '__proto__'},
      ]) {
        const slot = ciSlotForProof(precedence, fields, MATERIAL);
        expect(slot.source).toBe('identity');
        expect(toHex(slot.bytes)).toBe(`03${GOLDEN_IDENTITY[0].hash}${'00'.repeat(55)}`);
      }
    }
  });

  test('without a material, the card\'s own material decides exactly as before (ciSlotOfCard), refusals included', () => {
    const fields = {...base, rrn: RRN, ciSource: 'name_birth_rrn'};
    expect(ciSlotForProof(REAL, fields, null)).toEqual(ciSlotOfCard(REAL, fields));
    expect(() => ciSlotForProof(REAL, {...base, ciSource: 'name_birth_test'}, null)).toThrow(CiSlotError);
    expect(() => ciSlotForProof(REAL, {...base, rrn: RRN}, null)).toThrow(CiSlotError);
  });

  test.each([
    ['63 hex characters', MATERIAL.slice(1)],
    ['65 hex characters', `${MATERIAL}0`],
    ['empty', ''],
    ['whitespace', ' '.repeat(64)],
    ['not hex', 'g'.repeat(64)],
    ['0x prefix', `0x${MATERIAL.slice(2)}`],
    ['a number', 1],
    ['__proto__', '__proto__'],
  ])('a malformed material (%s) is refused, never a step down to the card', (_label, material) => {
    expect(() => identitySlot(material)).toThrow(CiSlotError);
    expect(() => ciSlotForProof(REAL, {...base, rrn: RRN, ciSource: 'name_birth_rrn'}, material as string)).toThrow(CiSlotError);
  });

  test('null is not a material: identitySlot refuses it, and for ciSlotForProof it means "no verification"', () => {
    expect(() => identitySlot(null)).toThrow(CiSlotError);
    expect(ciSlotForProof(REAL, {...base, rrn: RRN, ciSource: 'name_birth_rrn'}, null).source).toBe('name_birth_rrn');
  });

  test('domain separation: tag 0x03 is neither a CI byte nor another material\'s tag, and the label is inside the hash', () => {
    const slot = identitySlot(MATERIAL);
    expect(slot[0]).toBe(0x03);
    expect(slot[0] < 0x2b).toBe(true);
    expect([CI_SLOT_MATERIALS.name_birth_rrn.tag, CI_SLOT_MATERIALS.name_birth_test.tag]).not.toContain(slot[0]);
    expect(IDENTITY_SLOT_MATERIAL.label).toBe('kproof:ci-slot:identity:v1');
    expect(toHex(slot.subarray(1, 33))).not.toBe(MATERIAL);
  });
});
