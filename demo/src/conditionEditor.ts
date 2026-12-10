/**
 * Draws the age question's form; every rule and every word is the SDK's
 * (sdk/src/conditionForm.ts), this file only puts it on the page and turns
 * clicks into the SDK's operations. One condition row is active (blue border,
 * "편집 중"; its block lightly tinted): the preset buttons fill that row and
 * nothing else. Everything is placed with textContent.
 */
import {
  FIRST_BIRTH_DAY,
  MAX_CONDITIONS,
  MAX_LABEL_LENGTH,
  PRESETS,
  WHAT,
  WHATS,
  activate,
  activePreset,
  addBlock,
  addRow,
  applyPreset,
  clearAll,
  describeConditions,
  formPreview,
  formText,
  labelOf,
  lookupWhat,
  newRow,
  removeBlock,
  removeRow,
  prefilledLabel,
  rowCount,
  rowProblem,
  rowProblemText,
  setRow,
  typeLabel,
  FormError,
  type ConditionForm,
  type Row,
} from '@kproof/sdk';

const LANG = 'ko' as const;
const T = formText(LANG);

/** The page's pieces the form draws into. */
export interface AgeFormParts {
  presets: HTMLElement;
  presetsHelp: HTMLElement;
  blocks: HTMLElement;
  label: HTMLInputElement;
  labelTitle: HTMLElement;
  labelHelp: HTMLElement;
  clear: HTMLButtonElement;
  preview: HTMLElement;
}

export interface AgeForm {
  get(): ConditionForm;
  set(form: ConditionForm): void;
}

/** A whole date as the date input holds it ("1990-01-01") and as the form does ("19900101"). */
const toInputDate = (ymd: string) => (ymd === '' ? '' : `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`);
const fromInputDate = (v: string) => v.replace(/-/g, '');

function button(doc: Document, text: string, className: string, onClick: () => void, label?: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  if (label !== undefined) b.setAttribute('aria-label', label);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** The conditions as lines, groups split by 또는. */
export function renderConditionLines(target: HTMLElement, lines: string[][]): void {
  target.replaceChildren();
  lines.forEach((group, gi) => {
    const doc = target.ownerDocument;
    if (gi > 0) {
      const or = doc.createElement('p');
      or.className = 'cond-or';
      or.textContent = T.ui.or;
      target.append(or);
    }
    const ul = doc.createElement('ul');
    ul.className = 'cond-lines';
    // As the app's request screen writes them: a bullet, then 그리고 before every further line of the group.
    group.forEach((line, i) => {
      const li = doc.createElement('li');
      if (i > 0) {
        li.className = 'cond-and-line';
        const and = doc.createElement('span');
        and.className = 'cond-and-word';
        and.textContent = T.ui.and;
        li.append(and, doc.createTextNode(' '));
      }
      li.append(doc.createTextNode(line));
      ul.append(li);
    });
    target.append(ul);
  });
}

export function mountAgeForm(parts: AgeFormParts, start: ConditionForm, onChange: (form: ConditionForm) => void): AgeForm {
  const doc = parts.blocks.ownerDocument;
  let form = start;

  const update = (next: ConditionForm, redrawBlocks = true) => {
    form = next;
    if (redrawBlocks) drawBlocks();
    drawRest();
    onChange(form);
  };
  /** An operation the cap may refuse: the reason shows in the preview, the form stays. */
  const tryUpdate = (op: () => ConditionForm) => {
    try {
      update(op());
    } catch (err) {
      if (!(err instanceof FormError)) throw err;
      showPreviewProblems([T.formProblem.tooMany(MAX_CONDITIONS)]);
    }
  };

  for (const p of PRESETS) {
    const b = button(doc, T.presets[p.key], 'preset', () => tryUpdate(() => applyPreset(form, p.key, new Date())));
    b.dataset.preset = p.key;
    parts.presets.append(b);
  }
  parts.presetsHelp.textContent = T.ui.presetsHelp;
  parts.labelTitle.textContent = `${T.ui.labelTitle} (${T.ui.labelLimit(MAX_LABEL_LENGTH)})`;
  parts.label.placeholder = T.ui.labelPlaceholder;
  parts.label.addEventListener('input', () => update(typeLabel(form, parts.label.value), false));
  parts.clear.textContent = T.ui.clearAll;
  parts.clear.addEventListener('click', () => update(clearAll(form)));

  function rowView(row: Row, bi: number, ri: number): HTMLElement {
    const box = doc.createElement('div');
    const problem = rowProblem(row);
    box.className = problem === null ? 'cond-row' : 'cond-row bad';
    box.addEventListener('click', (e) => {
      e.stopPropagation();
      if (form.active.block !== bi || form.active.row !== ri) update(activate(form, bi, ri));
    });
    box.dataset.block = String(bi);
    box.dataset.row = String(ri);

    const what = doc.createElement('select');
    what.className = 'cond-what';
    what.setAttribute('aria-label', '비교할 자리');
    for (const key of WHATS) {
      const o = doc.createElement('option');
      o.value = key;
      o.textContent = T.what[key];
      what.append(o);
    }
    what.value = row.what;
    what.addEventListener('change', () => update(setRow(form, bi, ri, newRow(lookupWhat(what.value)))));

    const head = doc.createElement('div');
    head.className = 'cond-head';
    const badge = doc.createElement('span');
    badge.className = 'cond-badge';
    head.append(badge, what);
    if (row.what === 'yearLast') {
      const mode = doc.createElement('select');
      mode.className = 'cond-mode';
      mode.setAttribute('aria-label', '비교 방법');
      for (const [value, text] of [['set', T.ui.pickDigits], ['range', T.ui.range]] as const) {
        const o = doc.createElement('option');
        o.value = value;
        o.textContent = text;
        mode.append(o);
      }
      mode.value = row.mode;
      mode.addEventListener('change', () => update(setRow(form, bi, ri, { ...row, mode: mode.value === 'set' ? 'set' : 'range' })));
      head.append(mode);
    }
    head.append(button(doc, '×', 'cond-remove', () => update(removeRow(form, bi, ri)), T.ui.removeRow));
    box.append(head);

    if (row.mode === 'set') {
      const digits = doc.createElement('div');
      digits.className = 'cond-digits';
      digits.setAttribute('role', 'group');
      digits.setAttribute('aria-label', T.ui.allowed);
      for (let d = 0; d <= 9; d++) {
        const on = row.allowed.includes(d);
        const chip = button(doc, String(d), on ? 'cond-digit on' : 'cond-digit', () =>
          update(setRow(form, bi, ri, { ...row, allowed: on ? row.allowed.filter((x) => x !== d) : [...row.allowed, d] })),
        );
        chip.setAttribute('aria-pressed', String(on));
        digits.append(chip);
      }
      box.append(digits);
    } else {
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
          input.min = toInputDate(FIRST_BIRTH_DAY);
          input.value = toInputDate(row[which]);
        } else {
          input.type = 'text';
          input.inputMode = 'numeric';
          input.maxLength = spec.width;
          input.placeholder = spec[which];
          input.value = row[which];
        }
        // Typing keeps the field focused: the row is re-read, the rest redrawn, this input left alone.
        input.addEventListener('input', () => {
          const value = row.what === 'date' ? fromInputDate(input.value) : input.value.replace(/[^0-9]/g, '');
          const current = form.blocks[bi]!.rows[ri]!;
          form = setRow(form, bi, ri, { ...current, [which]: value });
          refreshRowState(box, bi, ri);
          markActive();
          drawRest();
          onChange(form);
        });
        input.addEventListener('focus', () => {
          if (form.active.block === bi && form.active.row === ri) return;
          form = activate(form, bi, ri);
          markActive();
          drawRest();
          onChange(form);
        });
        wrap.append(small, input);
        return wrap;
      };
      const dash = doc.createElement('span');
      dash.textContent = '~';
      range.append(end('from', T.ui.from), dash, end('to', T.ui.to));
      box.append(range);
    }

    const why = doc.createElement('p');
    why.className = 'cond-why';
    why.setAttribute('role', 'status');
    why.textContent = problem === null ? '' : rowProblemText(row, problem, LANG);
    why.hidden = problem === null;
    box.append(why);
    return box;
  }

  /** A row's red state and reason after typing, without redrawing (and losing focus). */
  function refreshRowState(box: HTMLElement, bi: number, ri: number): void {
    const row = form.blocks[bi]!.rows[ri]!;
    const problem = rowProblem(row);
    box.classList.toggle('bad', problem !== null);
    const why = box.querySelector<HTMLElement>('.cond-why')!;
    why.textContent = problem === null ? '' : rowProblemText(row, problem, LANG);
    why.hidden = problem === null;
  }

  /** The active row (blue border, "편집 중") and its block (tinted), without redrawing. */
  function markActive(): void {
    for (const el of Array.from(parts.blocks.querySelectorAll<HTMLElement>('.cond-block'))) {
      el.classList.toggle('active', Number(el.dataset.block) === form.active.block);
    }
    for (const el of Array.from(parts.blocks.querySelectorAll<HTMLElement>('.cond-row'))) {
      const on = Number(el.dataset.block) === form.active.block && Number(el.dataset.row) === form.active.row;
      el.classList.toggle('active', on);
      el.setAttribute('aria-current', on ? 'true' : 'false');
      el.querySelector('.cond-badge')!.textContent = on ? T.ui.editing : '';
    }
  }

  function drawBlocks(): void {
    parts.blocks.replaceChildren();
    const full = rowCount(form) >= MAX_CONDITIONS;
    form.blocks.forEach((block, bi) => {
      if (bi > 0) {
        const or = doc.createElement('div');
        or.className = 'cond-or';
        or.textContent = T.ui.or;
        parts.blocks.append(or);
      }
      const box = doc.createElement('div');
      box.className = 'cond-block';
      box.dataset.block = String(bi);
      const head = doc.createElement('div');
      head.className = 'cond-block-head';
      const name = doc.createElement('strong');
      name.textContent = T.ui.block(bi + 1);
      const spacer = doc.createElement('span');
      spacer.className = 'cond-block-state';
      head.append(name, spacer, button(doc, T.ui.removeBlock, 'cond-block-remove', () => update(removeBlock(form, bi))));
      box.append(head);
      block.rows.forEach((row, ri) => {
        if (ri > 0) {
          const and = doc.createElement('div');
          and.className = 'cond-and';
          and.textContent = T.ui.and;
          box.append(and);
        }
        box.append(rowView(row, bi, ri));
      });
      const addAnd = button(doc, T.ui.addAnd, 'cond-add', () => tryUpdate(() => addRow(form, bi)));
      addAnd.disabled = full;
      box.append(addAnd);
      parts.blocks.append(box);
    });
    const addOr = button(doc, T.ui.addOr, 'cond-add cond-add-or', () => tryUpdate(() => addBlock(form)));
    addOr.disabled = full;
    parts.blocks.append(addOr);
    if (full) {
      const note = doc.createElement('small');
      note.className = 'cond-full';
      note.textContent = T.formProblem.tooMany(MAX_CONDITIONS);
      parts.blocks.append(note);
    }
    markActive();
  }

  function showPreviewProblems(problems: string[]): void {
    parts.preview.replaceChildren();
    for (const text of problems) {
      const p = doc.createElement('p');
      p.textContent = text;
      parts.preview.append(p);
    }
    parts.preview.classList.add('invalid');
  }

  function drawRest(): void {
    const preset = activePreset(form);
    for (const b of Array.from(parts.presets.querySelectorAll<HTMLButtonElement>('button'))) {
      const on = b.dataset.preset === preset;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const label = labelOf(form, LANG);
    if (doc.activeElement !== parts.label) parts.label.value = label;
    parts.labelHelp.textContent =
      form.typedLabel !== null ? T.ui.labelHelpTyped : prefilledLabel(form, LANG) !== null ? T.ui.labelHelpPrefilled : T.ui.labelHelpNeed;
    // The conditions show as soon as every row is complete, title or not;
    // what still holds the request back is listed under them.
    const preview = formPreview(form, LANG);
    if (preview.conditions === null) return showPreviewProblems(preview.problems);
    parts.preview.classList.remove('invalid');
    renderConditionLines(parts.preview, describeConditions(preview.conditions, LANG));
    for (const text of preview.problems) {
      const p = doc.createElement('p');
      p.className = 'cond-problem';
      p.textContent = text;
      parts.preview.append(p);
    }
  }

  drawBlocks();
  drawRest();
  return {
    get: () => form,
    set(next) {
      update(next);
    },
  };
}
