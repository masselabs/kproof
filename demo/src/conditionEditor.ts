/**
 * Draws the age question's condition blocks and keeps them in a Blocks value.
 * Each row: what to compare, then a range (from–to; empty is an open end) or,
 * for the year's last digit, the digits allowed. Rows in a block are joined by
 * "그리고"; blocks by "또는". Everything is placed with textContent.
 */
import { MAX_CONDITIONS } from '@kproof/sdk';
import { WHAT, lookupWhat, newRow, rowCount, type Blocks, type Row, type What } from './conditionForm';

export interface ConditionEditor {
  set(blocks: Blocks): void;
  get(): Blocks;
}

function button(doc: Document, text: string, className: string, onClick: () => void, label?: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  if (label !== undefined) b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

export function mountConditionEditor(root: HTMLElement, onChange: (blocks: Blocks) => void): ConditionEditor {
  const doc = root.ownerDocument;
  let blocks: Blocks = [];

  const changed = (redraw: boolean) => {
    if (redraw) draw();
    onChange(blocks);
  };

  function rowView(row: Row, bi: number, ri: number): HTMLElement {
    const box = doc.createElement('div');
    box.className = 'cond-row';
    box.dataset.block = String(bi);
    box.dataset.row = String(ri);

    const what = doc.createElement('select');
    what.className = 'cond-what';
    what.setAttribute('aria-label', '비교할 자리');
    for (const [key, spec] of Object.entries(WHAT)) {
      const o = doc.createElement('option');
      o.value = key;
      o.textContent = spec.label;
      what.append(o);
    }
    what.value = row.what;
    what.addEventListener('change', () => {
      const next = lookupWhat(what.value);
      // The year's last digit starts as a set of digits (even years); others are ranges.
      blocks[bi]![ri] = { ...newRow(next), mode: next === 'yearLast' ? 'set' : 'range' };
      changed(true);
    });

    const remove = button(doc, '×', 'cond-remove', () => {
      blocks[bi]!.splice(ri, 1);
      blocks = blocks.filter((rows) => rows.length > 0);
      changed(true);
    }, '이 조건 빼기');

    const head = doc.createElement('div');
    head.className = 'cond-head';
    head.append(what);

    if (row.what === 'yearLast') {
      const mode = doc.createElement('select');
      mode.className = 'cond-mode';
      mode.setAttribute('aria-label', '비교 방법');
      for (const [value, text] of [['set', '숫자 고르기'], ['range', '범위']] as const) {
        const o = doc.createElement('option');
        o.value = value;
        o.textContent = text;
        mode.append(o);
      }
      mode.value = row.mode;
      mode.addEventListener('change', () => {
        blocks[bi]![ri] = { ...row, mode: mode.value === 'set' ? 'set' : 'range' };
        changed(true);
      });
      head.append(mode);
    }
    head.append(remove);
    box.append(head);

    if (row.mode === 'set') {
      const digits = doc.createElement('div');
      digits.className = 'cond-digits';
      digits.setAttribute('role', 'group');
      digits.setAttribute('aria-label', '허용할 숫자');
      for (let d = 0; d <= 9; d++) {
        const on = row.allowed.includes(d);
        const chip = button(doc, String(d), on ? 'cond-digit on' : 'cond-digit', () => {
          const allowed = on ? row.allowed.filter((x) => x !== d) : [...row.allowed, d];
          blocks[bi]![ri] = { ...row, allowed };
          changed(true);
        });
        chip.setAttribute('aria-pressed', String(on));
        digits.append(chip);
      }
      box.append(digits);
      return box;
    }

    const spec = WHAT[row.what];
    const range = doc.createElement('div');
    range.className = 'cond-range';
    const end = (which: 'from' | 'to', label: string) => {
      const wrap = doc.createElement('label');
      wrap.className = 'cond-end';
      const small = doc.createElement('small');
      small.textContent = label;
      const input = doc.createElement('input');
      input.name = `cond-${bi}-${ri}-${which}`;
      if (row.what === 'date') {
        input.type = 'date';
        input.min = '1900-01-01';
      } else {
        input.type = 'text';
        input.inputMode = 'numeric';
        input.maxLength = spec.width;
        input.placeholder = spec[which];
      }
      input.value = row[which];
      input.addEventListener('input', () => {
        blocks[bi]![ri] = { ...blocks[bi]![ri]!, [which]: input.value };
        changed(false);
      });
      wrap.append(small, input);
      return wrap;
    };
    const dash = doc.createElement('span');
    dash.textContent = '~';
    range.append(end('from', '부터'), dash, end('to', '까지'));
    box.append(range);
    return box;
  }

  function draw(): void {
    root.replaceChildren();
    const full = rowCount(blocks) >= MAX_CONDITIONS;
    blocks.forEach((rows, bi) => {
      if (bi > 0) {
        const or = doc.createElement('div');
        or.className = 'cond-or';
        or.textContent = '또는';
        root.append(or);
      }
      const block = doc.createElement('div');
      block.className = 'cond-block';
      rows.forEach((row, ri) => {
        if (ri > 0) {
          const and = doc.createElement('div');
          and.className = 'cond-and';
          and.textContent = '그리고';
          block.append(and);
        }
        block.append(rowView(row, bi, ri));
      });
      const addAnd = button(doc, '+ 그리고 조건', 'cond-add', () => {
        blocks[bi]!.push(newRow());
        changed(true);
      });
      addAnd.disabled = full;
      block.append(addAnd);
      root.append(block);
    });
    const addOr = button(doc, blocks.length === 0 ? '+ 조건 추가' : '+ 또는 묶음 추가', 'cond-add cond-add-or', () => {
      blocks.push([newRow()]);
      changed(true);
    });
    addOr.disabled = full;
    root.append(addOr);
    if (full) {
      const note = doc.createElement('small');
      note.textContent = `조건은 모두 ${MAX_CONDITIONS}개까지입니다.`;
      root.append(note);
    }
  }

  draw();
  return {
    set(next: Blocks) {
      blocks = next.map((rows) => rows.map((r) => ({ ...r, allowed: [...r.allowed] })));
      draw();
    },
    get: () => blocks,
  };
}

export type { What };
