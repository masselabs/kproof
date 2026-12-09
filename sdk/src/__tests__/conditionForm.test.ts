/**
 * The age form the demo page and the app both draw.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → a preset fills only the active row; the user's run (30대, + 그리고, 1월생) gives one block [30대, 1월]; + 또는 + 40대 a second block
 *   integrity → a preset of several AND rows replaces the active row with its rows in place; a multi-group preset inserts its other groups as blocks after
 *   state     → activation: add row / add block activate the new row; removing the active row activates its neighbour in the block, else the next block's row
 *   state     → editing a row of a preset dissolves that preset: highlight and prefilled label go
 *   label     → prefilled only for exactly one preset; two presets / a hand-made row / two blocks → empty; a typed label survives every condition change
 *   boundary  → 16 conditions: a row, a block or a preset past it is refused, the form unchanged
 *   boundary  → every row problem: empty digit set, no end, wrong digit count, a value that is no date/month/day, before 1900
 *   integrity → bad rows counted; the request names how many; an empty or over-80 label refused
 *   contract  → the request's conditions are exactly the blocks in order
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
  formPreview,
  badRows,
  clearAll,
  emptyForm,
  fillActive,
  formRequest,
  labelOf,
  newRow,
  prefilledLabel,
  removeBlock,
  removeRow,
  rowCount,
  rowProblem,
  setRow,
  startForm,
  toConditions,
  typeLabel,
  type ConditionForm,
  type Row,
} from '../conditionForm';
import { ageBetween, bornInMonth } from '../conditions';

const ON = new Date('2026-12-09T03:00:00Z');
const row = (over: Partial<Row>): Row => ({ ...newRow('monthDay'), ...over });
const keys = (f: ConditionForm) => f.blocks.map((b) => b.rows.map((r) => r.unit?.key ?? '-'));
const strip = (cs: { group: number }[]) => cs.map(({ group, ...c }) => c);

describe('a preset goes into the active row only', () => {
  it("the user's run: 30대, + 그리고 조건, 1월생 → one block [30대, 1월]; + 또는 묶음 추가, 40대 → a second block", () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = addRow(f, 0);
    expect(f.active).toEqual({ block: 0, row: 1 });
    f = applyPreset(f, 'january', ON);
    expect(keys(f)).toEqual([['thirties', 'january']]);
    expect(strip(toConditions(f))).toEqual(strip([...ageBetween(30, 39, ON), ...bornInMonth(1)]));
    expect(toConditions(f).map((c) => c.group)).toEqual([0, 0]);
    f = addBlock(f);
    expect(f.active).toEqual({ block: 1, row: 0 });
    f = applyPreset(f, 'forties', ON);
    expect(keys(f)).toEqual([['thirties', 'january'], ['forties']]);
    expect(toConditions(f).map((c) => c.group)).toEqual([0, 0, 1]);
  });

  it('a preset on another row leaves every other row exactly as it was', () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = applyPreset(addRow(f, 0), 'january', ON);
    const first = f.blocks[0]!.rows[0];
    f = applyPreset(f, 'evenYear', ON);
    expect(f.blocks[0]!.rows[0]).toBe(first);
    expect(keys(f)).toEqual([['thirties', 'evenYear']]);
  });

  it('a preset of several AND conditions replaces the active row with its rows in place, as one unit', () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = applyPreset(addRow(addRow(f, 0), 0), 'evenYear', ON); // rows: 30대, empty, 짝수 해 (active 2)
    f = applyPreset(activate(f, 0, 1), 'twentiesJanuary', ON);
    expect(keys(f)).toEqual([['thirties', 'twentiesJanuary', 'twentiesJanuary', 'evenYear']]);
    const unit = f.blocks[0]!.rows[1]!.unit!;
    expect(f.blocks[0]!.rows[2]!.unit).toEqual(unit);
  });

  it('a preset of several groups fills the active row with the first and inserts the rest as blocks right after', () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = applyPreset(addBlock(f), 'january', ON);
    f = activate(f, 0, 0);
    const g = fillActive(f, 'yearEnd', [[row({ what: 'month', from: '01', to: '01' })], [row({ what: 'month', from: '12', to: '12' })]]);
    expect(g.blocks.map((b) => b.rows.map((r) => [r.unit?.key, r.unit?.cont, r.from]))).toEqual([
      [['yearEnd', false, '01']],
      [['yearEnd', true, '12']],
      [['january', false, '01']],
    ]);
    expect(toConditions(g).map((c) => c.group)).toEqual([0, 1, 2]);
    expect(() => fillActive(f, 'yearEnd', [])).toThrow(/made no conditions/);
    expect(PRESETS.every((p) => new Set(p.make(ON).map((c) => c.group)).size === 1)).toBe(true);
  });

  it('replacing one row of a multi-row preset dissolves that preset for its other rows', () => {
    let f = applyPreset(emptyForm(), 'twentiesJanuary', ON);
    f = applyPreset(activate(f, 0, 1), 'evenYear', ON);
    expect(keys(f)).toEqual([['-', 'evenYear']]);
  });

  it('the highlight follows the active row', () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = applyPreset(addRow(f, 0), 'january', ON);
    expect(activePreset(f)).toBe('january');
    expect(activePreset(activate(f, 0, 0))).toBe('thirties');
    expect(activePreset(addRow(f, 0))).toBeNull();
    expect(() => activate(f, 3, 0)).toThrow(/No row 0 in block 3/);
  });

  it('editing a row of a preset by hand dissolves the preset: no highlight, no prefilled label', () => {
    let f = applyPreset(emptyForm(), 'january', ON);
    expect(labelOf(f, 'ko')).toBe('1월생');
    f = setRow(f, 0, 0, { ...f.blocks[0]!.rows[0]!, to: '02' });
    expect(activePreset(f)).toBeNull();
    expect(labelOf(f, 'ko')).toBe('');
  });
});

describe('the label is the service\'s title: prefilled only for exactly one preset', () => {
  it('one preset (one row or several AND rows of it) → its name; startForm too', () => {
    expect(labelOf(startForm('adult', ON), 'ko')).toBe('만 19세 이상');
    expect(prefilledLabel(applyPreset(emptyForm(), 'twentiesJanuary', ON), 'ko')).toBe('20대이면서 1월생');
    expect(prefilledLabel(applyPreset(emptyForm(), 'twentiesJanuary', ON), 'en')).toBe('In their 20s and born in January');
  });

  it('two presets in one block → empty', () => {
    const f = applyPreset(addRow(applyPreset(emptyForm(), 'thirties', ON), 0), 'january', ON);
    expect(labelOf(f, 'ko')).toBe('');
  });

  it('two blocks → empty, even with presets only', () => {
    const f = applyPreset(addBlock(applyPreset(emptyForm(), 'thirties', ON)), 'forties', ON);
    expect(labelOf(f, 'ko')).toBe('');
  });

  it('a hand-made row → empty', () => {
    const f = setRow(emptyForm(), 0, 0, row({ what: 'month', from: '01', to: '01' }));
    expect(labelOf(f, 'ko')).toBe('');
    expect(formRequest(f, 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.labelProblem.labelEmpty] });
  });

  it('the untouched prefill is cleared when a second preset is added, and comes back when it is one preset again', () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = applyPreset(addRow(f, 0), 'january', ON);
    expect(labelOf(f, 'ko')).toBe('');
    f = removeRow(f, 0, 1);
    expect(labelOf(f, 'ko')).toBe('30대');
  });

  it('a typed label survives every condition change, clear all included; an empty typed label stays empty', () => {
    let f = typeLabel(applyPreset(emptyForm(), 'thirties', ON), '1월 생일 이벤트 대상 확인');
    f = applyPreset(addRow(f, 0), 'january', ON);
    f = applyPreset(addBlock(f), 'forties', ON);
    f = removeBlock(f, 0);
    f = clearAll(f);
    expect(labelOf(f, 'ko')).toBe('1월 생일 이벤트 대상 확인');
    expect(labelOf(typeLabel(applyPreset(emptyForm(), 'adult', ON), ''), 'ko')).toBe('');
  });

  it('an empty or over-80 typed label is refused; a row to fix is said before the label', () => {
    const f = applyPreset(addBlock(applyPreset(emptyForm(), 'thirties', ON)), 'forties', ON);
    expect(formRequest(f, 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.labelProblem.labelEmpty] });
    expect(formRequest(typeLabel(f, '가'.repeat(81)), 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.labelProblem.labelLong(80)] });
    expect(formRequest(typeLabel(f, '30대 또는 40대 이벤트'), 'ko')).toMatchObject({ ok: true, label: '30대 또는 40대 이벤트' });
    expect(formRequest(addRow(f, 0), 'ko')).toMatchObject({ ok: false, problems: [FORM_TEXT.ko.invalidRows(1)] });
  });
});

describe('adding, removing and which row is active', () => {
  const two = () => {
    let f = applyPreset(emptyForm(), 'thirties', ON);
    f = applyPreset(addRow(f, 0), 'january', ON); // block 0: 30대, 1월생
    return applyPreset(addBlock(f), 'forties', ON); // block 1: 40대 (active 1,0)
  };

  it('removing the active row activates the next row in its block, else the previous', () => {
    let f = activate(two(), 0, 0);
    f = removeRow(f, 0, 0);
    expect(keys(f)).toEqual([['january'], ['forties']]);
    expect(f.active).toEqual({ block: 0, row: 0 });
    f = removeRow(addRow(f, 0), 0, 1); // the new last row, active → previous
    expect(f.active).toEqual({ block: 0, row: 0 });
  });

  it('removing the last row of a block removes the block and activates the neighbouring block\'s row', () => {
    let f = two();
    f = removeRow(f, 1, 0);
    expect(f.blocks).toHaveLength(1);
    expect(f.active).toEqual({ block: 0, row: 0 });
    f = activate(two(), 0, 1);
    f = removeRow(removeRow(f, 0, 1), 0, 0); // block 0 goes; the active row was in it
    expect(keys(f)).toEqual([['forties']]);
    expect(f.active).toEqual({ block: 0, row: 0 });
  });

  it('removing a row before the active one keeps the same row active', () => {
    const f = removeRow(activate(two(), 0, 1), 0, 0);
    expect(f.blocks[f.active.block]!.rows[f.active.row]!.unit!.key).toBe('january');
  });

  it('removing a block before the active one keeps the same row active; removing the active block activates its neighbour', () => {
    let f = removeBlock(two(), 0);
    expect(f.blocks[f.active.block]!.rows[f.active.row]!.unit!.key).toBe('forties');
    f = removeBlock(activate(two(), 1, 0), 1);
    expect(f.active).toEqual({ block: 0, row: 0 });
  });

  it('removing everything leaves one empty active row; clear all the same', () => {
    let f = removeRow(applyPreset(emptyForm(), 'adult', ON), 0, 0);
    expect(f.blocks).toEqual(emptyForm().blocks);
    expect(f.active).toEqual({ block: 0, row: 0 });
    f = removeBlock(applyPreset(emptyForm(), 'adult', ON), 0);
    expect(f.blocks).toEqual(emptyForm().blocks);
    expect(clearAll(two()).blocks).toEqual(emptyForm().blocks);
  });
});

describe('the 16-condition cap', () => {
  it('adding a row, a block or a preset past 16 is refused and the form is unchanged', () => {
    let f = applyPreset(emptyForm(), 'twentiesJanuary', ON); // 2 rows
    for (let i = 0; i < 14; i++) f = addRow(f, 0, 'yearLast');
    expect(rowCount(f)).toBe(16);
    expect(() => addRow(f, 0)).toThrow(FormError);
    expect(() => addBlock(f)).toThrow(FormError);
    // Replacing one row with a preset of two rows: 16 → 17, refused; at 15 rows → 16, allowed.
    const g = activate(f, 0, 14);
    expect(() => applyPreset(g, 'twentiesJanuary', ON)).toThrow(FormError);
    expect(rowCount(g)).toBe(16);
    expect(rowCount(applyPreset(activate(removeRow(f, 0, 15), 0, 14), 'twentiesJanuary', ON))).toBe(16);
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
    f = addBlock(f);
    f = setRow(f, 1, 0, { ...newRow('yearLast') });
    expect(badRows(f)).toEqual([
      { block: 0, row: 1, problem: 'needEnd' },
      { block: 1, row: 0, problem: 'needDigits' },
    ]);
    const req = formRequest(f, 'ko');
    expect(req).toMatchObject({ ok: false, badRows: 2, problems: [FORM_TEXT.ko.invalidRows(2)] });
    expect(() => toConditions(f)).toThrow(FormError);
  });
});

describe('formPreview: the conditions show before the title is typed', () => {
  it('two presets, no title: both conditions are shown and the missing title is the only problem', () => {
    let f = startForm('thirties', ON);
    f = addRow(f, 0);
    f = applyPreset(f, 'january', ON);
    const p = formPreview(f, 'ko');
    expect(p.conditions).toHaveLength(2);
    expect(p.label).toBe('');
    expect(p.problems).toEqual(['요청 제목을 적으세요.']);
  });

  it('a typed title: conditions and title, no problem', () => {
    let f = startForm('thirties', ON);
    f = addRow(f, 0);
    f = applyPreset(f, 'january', ON);
    f = typeLabel(f, '이벤트 대상 확인');
    expect(formPreview(f, 'ko')).toMatchObject({ label: '이벤트 대상 확인', problems: [] });
    expect(formPreview(f, 'ko').conditions).toHaveLength(2);
  });

  it('an incomplete row: no conditions shown, the row problem is listed', () => {
    let f = startForm('thirties', ON);
    f = addRow(f, 0);
    const p = formPreview(f, 'ko');
    expect(p.conditions).toBeNull();
    expect(p.problems.join(' ')).toContain('조건 1개를 고치거나 빼야');
  });
});
