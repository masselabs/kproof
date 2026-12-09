/**
 * The demo's age question: rows to SDK conditions and back, the presets, and
 * the editor the page draws.
 *
 * EDGE-CASE MATRIX → coverage
 *   empty     → no row, both ends empty, a digit set with nothing picked — each its own message
 *   boundary  → an open start becomes zeros, an open end nines; 16 rows allowed, the 17th refused and the add buttons off at 16
 *   integrity → every preset round-trips rows → conditions unchanged; a date picker's YYYY-MM-DD becomes YYYYMMDD
 *   hostile   → an unknown comparison is refused by name; malformed digits reach the SDK and are refused there
 *   flow      → editing a row clears nothing else; removing the last row of a block removes the block; '또는' adds a block
 *   N/A authz / race / external dependency: page-local state
 */
import { describe, expect, it, vi } from 'vitest';
import { checkConditions, conditionsHold, describeConditionsText, InputError } from '@kproof/sdk';
import { FormError, PRESETS, WHAT, fromConditions, lookupWhat, newRow, rowCount, toConditions, type Blocks } from '../conditionForm';
import { mountConditionEditor } from '../conditionEditor';

describe('rows to conditions', () => {
  it('blocks become groups, an empty end an open end, a whole date its YYYYMMDD', () => {
    const blocks: Blocks = [
      [{ ...newRow('date'), from: '', to: '2007-12-09' }, { ...newRow('month'), from: '01', to: '01' }],
      [{ ...newRow('yearLast'), mode: 'set', allowed: [8, 0, 4] }],
    ];
    expect(toConditions(blocks)).toEqual([
      { kind: 'range', digits: 'YYYYMMDD', from: '00000000', to: '20071209', group: 0 },
      { kind: 'range', digits: 'MM', from: '01', to: '01', group: 0 },
      { kind: 'set', digits: '___Y', allowed: [0, 4, 8], group: 1 },
    ]);
    expect(toConditions([[{ ...newRow('year'), from: '1990', to: '' }]])).toEqual([{ kind: 'range', digits: 'YYYY', from: '1990', to: '9999', group: 0 }]);
  });

  it.each([
    [[], '조건을 하나 이상 추가하세요.'],
    [[[newRow('monthDay')]], '월·일: 범위의 시작이나 끝을 적으세요.'],
    [[[{ ...newRow('yearLast'), mode: 'set' as const }]], '연도 끝자리: 허용할 숫자를 하나 이상 고르세요.'],
  ])('says what is missing: %j', (blocks, message) => {
    expect(() => toConditions(blocks as Blocks)).toThrow(new FormError(message));
  });

  it('16 rows pass, 17 do not', () => {
    const row = { ...newRow('month'), from: '01', to: '01' };
    expect(toConditions(Array.from({ length: 16 }, () => [row]))).toHaveLength(16);
    expect(() => toConditions(Array.from({ length: 17 }, () => [row]))).toThrow(/16개까지/);
  });

  it('malformed digits pass through to the SDK, which refuses them', () => {
    const conditions = toConditions([[{ ...newRow('monthDay'), from: '130', to: '0130' }]]);
    expect(() => checkConditions(conditions)).toThrow(InputError);
  });

  it('an unknown comparison is refused by name', () => {
    expect(() => lookupWhat('weekday')).toThrow(/Unknown comparison 'weekday'. Known: date, year, month, day, monthDay, yearLast\./);
    expect(() => lookupWhat('__proto__')).toThrow(/Unknown comparison/);
  });
});

describe('presets', () => {
  it.each(PRESETS.map(([label, make]) => [label, make] as const))('%s: rows round-trip to the same conditions, and the SDK accepts them', (_label, make) => {
    const conditions = make();
    expect(toConditions(fromConditions(conditions))).toEqual(conditions);
    expect(checkConditions(conditions)).toEqual(conditions);
  });

  it('say what they ask', () => {
    const say = (label: string) => describeConditionsText(PRESETS.find(([l]) => l === label)![1]());
    expect(say('생일이 1월 30일')).toBe('월·일 01.30');
    expect(say('짝수 해 출생')).toBe('출생 연도 끝자리 0·2·4·6·8 중 하나');
    expect(say('연말연시생 (12월 25일~1월 5일)')).toBe('월·일 12.25–01.05 (해를 넘김)');
    expect(say('20대이면서 1월생')).toMatch(/^생년월일 \d{4}\.\d{2}\.\d{2}–\d{4}\.\d{2}\.\d{2} 그리고 월 01$/);
  });

  it('20대이면서 1월생 holds for a January birth in the range only', () => {
    const conditions = PRESETS.find(([l]) => l === '20대이면서 1월생')![1]();
    const year = new Date().getFullYear() - 25;
    expect(conditionsHold(`${year}0115`, conditions)).toBe(true);
    expect(conditionsHold(`${year}0215`, conditions)).toBe(false);
  });
});

describe('the editor', () => {
  const mount = () => {
    const root = document.createElement('div');
    document.body.append(root);
    const onChange = vi.fn();
    const editor = mountConditionEditor(root, onChange);
    const buttons = (text: string) => [...root.querySelectorAll('button')].filter((b) => b.textContent === text);
    return { root, onChange, editor, buttons };
  };

  it('starts with one add button; adding makes a block, "또는" another', () => {
    const { root, buttons, editor } = mount();
    expect(buttons('+ 조건 추가')).toHaveLength(1);
    buttons('+ 조건 추가')[0]!.click();
    expect(editor.get()).toHaveLength(1);
    buttons('+ 또는 묶음 추가')[0]!.click();
    expect(editor.get()).toHaveLength(2);
    expect([...root.querySelectorAll('.cond-or')].map((e) => e.textContent)).toEqual(['또는']);
    buttons('+ 그리고 조건')[0]!.click();
    expect(editor.get()[0]).toHaveLength(2);
    expect([...root.querySelectorAll('.cond-and')].map((e) => e.textContent)).toEqual(['그리고']);
  });

  it('typing an end reports the change without redrawing (the field keeps focus)', () => {
    const { root, editor, onChange } = mount();
    editor.set([[newRow('month')]]);
    const from = root.querySelector<HTMLInputElement>('input[name="cond-0-0-from"]')!;
    from.focus();
    from.value = '03';
    from.dispatchEvent(new Event('input'));
    expect(editor.get()[0]![0]!.from).toBe('03');
    expect(onChange).toHaveBeenCalled();
    expect(document.activeElement).toBe(from);
  });

  it('the year last digit offers digits 0-9 to pick', () => {
    const { root, editor } = mount();
    editor.set([[newRow('month')]]);
    const what = root.querySelector<HTMLSelectElement>('.cond-what')!;
    what.value = 'yearLast';
    what.dispatchEvent(new Event('change'));
    expect(editor.get()[0]![0]).toMatchObject({ what: 'yearLast', mode: 'set', allowed: [] });
    const chips = [...root.querySelectorAll<HTMLButtonElement>('.cond-digit')];
    expect(chips.map((c) => c.textContent)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    chips[2]!.click();
    expect(editor.get()[0]![0]!.allowed).toEqual([2]);
    expect(root.querySelectorAll('.cond-digit.on')).toHaveLength(1);
  });

  it('removing the last row of a block removes the block', () => {
    const { root, editor } = mount();
    editor.set([[newRow('month')], [newRow('day')]]);
    root.querySelector<HTMLButtonElement>('.cond-remove')!.click();
    expect(editor.get()).toEqual([[newRow('day')]]);
  });

  it('at 16 conditions the add buttons are off and the page says why', () => {
    const { root, editor, buttons } = mount();
    editor.set(Array.from({ length: 16 }, () => [newRow('month')]));
    expect(rowCount(editor.get())).toBe(16);
    expect(buttons('+ 또는 묶음 추가')[0]!.disabled).toBe(true);
    expect(buttons('+ 그리고 조건').every((b) => b.disabled)).toBe(true);
    expect(root.textContent).toContain('조건은 모두 16개까지입니다.');
  });

  it('a whole date uses date pickers bounded from 1900', () => {
    const { root, editor } = mount();
    editor.set([[newRow('date')]]);
    const inputs = [...root.querySelectorAll<HTMLInputElement>('.cond-end input')];
    expect(inputs.map((i) => [i.type, i.min])).toEqual([['date', '1900-01-01'], ['date', '1900-01-01']]);
    const year = (() => {
      editor.set([[newRow('year')]]);
      return root.querySelector<HTMLInputElement>('.cond-end input')!;
    })();
    expect([year.type, year.maxLength, year.placeholder]).toEqual(['text', WHAT.year.width, WHAT.year.from]);
  });
});
