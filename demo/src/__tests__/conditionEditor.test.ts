/**
 * The demo page's age form wiring: the rules are the SDK's (tested there);
 * these check that the page sends clicks to the active row, keeps the label
 * the service types, and marks and removes a bad row.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → the user's run (30대, + 그리고 조건, 1월생) makes one block of two rows; + 또는 묶음 추가, 40대 a second block
 *   state     → clicking a row makes it the active one (blue border, highlight of its preset)
 *   label     → one preset prefills its name; two presets leave it empty and the button off; a typed title stays
 *   failure   → a bad row is red with its reason on the row, × removes it, clear all empties the conditions
 *   N/A hostile / large / authz: text goes in with textContent; the SDK holds the limits
 */
import { describe, expect, it } from 'vitest';
import { emptyForm, startForm, type ConditionForm } from '@kproof/sdk';
import { mountAgeForm, renderConditionLines, type AgeFormParts } from '../conditionEditor';

function page(start: ConditionForm) {
  document.body.innerHTML = `
    <div id="presets"></div><p id="phelp"></p><div id="blocks"></div><button id="clear"></button>
    <small id="ltitle"></small><input id="label" /><small id="help"></small><div id="preview"></div>`;
  const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const parts: AgeFormParts = {
    presets: q('presets'),
    presetsHelp: q('phelp'),
    blocks: q('blocks'),
    label: q<HTMLInputElement>('label'),
    labelTitle: q('ltitle'),
    labelHelp: q('help'),
    clear: q<HTMLButtonElement>('clear'),
    preview: q('preview'),
  };
  const form = mountAgeForm(parts, start, () => undefined);
  const preset = (key: string) => q('presets').querySelector<HTMLButtonElement>(`button[data-preset="${key}"]`)!;
  const click = (el: Element) => (el as HTMLElement).click();
  const byText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const units = () => form.get().blocks.map((b) => b.rows.map((r) => r.unit?.key ?? '-'));
  return { parts, form, preset, click, byText, units };
}

describe('the demo age form', () => {
  it("the user's run: 30대, + 그리고 조건, 1월생 → one block [30대, 1월생]; + 또는 묶음 추가, 40대 → two blocks; the title is theirs to write", () => {
    const p = page(emptyForm());
    p.click(p.preset('thirties'));
    expect(p.parts.label.value).toBe('30대');
    p.click(p.byText('+ 그리고 조건'));
    p.click(p.preset('january'));
    expect(p.units()).toEqual([['thirties', 'january']]);
    // Two presets: no title is made up; the field waits with its example.
    expect(p.parts.label.value).toBe('');
    expect(p.parts.label.placeholder).toBe('예: 1월 생일 이벤트 대상 확인');
    expect(p.parts.preview.textContent).toContain('요청 제목을 적으세요.');
    p.click(p.byText('+ 또는 묶음 추가'));
    p.click(p.preset('forties'));
    expect(p.units()).toEqual([['thirties', 'january'], ['forties']]);
    // The missing title does not hide the conditions: both blocks are listed, the title problem under them.
    expect(p.parts.preview.querySelectorAll('ul.cond-lines')).toHaveLength(2);
    expect(p.parts.preview.querySelector('.cond-problem')!.textContent).toBe('요청 제목을 적으세요.');
    // The active row is drawn as such; clicking another row moves it and the highlight.
    const rows = () => p.parts.blocks.querySelectorAll<HTMLElement>('.cond-row');
    expect(rows()[2]!.classList.contains('active')).toBe(true);
    expect(p.preset('forties').classList.contains('on')).toBe(true);
    p.click(rows()[0]!);
    expect(rows()[0]!.classList.contains('active')).toBe(true);
    expect(p.preset('thirties').classList.contains('on')).toBe(true);
    // A typed title makes the request whole and stays through changes.
    p.parts.label.value = '1월 생일 이벤트 대상 확인';
    p.parts.label.dispatchEvent(new Event('input'));
    p.click(p.preset('senior'));
    expect(p.form.get().typedLabel).toBe('1월 생일 이벤트 대상 확인');
    expect(p.parts.preview.querySelectorAll('ul.cond-lines')).toHaveLength(2);
  });

  it('a bad row is red with its reason, × removes it, clear all empties the conditions', () => {
    const p = page(startForm('adult', new Date()));
    p.click(p.byText('+ 그리고 조건'));
    const bad = p.parts.blocks.querySelector('.cond-row.bad')!;
    expect(bad.classList.contains('active')).toBe(true);
    expect(bad.querySelector('.cond-why')!.textContent).toBe('월·일: 범위의 시작이나 끝을 적으세요.');
    expect(p.parts.preview.textContent).toContain('조건 1개를 고치거나 빼야 요청할 수 있습니다.');
    p.click(bad.querySelector('button.cond-remove')!);
    expect(p.parts.blocks.querySelector('.cond-row.bad')).toBeNull();
    expect(p.parts.label.value).toBe('만 19세 이상');
    p.click(p.parts.clear);
    expect(p.form.get().blocks).toEqual(emptyForm().blocks);
    expect(p.parts.label.value).toBe('');
  });
});

describe('renderConditionLines', () => {
  it('writes 그리고 before every further line of a group and 또는 between groups, as the app does', () => {
    const box = document.createElement('div');
    renderConditionLines(box, [['생년월일 1996.12.11–2006.12.10', '월 01', '일 30'], ['생년월일 1961.12.10 이하']]);
    const lists = Array.from(box.querySelectorAll('ul.cond-lines'));
    expect(lists.map((ul) => Array.from(ul.querySelectorAll('li')).map((li) => li.textContent))).toEqual([
      ['생년월일 1996.12.11–2006.12.10', '그리고 월 01', '그리고 일 30'],
      ['생년월일 1961.12.10 이하'],
    ]);
    expect(Array.from(box.querySelectorAll('.cond-or')).map((e) => e.textContent)).toEqual(['또는']);
    expect(box.querySelectorAll('li.cond-and-line')).toHaveLength(2);
  });

  it('one group of one line has neither word; a hostile line stays text', () => {
    const box = document.createElement('div');
    renderConditionLines(box, [['<img src=x onerror=alert(1)>']]);
    expect(box.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(box.querySelector('img, .cond-or, .cond-and-word')).toBeNull();
  });
});
