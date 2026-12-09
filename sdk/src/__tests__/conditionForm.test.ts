/**
 * The age form the demo page and the app both draw.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → a preset fills the active block only; 40대 then a new block 20대 makes two groups and "40대 또는 20대"
 *   integrity → a multi-group preset fills the active block with its first group and inserts the rest after it
 *   state     → editing a row clears that block's preset and its label part becomes the mechanical line
 *   state     → a typed label stops following; restore follows again
 *   state     → remove row / remove block / clear all, and which block is active after each
 *   boundary  → 16 conditions: adding a row, a block or a preset past it is refused, the form unchanged
 *   boundary  → every row problem: empty digit set, no end, wrong digit count, a value that is no date/month/day, before 1900
 *   integrity → bad rows are counted and the request names how many; empty and too-long labels refused
 *   contract  → the request's conditions are exactly the blocks in order, empty blocks skipped
 *   N/A authz / network: pure functions
 */
import { describe, expect, it } from 'vitest';
import {
  FORM_TEXT,
  FormError,
  PRESETS,
  activate,
  activePreset,
  addBlock,
  addRow,
  applyPreset,
  autoLabel,
  badRows,
  clearAll,
  emptyForm,
  fillActive,
  formRequest,
  labelOf,
  newRow,
  removeBlock,
  removeRow,
  restoreLabel,
  rowCount,
  rowProblem,
  setRow,
  startForm,
  toConditions,
  typeLabel,
  type Row,
} from '../conditionForm';
import { ageBetween } from '../conditions';

const ON = new Date('2026-12-09T03:00:00Z');
const row = (over: Partial<Row>): Row => ({ ...newRow('monthDay'), ...over });

describe('presets go into the active block only', () => {
  it('40대 in the first block, then a new block with 20대: two groups, label "40대 또는 20대"', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = addBlock(f);
    expect(f.active).toBe(1);
    f = applyPreset(f, 'twenties', ON);
    expect(f.blocks.map((b) => b.preset)).toEqual(['forties', 'twenties']);
    expect(autoLabel(f, 'ko')).toBe('40대 또는 20대');
    expect(autoLabel(f, 'en')).toBe('In their 40s or In their 20s');
    const conditions = toConditions(f);
    expect(conditions.map((c) => c.group)).toEqual([0, 1]);
    expect(conditions.map(({ group, ...c }) => c)).toEqual([...ageBetween(40, 49, ON), ...ageBetween(20, 29, ON)].map(({ group, ...c }) => c));
  });

  it('a preset on another block leaves the other blocks exactly as they were', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = addBlock(f);
    f = applyPreset(f, 'january', ON);
    const first = f.blocks[0];
    f = applyPreset(activate(f, 1), 'evenYear', ON);
    expect(f.blocks[0]).toBe(first);
    expect(f.blocks[1]!.preset).toBe('evenYear');
  });

  it('the highlight follows the active block', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = applyPreset(addBlock(f), 'january', ON);
    expect(activePreset(f)).toBe('january');
    expect(activePreset(activate(f, 0))).toBe('forties');
    expect(activePreset(addBlock(f))).toBeNull();
  });

  it('a preset of several groups fills the active block with the first and inserts the rest right after; the label names it once', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = applyPreset(addBlock(f), 'january', ON);
    f = activate(f, 0);
    const groups = [[row({ what: 'month', from: '01', to: '01' })], [row({ what: 'month', from: '12', to: '12' })]];
    const g = fillActive(f, 'yearEnd', groups);
    expect(g.blocks.map((b) => [b.preset, b.presetCont, b.rows[0]!.from])).toEqual([
      ['yearEnd', false, '01'],
      ['yearEnd', true, '12'],
      ['january', false, '01'],
    ]);
    expect(autoLabel(g, 'ko')).toBe('연말연시생 (12월 25일~1월 5일) 또는 1월생');
    expect(toConditions(g).map((c) => c.group)).toEqual([0, 1, 2]);
    expect(() => fillActive(f, 'yearEnd', [])).toThrow(/made no conditions/);
    // Every listed preset is one group today.
    expect(PRESETS.every((p) => new Set(p.make(ON).map((c) => c.group)).size === 1)).toBe(true);
  });

  it('startForm fills one block with the preset and follows it in the label', () => {
    const f = startForm('adult', ON);
    expect(f.blocks).toHaveLength(1);
    expect(labelOf(f, 'ko')).toBe('만 19세 이상');
  });
});

describe('the label follows the blocks until typed', () => {
  it('editing a row by hand clears the preset and the part becomes the mechanical line', () => {
    let f = applyPreset(emptyForm(), 'january', ON);
    f = setRow(f, 0, 0, { ...f.blocks[0]!.rows[0]!, to: '02' });
    expect(f.blocks[0]!.preset).toBeNull();
    expect(autoLabel(f, 'ko')).toBe('월 01–02');
    f = addRow(f, 0, 'yearLast');
    f = setRow(f, 0, 1, { ...f.blocks[0]!.rows[1]!, allowed: [0, 2] });
    expect(autoLabel(f, 'ko')).toBe('월 01–02 그리고 출생 연도 끝자리 0·2 중 하나');
  });

  it('a row added to a preset block and removed again gives the block its preset back', () => {
    let f = applyPreset(emptyForm(), 'twenties', ON);
    f = addRow(f, 0);
    expect(f.blocks[0]!.preset).toBeNull();
    f = removeRow(f, 0, 1);
    expect(f.blocks[0]!.preset).toBe('twenties');
    expect(autoLabel(f, 'ko')).toBe('20대');
  });

  it('with a bad row the request says the row, not also an empty automatic label; a typed empty label is still said', () => {
    let f = addRow(applyPreset(emptyForm(), 'twenties', ON), 0);
    const req = formRequest(f, 'ko');
    expect(req).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.invalidRows(1)] });
    f = typeLabel(f, ' ');
    expect(formRequest(f, 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.invalidRows(1), FORM_TEXT.ko.labelProblem.labelEmpty] });
    expect(formRequest(emptyForm(), 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.formProblem.none] });
  });

  it('a typed label stops following; restore follows again', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = typeLabel(f, '우리 이벤트');
    f = applyPreset(addBlock(f), 'twenties', ON);
    expect(labelOf(f, 'ko')).toBe('우리 이벤트');
    expect(labelOf(restoreLabel(f), 'ko')).toBe('40대 또는 20대');
  });

  it('a block with a bad row or no rows says nothing in the label', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = addRow(addBlock(f), 1);
    expect(autoLabel(f, 'ko')).toBe('40대');
  });
});

describe('removing', () => {
  const three = () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = applyPreset(addBlock(f), 'twenties', ON);
    return applyPreset(addBlock(f), 'january', ON);
  };

  it('removing a row keeps its block (empty if it was the last), makes it active, clears its preset', () => {
    let f = three();
    f = removeRow(f, 0, 0);
    expect(f.blocks).toHaveLength(3);
    expect(f.blocks[0]!.rows).toEqual([]);
    expect(f.active).toBe(0);
    expect(autoLabel(f, 'ko')).toBe('20대 또는 1월생');
  });

  it('removing the active block activates the block now in its place, or the last', () => {
    let f = activate(three(), 1);
    f = removeBlock(f, 1);
    expect(f.blocks.map((b) => b.preset)).toEqual(['forties', 'january']);
    expect(f.active).toBe(1);
    f = removeBlock(f, 1);
    expect(f.active).toBe(0);
  });

  it('removing a block before the active one keeps the same block active', () => {
    const f = removeBlock(three(), 0);
    expect(f.blocks[f.active]!.preset).toBe('january');
  });

  it('removing the only block leaves one empty active block', () => {
    const f = removeBlock(applyPreset(emptyForm(), 'adult', ON), 0);
    expect(f).toEqual({ ...emptyForm(), typedLabel: null });
  });

  it('clear all: one empty active block, the label following again', () => {
    const f = clearAll(typeLabel(three(), 'x'));
    expect(f).toEqual(emptyForm());
    expect(labelOf(f, 'ko')).toBe('');
  });
});

describe('the 16-condition cap', () => {
  const sixteen = () => {
    let f = emptyForm();
    f = applyPreset(f, 'twentiesJanuary', ON); // 2 rows
    for (let i = 0; i < 14; i++) f = addRow(f, 0, 'yearLast');
    return f;
  };

  it('adding a row, a block or a preset past 16 is refused and the form is unchanged', () => {
    const f = sixteen();
    expect(rowCount(f)).toBe(16);
    expect(() => addRow(f, 0)).toThrow(FormError);
    expect(() => addBlock(f)).toThrow(FormError);
    const g = removeRow(f, 0, 15);
    const withEmpty = addBlock(g);
    expect(() => applyPreset(withEmpty, 'twentiesJanuary', ON)).toThrow(FormError);
    expect(rowCount(withEmpty)).toBe(15);
  });
});

describe('rows that cannot be asked for', () => {
  it.each<[string, Partial<Row>, ReturnType<typeof rowProblem>]>([
    ['an empty digit set', { what: 'yearLast', mode: 'set', allowed: [] }, 'needDigits'],
    ['a digit set on anything but the year digit', { what: 'month', mode: 'set', allowed: [1] }, 'value'],
    ['no end at all', { what: 'month', from: '', to: '' }, 'needEnd'],
    ['"1" for a month', { what: 'month', from: '1', to: '' }, 'width'],
    ['letters', { what: 'day', from: 'a1', to: '' }, 'width'],
    ['month 13', { what: 'month', from: '13', to: '' }, 'value'],
    ['month 00', { what: 'month', from: '', to: '00' }, 'value'],
    ['day 32', { what: 'day', from: '32', to: '' }, 'value'],
    ['02.30', { what: 'monthDay', from: '0230', to: '' }, 'value'],
    ['a date that does not exist', { what: 'date', from: '19990230', to: '' }, 'value'],
    ['a date before 1900', { what: 'date', from: '18991231', to: '' }, 'value'],
    ['a year before 1900', { what: 'year', from: '1899', to: '' }, 'value'],
  ])('%s', (_name, over, problem) => {
    expect(rowProblem(row(over))).toBe(problem);
  });

  it.each<[string, Partial<Row>]>([
    ['02.29 (born on a leap day)', { what: 'monthDay', from: '0229', to: '0229' }],
    ['a wrapping month-day range', { what: 'monthDay', from: '1225', to: '0105' }],
    ['an open start', { what: 'date', from: '', to: '20071209' }],
    ['1900-01-01', { what: 'date', from: '19000101', to: '' }],
  ])('%s is fine', (_name, over) => {
    expect(rowProblem(row(over))).toBeNull();
  });

  it('bad rows are listed by place and the request names how many', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = addRow(f, 0, 'month');
    f = addRow(addBlock(f), 1, 'yearLast');
    expect(badRows(f)).toEqual([
      { block: 0, row: 1, problem: 'needEnd' },
      { block: 1, row: 0, problem: 'needDigits' },
    ]);
    const req = formRequest(f, 'ko');
    expect(req.ok).toBe(false);
    if (!req.ok) {
      expect(req.badRows).toBe(2);
      expect(req.problems[0]).toBe(FORM_TEXT.ko.invalidRows(2));
    }
    expect(() => toConditions(f)).toThrow(FormError);
  });

  it('the request: conditions in block order, empty blocks skipped, the label checked', () => {
    let f = applyPreset(emptyForm(), 'forties', ON);
    f = addBlock(f); // empty, skipped
    f = applyPreset(addBlock(f), 'january', ON);
    const req = formRequest(f, 'ko');
    expect(req).toMatchObject({ ok: true, label: '40대 또는 1월생' });
    if (req.ok) expect(req.conditions.map((c) => c.group)).toEqual([0, 1]);
    expect(formRequest(typeLabel(f, '   '), 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.labelProblem.labelEmpty] });
    expect(formRequest(typeLabel(f, '가'.repeat(81)), 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.labelProblem.labelLong(80)] });
    expect(formRequest(emptyForm(), 'ko')).toMatchObject({ ok: false });
  });
});
