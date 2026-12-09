/**
 * The demo page's age form wiring: the rules are the SDK's (tested there);
 * these check that the page sends clicks to the active block, shows the label
 * the blocks make, and marks and removes a bad row.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → a preset fills only the active block; "40대 또는 20대" in the label field and two groups in the preview
 *   state     → a typed label stays when blocks change; restore brings the automatic one back
 *   failure   → a bad row is red with its reason on the row, × removes it, clear all empties the form
 *   N/A hostile / large / authz: text goes in with textContent; the SDK holds the limits
 */
import { describe, expect, it } from 'vitest';
import { emptyForm, startForm, type ConditionForm } from '@kproof/sdk';
import { mountAgeForm, type AgeFormParts } from '../conditionEditor';

function page(start: ConditionForm) {
  document.body.innerHTML = `
    <div id="presets"></div><p id="phelp"></p><div id="blocks"></div><button id="clear"></button>
    <input id="label" /><small id="help"></small><button id="restore"></button><div id="preview"></div>`;
  const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const parts: AgeFormParts = {
    presets: q('presets'),
    presetsHelp: q('phelp'),
    blocks: q('blocks'),
    label: q<HTMLInputElement>('label'),
    labelHelp: q('help'),
    restore: q<HTMLButtonElement>('restore'),
    clear: q<HTMLButtonElement>('clear'),
    preview: q('preview'),
  };
  const changes: ConditionForm[] = [];
  const form = mountAgeForm(parts, start, (f) => changes.push(f));
  const preset = (key: string) => q('presets').querySelector<HTMLButtonElement>(`button[data-preset="${key}"]`)!;
  const click = (el: Element) => (el as HTMLElement).click();
  const byText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text)!;
  return { parts, form, preset, click, byText, changes };
}

describe('the demo age form', () => {
  it('40대 in the first block, + 또는 묶음 추가, then 20대: label "40대 또는 20대" and two groups', () => {
    const p = page(emptyForm());
    p.click(p.preset('forties'));
    p.click(p.byText('+ 또는 묶음 추가'));
    p.click(p.preset('twenties'));
    expect(p.form.get().blocks.map((b) => b.preset)).toEqual(['forties', 'twenties']);
    expect(p.parts.label.value).toBe('40대 또는 20대');
    expect(p.parts.preview.querySelectorAll('ul.cond-lines')).toHaveLength(2);
    // The active block is drawn as such; the button highlight follows it.
    const blocks = p.parts.blocks.querySelectorAll('.cond-block');
    expect(blocks[1]!.classList.contains('active')).toBe(true);
    expect(p.preset('twenties').classList.contains('on')).toBe(true);
    p.click(blocks[0]!);
    expect(p.preset('forties').classList.contains('on')).toBe(true);
    // Typed text stays; restore follows the blocks again.
    p.parts.label.value = '이벤트';
    p.parts.label.dispatchEvent(new Event('input'));
    p.click(p.preset('senior'));
    expect(p.form.get().typedLabel).toBe('이벤트');
    expect(p.parts.restore.hidden).toBe(false);
    p.click(p.parts.restore);
    expect(p.parts.label.value).toBe('만 65세 이상 또는 20대');
  });

  it('a bad row is red with its reason, × removes it, clear all empties the form', () => {
    const p = page(startForm('adult', new Date()));
    p.click(p.byText('+ 그리고 조건'));
    const bad = p.parts.blocks.querySelector('.cond-row.bad')!;
    expect(bad.querySelector('.cond-why')!.textContent).toBe('월·일: 범위의 시작이나 끝을 적으세요.');
    expect(p.parts.preview.textContent).toContain('조건 1개를 고치거나 빼야 요청할 수 있습니다.');
    p.click(bad.querySelector('button.cond-remove')!);
    expect(p.parts.blocks.querySelector('.cond-row.bad')).toBeNull();
    p.click(p.parts.clear);
    expect(p.form.get()).toEqual(emptyForm());
    expect(p.parts.label.value).toBe('');
  });
});
