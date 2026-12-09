/**
 * The age question as a form: blocks of rows, each row one birth-date
 * condition. Rows in a block must all hold (그리고 / and); any block may
 * (또는 / or). One block is active: the preset buttons fill it, and only it.
 *
 * Every rule and every piece of text the demo page and the app show for this
 * form lives here, in Korean and English; the two surfaces only draw it.
 * Every operation returns a new form and leaves the old one as it was.
 */
import {
  MAX_CONDITIONS,
  MAX_LABEL_LENGTH,
  ageAtLeast,
  ageAtMost,
  ageBetween,
  allOf,
  birthdayOn,
  bornInMonth,
  bornInYear,
  checkConditions,
  checkLabel,
  describeCondition,
  monthDayBetween,
  yearLastDigitIn,
  type BirthCondition,
  type DescribeLanguage,
} from './conditions.js';
import { InputError } from './requests.js';

export type FormLanguage = DescribeLanguage;

/** The first birth date a whole-date row may name (the issuing records start in 1900). */
export const FIRST_BIRTH_DAY = '19000101';

/** What a row compares: the SDK digits pattern, its digit count and an example for an empty end. */
export const WHAT = {
  date: { digits: 'YYYYMMDD', width: 8, from: '19900101', to: '19991231' },
  year: { digits: 'YYYY', width: 4, from: '1990', to: '1999' },
  month: { digits: 'MM', width: 2, from: '01', to: '03' },
  day: { digits: 'DD', width: 2, from: '01', to: '10' },
  monthDay: { digits: 'MMDD', width: 4, from: '0101', to: '0131' },
  yearLast: { digits: '___Y', width: 1, from: '0', to: '4' },
} as const;
export type What = keyof typeof WHAT;
export const WHATS = Object.keys(WHAT) as What[];

export function lookupWhat(key: string): What {
  if (!Object.prototype.hasOwnProperty.call(WHAT, key)) throw new Error(`Unknown comparison '${key}'. Known: ${WHATS.join(', ')}.`);
  return key as What;
}

export interface Row {
  what: What;
  /** A digit set is offered only for one digit (the year's last digit). */
  mode: 'range' | 'set';
  /** Digits as entered (a whole date as YYYYMMDD); empty is an open end. */
  from: string;
  to: string;
  allowed: number[];
  /** The preset this row came from, while that preset's rows are all still as it made them. */
  unit: PresetUnit | null;
}

/**
 * One application of a preset: the rows it made share an id. Its rows in the
 * active block say the preset's name once in the label; `cont` marks the rows
 * of its later groups (inserted as blocks after), which the first group names.
 * Changing, replacing or removing any of its rows dissolves the unit: the rest
 * are said row by row.
 */
export interface PresetUnit {
  id: number;
  key: PresetKey;
  cont: boolean;
}

export interface Block {
  rows: Row[];
}

export interface ConditionForm {
  blocks: Block[];
  /** The row the preset buttons fill; its block is the active block. */
  active: { block: number; row: number };
  /** What the person typed as the label; null while the label follows the rows. */
  typedLabel: string | null;
  /** The next preset unit's id. */
  nextUnit: number;
}

/** The preset buttons, each by today's date in Korea where it is about age. */
export const PRESETS = [
  { key: 'adult', make: (on: Date) => ageAtLeast(19, on) },
  { key: 'minor', make: (on: Date) => ageAtMost(18, on) },
  { key: 'twenties', make: (on: Date) => ageBetween(20, 29, on) },
  { key: 'thirties', make: (on: Date) => ageBetween(30, 39, on) },
  { key: 'forties', make: (on: Date) => ageBetween(40, 49, on) },
  { key: 'upTo20s', make: (on: Date) => ageAtMost(29, on) },
  { key: 'upTo30s', make: (on: Date) => ageAtMost(39, on) },
  { key: 'senior', make: (on: Date) => ageAtLeast(65, on) },
  { key: 'born1985', make: (_on: Date) => bornInYear(1985) },
  { key: 'january', make: (_on: Date) => bornInMonth(1) },
  { key: 'birthday0130', make: (_on: Date) => birthdayOn('0130') },
  { key: 'yearEnd', make: (_on: Date) => monthDayBetween('1225', '0105') },
  { key: 'evenYear', make: (_on: Date) => yearLastDigitIn([0, 2, 4, 6, 8]) },
  { key: 'twentiesJanuary', make: (on: Date) => allOf(ageBetween(20, 29, on), bornInMonth(1)) },
] as const;
export type PresetKey = (typeof PRESETS)[number]['key'];

export function lookupPreset(key: string): (typeof PRESETS)[number] {
  const found = PRESETS.find((p) => p.key === key);
  if (found === undefined) throw new Error(`Unknown preset '${key}'. Known: ${PRESETS.map((p) => p.key).join(', ')}.`);
  return found;
}

/** Why a row cannot be asked for. */
export type RowProblem = 'needDigits' | 'needEnd' | 'width' | 'value';
/** Why the whole form cannot be asked for. */
export type FormProblem = 'none' | 'tooMany';
export type LabelProblem = 'labelEmpty' | 'labelLong' | 'labelControl';

/** Every word the form shows, in both languages. */
export const FORM_TEXT = {
  ko: {
    what: { date: '생년월일 전체', year: '출생 연도', month: '월', day: '일', monthDay: '월·일', yearLast: '연도 끝자리' } as Record<What, string>,
    presets: {
      adult: '만 19세 이상',
      minor: '만 19세 미만',
      twenties: '20대',
      thirties: '30대',
      forties: '40대',
      upTo20s: '20대 이하',
      upTo30s: '30대 이하',
      senior: '만 65세 이상',
      born1985: '1985년생',
      january: '1월생',
      birthday0130: '생일이 1월 30일',
      yearEnd: '연말연시생 (12월 25일~1월 5일)',
      evenYear: '짝수 해 출생',
      twentiesJanuary: '20대이면서 1월생',
    } as Record<PresetKey, string>,
    rowProblem: {
      needDigits: (what: string) => `${what}: 허용할 숫자를 하나 이상 고르세요.`,
      needEnd: (what: string) => `${what}: 범위의 시작이나 끝을 적으세요.`,
      width: (what: string, width: number) => `${what}: ${width}자리 숫자로 적으세요.`,
      value: (what: string) => `${what}: 없는 날짜나 값입니다.`,
    },
    formProblem: { none: '조건을 하나 이상 추가하세요.', tooMany: (max: number) => `조건은 모두 ${max}개까지입니다.` },
    labelProblem: {
      labelEmpty: '요청 제목을 적으세요.',
      labelLong: (max: number) => `요청 제목은 ${max}자까지입니다.`,
      labelControl: '요청 제목에 줄바꿈이나 제어 문자를 넣을 수 없습니다.',
    },
    invalidRows: (n: number) => `조건 ${n}개를 고치거나 빼야 요청할 수 있습니다.`,
    ui: {
      and: '그리고',
      or: '또는',
      addAnd: '+ 그리고 조건',
      addOr: '+ 또는 묶음 추가',
      removeRow: '이 조건 빼기',
      removeBlock: '묶음 삭제',
      clearAll: '조건 모두 지우기',
      block: (n: number) => `묶음 ${n}`,
      editing: '편집 중',
      tapToEdit: '눌러서 편집',
      emptyRow: '위의 버튼을 누르거나 값을 적으세요.',
      from: '부터',
      to: '까지',
      pickDigits: '숫자 고르기',
      range: '범위',
      allowed: '허용할 숫자',
      labelTitle: '앱에 보일 요청 제목',
      labelLimit: (max: number) => `필수, ${max}자 이내`,
      labelHelpPrefilled: '고른 버튼의 이름을 넣어 두었습니다. 서비스에 맞는 제목으로 고쳐 써도 됩니다.',
      labelHelpNeed: '요청 화면 맨 위에 보일 짧은 제목을 적으세요. 조건은 그 아래에 하나씩 따로 보입니다.',
      labelHelpTyped: '직접 쓴 제목입니다. 조건을 바꿔도 그대로입니다.',
      labelPlaceholder: '예: 1월 생일 이벤트 대상 확인',
      previewTitle: '요청 화면에 보이는 것',
      presetsHelp: '버튼은 파란 테두리의 편집 중인 조건 하나에만 들어갑니다. 다른 조건을 고치려면 그 조건을 누르세요.',
    },
  },
  en: {
    what: { date: 'Whole birth date', year: 'Birth year', month: 'Month', day: 'Day', monthDay: 'Month and day', yearLast: 'Last digit of the year' } as Record<What, string>,
    presets: {
      adult: '19 or older',
      minor: 'Under 19',
      twenties: 'In their 20s',
      thirties: 'In their 30s',
      forties: 'In their 40s',
      upTo20s: '29 or younger',
      upTo30s: '39 or younger',
      senior: '65 or older',
      born1985: 'Born in 1985',
      january: 'Born in January',
      birthday0130: 'Birthday on 30 January',
      yearEnd: 'Born 25 December to 5 January',
      evenYear: 'Born in an even year',
      twentiesJanuary: 'In their 20s and born in January',
    } as Record<PresetKey, string>,
    rowProblem: {
      needDigits: (what: string) => `${what}: pick at least one digit.`,
      needEnd: (what: string) => `${what}: enter the start or the end of the range.`,
      width: (what: string, width: number) => `${what}: enter ${width} digits.`,
      value: (what: string) => `${what}: no such date or value.`,
    },
    formProblem: { none: 'Add at least one condition.', tooMany: (max: number) => `Up to ${max} conditions in all.` },
    labelProblem: {
      labelEmpty: 'Enter the request title.',
      labelLong: (max: number) => `The request title is up to ${max} characters.`,
      labelControl: 'The request title cannot hold a line break or control character.',
    },
    invalidRows: (n: number) => `Fix or remove ${n} condition${n === 1 ? '' : 's'} to send the request.`,
    ui: {
      and: 'and',
      or: 'or',
      addAnd: '+ And condition',
      addOr: '+ Or group',
      removeRow: 'Remove this condition',
      removeBlock: 'Remove group',
      clearAll: 'Clear all conditions',
      block: (n: number) => `Group ${n}`,
      editing: 'Editing',
      tapToEdit: 'Tap to edit',
      emptyRow: 'Press a button above or enter a value.',
      from: 'from',
      to: 'to',
      pickDigits: 'Pick digits',
      range: 'Range',
      allowed: 'Digits allowed',
      labelTitle: 'Request title shown in the app',
      labelLimit: (max: number) => `required, up to ${max} characters`,
      labelHelpPrefilled: 'Filled in with the button\'s name. Rewrite it as your service\'s title if you like.',
      labelHelpNeed: 'Write a short title for the top of the request screen. The conditions are listed under it one by one.',
      labelHelpTyped: 'Your own title. It stays when the conditions change.',
      labelPlaceholder: 'e.g. January birthday event check',
      previewTitle: 'What the request screen shows',
      presetsHelp: 'A button fills only the condition being edited (blue border). Tap another condition to edit it.',
    },
  },
} as const;

export function formText(lang: FormLanguage) {
  return FORM_TEXT[lang];
}

/** Why the form cannot be turned into a request; `what` names the row's comparison when it is about one row. */
export class FormError extends Error {
  constructor(
    readonly key: RowProblem | FormProblem,
    readonly what?: What,
  ) {
    super(key);
    this.name = 'FormError';
  }
}

export function newRow(what: What = 'monthDay'): Row {
  // The year's last digit starts as a set of digits (even years); others are ranges.
  return { what, mode: what === 'yearLast' ? 'set' : 'range', from: '', to: '', allowed: [], unit: null };
}

/** A block with one empty row: where "+ 또는 묶음 추가" and clear all start. */
const emptyBlock = (): Block => ({ rows: [newRow()] });

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const validMonthDay = (mm: number, dd: number) => mm >= 1 && mm <= 12 && dd >= 1 && dd <= DAYS_IN_MONTH[mm - 1]!;

function validDate(ymd: string): boolean {
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6));
  const d = Number(ymd.slice(6, 8));
  const date = new Date(Date.UTC(y, m - 1, d));
  return ymd >= FIRST_BIRTH_DAY && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Whether one entered end names a real value of what the row compares. */
function validEnd(what: What, v: string): boolean {
  switch (what) {
    case 'date':
      return validDate(v);
    case 'year':
      return v >= FIRST_BIRTH_DAY.slice(0, 4);
    case 'month':
      return Number(v) >= 1 && Number(v) <= 12;
    case 'day':
      return Number(v) >= 1 && Number(v) <= 31;
    case 'monthDay':
      return validMonthDay(Number(v.slice(0, 2)), Number(v.slice(2, 4)));
    case 'yearLast':
      return true;
  }
}

/** Why this row cannot be asked for, or null. */
export function rowProblem(row: Row): RowProblem | null {
  if (row.mode === 'set') {
    if (row.what !== 'yearLast') return 'value';
    return row.allowed.length === 0 ? 'needDigits' : null;
  }
  const width = WHAT[row.what].width;
  const ends = [row.from.trim(), row.to.trim()];
  if (ends.every((e) => e === '')) return 'needEnd';
  for (const end of ends) if (end !== '' && !new RegExp(`^[0-9]{${width}}$`).test(end)) return 'width';
  for (const end of ends) if (end !== '' && !validEnd(row.what, end)) return 'value';
  return null;
}

export function rowProblemText(row: Row, problem: RowProblem, lang: FormLanguage): string {
  const t = FORM_TEXT[lang];
  const what = t.what[row.what];
  return problem === 'width' ? t.rowProblem.width(what, WHAT[row.what].width) : t.rowProblem[problem](what);
}

export function rowCount(form: ConditionForm): number {
  return form.blocks.reduce((n, b) => n + b.rows.length, 0);
}

/** Every row that cannot be asked for, by block and row index. */
export function badRows(form: ConditionForm): { block: number; row: number; problem: RowProblem }[] {
  const out: { block: number; row: number; problem: RowProblem }[] = [];
  form.blocks.forEach((b, bi) =>
    b.rows.forEach((r, ri) => {
      const problem = rowProblem(r);
      if (problem !== null) out.push({ block: bi, row: ri, problem });
    }),
  );
  return out;
}

function rowCondition(row: Row, group: number): BirthCondition {
  const { digits, width } = WHAT[row.what];
  if (row.mode === 'set') return { kind: 'set', digits, allowed: [...row.allowed].sort((a, b) => a - b), group };
  const from = row.from.trim();
  const to = row.to.trim();
  return { kind: 'range', digits, from: from === '' ? '0'.repeat(width) : from, to: to === '' ? '9'.repeat(width) : to, group };
}

/**
 * The form as SDK conditions: each block that holds rows is one group, in
 * order; an empty block is skipped. An empty end is an open end. Throws
 * FormError for the first row that cannot be asked for, for no condition at
 * all, or for more than MAX_CONDITIONS.
 */
export function toConditions(form: ConditionForm): BirthCondition[] {
  const out: BirthCondition[] = [];
  let group = 0;
  for (const block of form.blocks) {
    if (block.rows.length === 0) continue;
    for (const row of block.rows) {
      const problem = rowProblem(row);
      if (problem !== null) throw new FormError(problem, row.what);
      out.push(rowCondition(row, group));
    }
    group += 1;
  }
  if (out.length === 0) throw new FormError('none');
  if (out.length > MAX_CONDITIONS) throw new FormError('tooMany');
  return checkConditions(out);
}

const BY_DIGITS: Readonly<Record<string, What>> = Object.fromEntries(WHATS.map((k) => [WHAT[k].digits, k]));

/** SDK conditions (a preset's) as rows, group by group, in group order; an open end shows empty. */
export function rowsFromConditions(conditions: readonly BirthCondition[]): Row[][] {
  const groups = new Map<number, Row[]>();
  for (const c of conditions) {
    const what = BY_DIGITS[c.digits];
    if (what === undefined) throw new Error(`No row for digits '${c.digits}'. Known: ${Object.keys(BY_DIGITS).join(', ')}.`);
    const width = WHAT[what].width;
    const row: Row =
      c.kind === 'set'
        ? { what, mode: 'set', from: '', to: '', allowed: [...c.allowed], unit: null }
        : { what, mode: 'range', from: c.from === '0'.repeat(width) ? '' : c.from, to: c.to === '9'.repeat(width) ? '' : c.to, allowed: [], unit: null };
    const rows = groups.get(c.group) ?? [];
    rows.push(row);
    groups.set(c.group, rows);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, rows]) => rows);
}

// ---------------------------------------------------------------------------
// Operations. Each returns a new form.
// ---------------------------------------------------------------------------

/** One block with one empty row, that row active; the label follows the rows. */
export function emptyForm(): ConditionForm {
  return { blocks: [emptyBlock()], active: { block: 0, row: 0 }, typedLabel: null, nextUnit: 1 };
}

/** The form a page starts with: one row filled by a preset. */
export function startForm(key: PresetKey, on: Date): ConditionForm {
  return applyPreset(emptyForm(), key, on);
}

/** Clear all conditions: one block with one empty active row. A typed label stays (it is the service's title, not a condition). */
export const clearAll = (form: ConditionForm): ConditionForm => ({ ...emptyForm(), typedLabel: form.typedLabel, nextUnit: form.nextUnit });

function rowAt(form: ConditionForm, block: number, row: number): Row {
  const r = form.blocks[block]?.rows[row];
  if (r === undefined) throw new Error(`No row ${row} in block ${block}; the form has ${form.blocks.map((b) => b.rows.length).join('/')} rows by block.`);
  return r;
}

/** The row the preset buttons fill. */
export function activate(form: ConditionForm, block: number, row: number): ConditionForm {
  rowAt(form, block, row);
  return { ...form, active: { block, row } };
}

/** Every row of these units said row by row from now on (one of their rows changed, went or was replaced). */
function dissolve(blocks: Block[], ids: ReadonlySet<number>): Block[] {
  if (ids.size === 0) return blocks;
  return blocks.map((b) => ({ rows: b.rows.map((r) => (r.unit !== null && ids.has(r.unit.id) ? { ...r, unit: null } : r)) }));
}

const unitsOf = (rows: readonly Row[]) => new Set(rows.flatMap((r) => (r.unit === null ? [] : [r.unit.id])));

/**
 * A preset into the active row only. Its first group replaces that row in
 * place (one row, or several AND rows that form one unit); a preset of several
 * groups inserts its other groups as blocks right after the active block.
 * Other rows and blocks are untouched, except that a unit the replaced row
 * belonged to is dissolved. Throws FormError('tooMany') when the result would
 * hold more than MAX_CONDITIONS rows (the form is unchanged).
 */
export function applyPreset(form: ConditionForm, key: PresetKey, on: Date): ConditionForm {
  return fillActive(form, key, rowsFromConditions(lookupPreset(key).make(on)));
}

/** applyPreset's step with the preset's groups already as rows (exported for its test). */
export function fillActive(form: ConditionForm, key: PresetKey, groups: Row[][]): ConditionForm {
  if (groups.length === 0) throw new Error(`Preset '${key}' made no conditions.`);
  const { block, row } = form.active;
  const replaced = rowAt(form, block, row);
  const id = form.nextUnit;
  const tag = (rows: Row[], cont: boolean) => rows.map((r) => ({ ...r, unit: { id, key, cont } }));
  let blocks = form.blocks.map((b, i) =>
    i === block ? { rows: [...b.rows.slice(0, row), ...tag(groups[0]!, false), ...b.rows.slice(row + 1)] } : b,
  );
  blocks = [...blocks.slice(0, block + 1), ...groups.slice(1).map((g) => ({ rows: tag(g, true) })), ...blocks.slice(block + 1)];
  blocks = dissolve(blocks, unitsOf([replaced]));
  const next: ConditionForm = { ...form, blocks, nextUnit: id + 1 };
  if (rowCount(next) > MAX_CONDITIONS) throw new FormError('tooMany');
  return next;
}

/** A new block with one empty row after the others; that row becomes active. Refused at MAX_CONDITIONS rows. */
export function addBlock(form: ConditionForm): ConditionForm {
  if (rowCount(form) >= MAX_CONDITIONS) throw new FormError('tooMany');
  return { ...form, blocks: [...form.blocks, emptyBlock()], active: { block: form.blocks.length, row: 0 } };
}

/** An empty row at the end of a block; it becomes active. Refused at MAX_CONDITIONS rows. */
export function addRow(form: ConditionForm, block: number, what: What = 'monthDay'): ConditionForm {
  if (rowCount(form) >= MAX_CONDITIONS) throw new FormError('tooMany');
  if (form.blocks[block] === undefined) throw new Error(`No block ${block}; the form has ${form.blocks.length}.`);
  const blocks = form.blocks.map((b, i) => (i === block ? { rows: [...b.rows, newRow(what)] } : b));
  return { ...form, blocks, active: { block, row: blocks[block]!.rows.length - 1 } };
}

/** A row changed by hand (it becomes active); its preset unit, if any, is dissolved. */
export function setRow(form: ConditionForm, block: number, row: number, value: Row): ConditionForm {
  const old = rowAt(form, block, row);
  const blocks = dissolve(
    form.blocks.map((b, i) => (i === block ? { rows: b.rows.map((r, j) => (j === row ? { ...value, unit: null } : r)) } : b)),
    unitsOf([old]),
  );
  return { ...form, blocks, active: { block, row } };
}

/**
 * A row removed; its preset unit, if any, is dissolved. A block left with no
 * row goes too. When the active row goes, its neighbour in the same block
 * becomes active (the next, else the previous), else a row of the
 * neighbouring block; removing the last row of all leaves one empty row.
 */
export function removeRow(form: ConditionForm, block: number, row: number): ConditionForm {
  const old = rowAt(form, block, row);
  let blocks = dissolve(form.blocks.map((b, i) => (i === block ? { rows: b.rows.filter((_, j) => j !== row) } : b)), unitsOf([old]));
  const blockGone = blocks[block]!.rows.length === 0;
  if (blockGone) blocks = blocks.filter((_, i) => i !== block);
  if (blocks.length === 0) return { ...emptyForm(), typedLabel: form.typedLabel, nextUnit: form.nextUnit };
  const a = form.active;
  let active = a;
  if (a.block === block && a.row === row) {
    if (!blockGone) active = { block, row: Math.min(row, blocks[block]!.rows.length - 1) };
    else active = { block: Math.min(block, blocks.length - 1), row: 0 };
  } else if (a.block === block && a.row > row) active = { block, row: a.row - 1 };
  else if (blockGone && a.block > block) active = { block: a.block - 1, row: a.row };
  return { ...form, blocks, active };
}

/**
 * A block removed (any preset unit it held is dissolved). The active row stays
 * active when another block goes; when its block goes, the first row of the
 * block now in its place (or the last block) becomes active. Removing the only
 * block leaves one empty row.
 */
export function removeBlock(form: ConditionForm, block: number): ConditionForm {
  if (form.blocks[block] === undefined) throw new Error(`No block ${block}; the form has ${form.blocks.length}.`);
  const blocks = dissolve(
    form.blocks.filter((_, i) => i !== block),
    unitsOf(form.blocks[block]!.rows),
  );
  if (blocks.length === 0) return { ...emptyForm(), typedLabel: form.typedLabel, nextUnit: form.nextUnit };
  let active = form.active;
  if (form.active.block === block) active = { block: Math.min(block, blocks.length - 1), row: 0 };
  else if (form.active.block > block) active = { block: form.active.block - 1, row: form.active.row };
  return { ...form, blocks, active };
}

/** The person typed the label: it stops following the blocks. */
export function typeLabel(form: ConditionForm, text: string): ConditionForm {
  return { ...form, typedLabel: text };
}

// ---------------------------------------------------------------------------
// The label.
// ---------------------------------------------------------------------------

/**
 * The one label the form fills in for the person: when the whole request is
 * exactly one preset (one block, every row made by that single application of
 * it), that preset's name. Any other request (two presets, a row made by
 * hand, more than one block) gets no label: the field waits for the service's
 * own short title. A condition line never goes into the label; the request
 * screen lists every condition under it anyway.
 */
export function prefilledLabel(form: ConditionForm, lang: FormLanguage): string | null {
  if (form.blocks.length !== 1) return null;
  const rows = form.blocks[0]!.rows;
  const first = rows[0]?.unit ?? null;
  if (first === null || first.cont) return null;
  if (!rows.every((r) => r.unit !== null && r.unit.id === first.id)) return null;
  return FORM_TEXT[lang].presets[first.key];
}

/**
 * The label the request carries: what the person typed (never overwritten by
 * a change to the conditions), else the single preset's name while the
 * request is exactly that preset, else nothing yet.
 */
export function labelOf(form: ConditionForm, lang: FormLanguage): string {
  return form.typedLabel ?? prefilledLabel(form, lang) ?? '';
}

/** checkLabel's problem codes as the form's label problems. */
const LABEL_PROBLEMS: Readonly<Record<string, LabelProblem>> = { empty: 'labelEmpty', too_long: 'labelLong', control_characters: 'labelControl' };

export function labelProblem(label: string): LabelProblem | null {
  try {
    checkLabel(label);
    return null;
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    const problem = LABEL_PROBLEMS[err.problem];
    if (problem === undefined) throw new Error(`Unknown label problem '${err.problem}'. Known: ${Object.keys(LABEL_PROBLEMS).join(', ')}.`);
    return problem;
  }
}

export function labelProblemText(problem: LabelProblem, lang: FormLanguage): string {
  const t = FORM_TEXT[lang].labelProblem;
  return problem === 'labelLong' ? t.labelLong(MAX_LABEL_LENGTH) : t[problem];
}

/** The preset the active row belongs to, for the buttons' highlight. */
export function activePreset(form: ConditionForm): PresetKey | null {
  return form.blocks[form.active.block]?.rows[form.active.row]?.unit?.key ?? null;
}

/** The request as it stands, or every reason it cannot be sent (in the language given). */
/**
 * What to show under the form while it is being filled: the conditions as they
 * stand whenever every row is complete (even before a label is typed), and
 * every problem still holding the request back. A missing title never hides
 * the conditions it would sit above.
 */
export function formPreview(
  form: ConditionForm,
  lang: FormLanguage,
): { conditions: BirthCondition[] | null; label: string; problems: string[] } {
  const req = formRequest(form, lang);
  if (req.ok) return { conditions: req.conditions, label: req.label, problems: [] };
  const complete = badRows(form).length === 0 && form.blocks.some((b) => b.rows.length > 0) && rowCount(form) <= MAX_CONDITIONS;
  return { conditions: complete ? toConditions(form) : null, label: labelOf(form, lang).trim(), problems: req.problems };
}

export function formRequest(
  form: ConditionForm,
  lang: FormLanguage,
): { ok: true; conditions: BirthCondition[]; label: string } | { ok: false; problems: string[]; badRows: number } {
  const t = FORM_TEXT[lang];
  const bad = badRows(form);
  const problems: string[] = [];
  if (bad.length > 0) problems.push(t.invalidRows(bad.length));
  const filled = form.blocks.some((b) => b.rows.length > 0);
  if (!filled) problems.push(t.formProblem.none);
  if (rowCount(form) > MAX_CONDITIONS) problems.push(t.formProblem.tooMany(MAX_CONDITIONS));
  const label = labelOf(form, lang);
  // With a row that cannot be asked for, that row is what to fix first; the label comes after.
  const lp = form.typedLabel === null && bad.length > 0 ? null : labelProblem(label);
  if (lp !== null) problems.push(labelProblemText(lp, lang));
  if (problems.length > 0) return { ok: false, problems, badRows: bad.length };
  return { ok: true, conditions: toConditions(form), label: checkLabel(label) };
}
