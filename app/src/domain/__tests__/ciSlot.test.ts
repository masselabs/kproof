import {toHex} from '../bytes';
import {
  CI_SLOT_MATERIALS,
  CI_SLOT_PRECEDENCE,
  CiSlotError,
  ciSlotForCheck,
  ciSlotOfCard,
  isCiText,
  selectCiSlot,
  type SlotFields,
} from '../ciSlot';

const NAME = '홍길동';
const BIRTH = '19900101';
const RRN = '9001011234567';
const CI = `${'Ab0+/'.repeat(17)}x==`;
const base = {name: NAME, birth: BIRTH};

// Independently computed: the preimage built in Python (unicodedata NFC, UTF-8),
// hashed with foundry's `cast keccak`; slot = 0x01 || hash || 55 zero bytes.
const GOLDEN = [
  {name: '홍길동', birth: '19900101', rrn: '9001011234567', hash: '76fb96a7128d5f9142c3efaada959da472b7a5ed0cb3f38e6b364a3c8ba4105a'},
  {name: 'Kim 😀 김', birth: '20000229', rrn: '0002293000000', hash: '9680baa0c0779108ce70455a9bd7f37b09db8818a7f0e5a5c20460c5c222b45c'},
];
const slotHex = (hash: string) => `01${hash}${'00'.repeat(55)}`;

function refused(fields: SlotFields): string {
  try {
    selectCiSlot(fields);
  } catch (e) {
    expect(e).toBeInstanceOf(CiSlotError);
    return (e as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('which material fills the slot', () => {
  test('the order is a table: registration number, then CI', () => {
    expect(CI_SLOT_PRECEDENCE).toEqual(['name_birth_rrn', 'ci']);
    expect(Object.keys(CI_SLOT_MATERIALS).sort()).toEqual([...CI_SLOT_PRECEDENCE].sort());
  });

  test('registration number only -> name_birth_rrn', () => {
    expect(selectCiSlot({...base, rrn: RRN}).source).toBe('name_birth_rrn');
  });

  test('CI only -> the CI itself, as 88 ASCII bytes', () => {
    const slot = selectCiSlot({...base, ci: CI});
    expect(slot.source).toBe('ci');
    expect(String.fromCharCode(...slot.bytes)).toBe(CI);
  });

  test('registration number AND CI -> the registration number wins, and the output ignores the CI', () => {
    const both = selectCiSlot({...base, rrn: RRN, ci: CI});
    expect(both.source).toBe('name_birth_rrn');
    expect(toHex(both.bytes)).toBe(toHex(selectCiSlot({...base, rrn: RRN}).bytes));
  });

  test('neither -> refused; there is no name + birth only material', () => {
    expect(refused(base)).toMatch(/neither a resident registration number nor CI/);
    expect(Object.keys(CI_SLOT_MATERIALS)).not.toContain('name_birth');
  });

  test('a present but malformed registration number is an error, never a step to the CI', () => {
    expect(refused({...base, rrn: '123', ci: CI})).toMatch(/13 digits/);
  });
});

describe('name + birth + registration number: layout and determinism', () => {
  test.each(GOLDEN)('golden vector for $name', ({name, birth, rrn, hash}) => {
    const slot = selectCiSlot({name, birth, rrn});
    expect(slot.bytes).toHaveLength(88);
    expect(toHex(slot.bytes)).toBe(slotHex(hash));
  });

  test('the same input gives the same bytes on every call', () => {
    const a = toHex(selectCiSlot({...base, rrn: RRN}).bytes);
    for (let i = 0; i < 5; i++) expect(toHex(selectCiSlot({...base, rrn: RRN}).bytes)).toBe(a);
  });

  test('NFD and NFC spellings of a name give the same bytes (Korean and Latin)', () => {
    const nfd = NAME.normalize('NFD');
    expect(nfd).not.toBe(NAME);
    expect(toHex(selectCiSlot({name: nfd, birth: BIRTH, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot({...base, rrn: RRN}).bytes));
    expect(toHex(selectCiSlot({name: 'José', birth: BIRTH, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot({name: 'José', birth: BIRTH, rrn: RRN}).bytes));
  });

  test('every field changes the bytes', () => {
    const ref = toHex(selectCiSlot({...base, rrn: RRN}).bytes);
    expect(toHex(selectCiSlot({name: '홍길순', birth: BIRTH, rrn: RRN}).bytes)).not.toBe(ref);
    expect(toHex(selectCiSlot({name: NAME, birth: '19900101', rrn: '9001012234567'}).bytes)).not.toBe(ref);
    expect(toHex(selectCiSlot({name: NAME, birth: '20900101', rrn: RRN}).bytes)).not.toBe(ref);
  });

  test('Korean, emoji, mixed scripts and markup- or SQL-shaped names are data', () => {
    for (const name of ['김', 'Kim 😀 김', 'Иван 李 홍', "<b>홍</b>' OR 1=1 --", '%_\\']) {
      expect(selectCiSlot({name, birth: BIRTH, rrn: RRN}).bytes).toHaveLength(88);
    }
  });

  test('name length: 64 bytes after NFC accepted, 65 refused; a long NFD name that composes to 64 is accepted', () => {
    expect(selectCiSlot({name: '가'.repeat(21) + 'a', birth: BIRTH, rrn: RRN}).bytes).toHaveLength(88);
    expect(refused({name: '가'.repeat(21) + 'ab', birth: BIRTH, rrn: RRN})).toMatch(/65 bytes after NFC; at most 64/);
    expect(refused({name: '가'.repeat(43), birth: BIRTH, rrn: RRN})).toMatch(/at most 64/);
    const nfd = ('가'.repeat(21) + 'a').normalize('NFD'); // 127 bytes before NFC
    expect(toHex(selectCiSlot({name: nfd, birth: BIRTH, rrn: RRN}).bytes)).toBe(toHex(selectCiSlot({name: '가'.repeat(21) + 'a', birth: BIRTH, rrn: RRN}).bytes));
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
      expect(selectCiSlot(fields as SlotFields).source).toBe('name_birth_rrn');
      return;
    }
    expect(refused(fields as SlotFields)).toMatch(detail);
  });

  test('the check digit is not validated (numbers since October 2020 end in random digits)', () => {
    for (const last of '0123456789') expect(selectCiSlot({...base, rrn: `900101123456${last}`}).source).toBe('name_birth_rrn');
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
    const derived = selectCiSlot({...base, rrn: RRN}).bytes;
    expect(derived[0]).toBe(0x01);
    expect(derived.slice(33).every((b) => b === 0)).toBe(true);
    const ci = selectCiSlot({...base, ci: CI}).bytes;
    for (const b of ci) expect(b >= 0x2b && b <= 0x7a).toBe(true);
    expect(isCiText(String.fromCharCode(...derived))).toBe(false);
  });

  test('the two materials never produce the same bytes for the same person', () => {
    expect(toHex(selectCiSlot({...base, rrn: RRN}).bytes)).not.toBe(toHex(selectCiSlot({...base, ci: CI}).bytes));
  });

  test('the label is part of the hash: changing it changes every derived slot', () => {
    const before = toHex(selectCiSlot({...base, rrn: RRN}).bytes);
    const row = CI_SLOT_MATERIALS.name_birth_rrn as {label: string};
    const saved = row.label;
    try {
      Object.defineProperty(row, 'label', {value: 'other', configurable: true, writable: true});
      expect(toHex(selectCiSlot({...base, rrn: RRN}).bytes)).not.toBe(before);
    } finally {
      Object.defineProperty(row, 'label', {value: saved, configurable: true, writable: true});
    }
    expect(toHex(selectCiSlot({...base, rrn: RRN}).bytes)).toBe(before);
  });
});

describe('a stored card', () => {
  test('the recorded material is used when the fields still select it', () => {
    expect(ciSlotOfCard({...base, rrn: RRN, ciSource: 'name_birth_rrn'}).source).toBe('name_birth_rrn');
    expect(ciSlotOfCard({...base, ci: CI, ciSource: 'ci'}).source).toBe('ci');
  });

  test.each([
    ['no recorded material', {...base, rrn: RRN}, /ci source 'undefined'/],
    ['__proto__', {...base, rrn: RRN, ciSource: '__proto__'}, /ci source '__proto__'/],
    ['toString', {...base, rrn: RRN, ciSource: 'toString'}, /ci source 'toString'/],
    ['an unknown material', {...base, rrn: RRN, ciSource: 'name_birth'}, /Known: name_birth_rrn, ci/],
    ['recorded CI, fields now carry a registration number', {...base, rrn: RRN, ci: CI, ciSource: 'ci'}, /records ci but its fields select name_birth_rrn/],
    ['recorded registration number, none stored', {...base, ciSource: 'name_birth_rrn'}, /neither/],
  ])('%s is refused', (_n, fields, detail) => {
    expect(() => ciSlotOfCard(fields as Record<string, string>)).toThrow(detail);
    expect(ciSlotForCheck(fields as Record<string, string>)).toBeUndefined();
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
        expect(() => mod.selectCiSlot({...base, rrn: RRN})).toThrow(/does not apply Unicode NFC/);
        expect(mod.selectCiSlot({...base, ci: CI}).source).toBe('ci');
      } finally {
        // eslint-disable-next-line no-extend-native
        String.prototype.normalize = real;
      }
    });
  });
});
