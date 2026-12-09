import QRCode from 'qrcode';
import './tokens.css';
import './style.css';
import { RelayClient, SI_DO, regionLabel, birthRangeForAge, type RegionArea, birthRangeForYear, buildInputs, verifyAnswer, type BirthRange, type CircuitId } from '@kproof/sdk';
import { DEPTH_LABELS } from './addressSearch';
import { DEPTHS, SearchError, lookupDepth, pageCount, pageNumbers, placeOptions, searchAddresses, type Depth, type SearchItem, type SearchRefusal } from '@kproof/sdk';
import { verifyOffChain } from '@kproof/sdk/offchain';
import { CHOICES, lookupChoice } from './choices';
import { describeBirthRange, pickerToYmd, ymdToPicker } from './birthField';
import { ENVIRONMENTS, loadConfig } from './config';
import { describeError } from './messages';
import { createVerifier } from './verification';
import { renderResult, statusText } from './view';
import { startShell } from './shell';

const DAPP_NAME = 'KProof 데모';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const config = loadConfig();
const relay = new RelayClient({ apiUrl: config.apiUrl });

const form = el<HTMLFormElement>('request-form');
const choices = el<HTMLFieldSetElement>('circuit-choices');
const submit = el<HTMLButtonElement>('submit');
const formError = el<HTMLParagraphElement>('form-error');
const panel = el<HTMLElement>('request-panel');
const statusLine = el<HTMLParagraphElement>('status');
const result = el<HTMLDivElement>('result');
const openApp = el<HTMLAnchorElement>('open-app');
const requestIdText = el<HTMLElement>('request-id');
const qr = el<HTMLCanvasElement>('qr');

const { badge, verify: verifyEnvironment } = ENVIRONMENTS[config.env];
el('env-badge').textContent = badge;

startShell(document, window, {
  cuEnv: { apiUrl: config.apiUrl, environment: verifyEnvironment },
  loadCu: () => import('./cu/mount').then((m) => m.mountCu),
  onCuError: (err) => {
    el('panel-cu').textContent = `CU 데모를 불러오지 못했습니다: ${err instanceof Error ? err.message : String(err)}`;
  },
});

// The age condition is a birth-date range. The buttons fill it from today's
// date in Korea (만 19세 이상 = born on or before this day 19 years ago); the
// sentence under it says who the range admits.
const birthFrom = form.elements.namedItem('birthFrom') as HTMLInputElement;
const birthTo = form.elements.namedItem('birthTo') as HTMLInputElement;
const presetBox = el<HTMLDivElement>('birth-presets');
const birthSummary = el<HTMLParagraphElement>('birth-summary');
let presetLabel: string | null = null;

function birthRange(): BirthRange {
  return { birthFrom: pickerToYmd(birthFrom.value), birthTo: pickerToYmd(birthTo.value) };
}
function showBirth(): void {
  const sentence = describeBirthRange(birthRange());
  birthSummary.textContent = presetLabel === null ? sentence : `${presetLabel}: ${sentence}`;
}
const PRESETS: ReadonlyArray<[string, () => BirthRange]> = [
  ['만 19세 이상', () => birthRangeForAge({ minAge: 19 }, new Date())],
  ['만 19세 미만', () => birthRangeForAge({ maxAge: 18 }, new Date())],
  ['20대', () => birthRangeForAge({ minAge: 20, maxAge: 29 }, new Date())],
  ['30대', () => birthRangeForAge({ minAge: 30, maxAge: 39 }, new Date())],
  ['40대', () => birthRangeForAge({ minAge: 40, maxAge: 49 }, new Date())],
  ['20대 이하', () => birthRangeForAge({ maxAge: 29 }, new Date())],
  ['30대 이하', () => birthRangeForAge({ maxAge: 39 }, new Date())],
  ['만 65세 이상', () => birthRangeForAge({ minAge: 65 }, new Date())],
  ['1985년생', () => birthRangeForYear(1985)],
];
function applyPreset(label: string, make: () => BirthRange, button: HTMLButtonElement): void {
  const range = make();
  birthFrom.value = ymdToPicker(range.birthFrom);
  birthTo.value = ymdToPicker(range.birthTo);
  presetLabel = label;
  for (const b of Array.from(presetBox.querySelectorAll('button'))) b.classList.toggle('on', b === button);
  showBirth();
}
for (const [label, make] of PRESETS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'preset';
  b.textContent = label;
  b.addEventListener('click', () => applyPreset(label, make, b));
  presetBox.append(b);
}
for (const input of [birthFrom, birthTo]) {
  input.addEventListener('input', () => {
    presetLabel = null;
    for (const b of Array.from(presetBox.querySelectorAll('button'))) b.classList.remove('on');
    showBirth();
  });
}
applyPreset(PRESETS[0]![0], PRESETS[0]![1], presetBox.querySelector('button')!);
el('birth-range-note').textContent = '나이 버튼은 오늘(한국 날짜) 기준 생년월일 범위로 바뀝니다. 생년월일 자체는 서비스에 가지 않습니다.';

let selected: CircuitId = 'mdl_kr_age';
for (const [id, spec] of Object.entries(CHOICES) as Array<[CircuitId, typeof CHOICES[CircuitId]]>) {
  const label = document.createElement('label');
  label.className = 'choice';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'circuit';
  input.value = id;
  input.checked = id === selected;
  const title = document.createElement('strong');
  title.textContent = spec.title;
  const question = document.createElement('span');
  question.textContent = spec.question;
  label.append(input, title, question);
  choices.append(label);
}

// The region question: pick how far to check, search, add places. The
// places are kept as search results and turned into request areas at the
// chosen depth when the request is made, so changing the depth re-reads them.
let depth: Depth = 'complex';
const MAX_PLACES = 16;
// The places to check, each fixed as a request area when added. They all
// have the chosen depth: changing it empties the list.
const picked: RegionArea[] = [];
const searchInput = el<HTMLInputElement>('region-q');
const searchError = el<HTMLParagraphElement>('region-search-error');
const searchResults = el<HTMLUListElement>('region-results');
const pickedList = el<HTMLUListElement>('region-picked');
const depthBox = el<HTMLDivElement>('region-depths');
for (const d of DEPTHS) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'depth';
  input.value = d;
  input.checked = d === depth;
  label.append(input, document.createTextNode(` ${DEPTH_LABELS[d]}`));
  depthBox.append(label);
}

function showSearchError(message: string): void {
  searchError.textContent = message;
  searchError.hidden = false;
}

function renderPicked(): void {
  pickedList.replaceChildren();
  if (picked.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '아직 없습니다. 검색 결과에서 추가하세요.';
    pickedList.append(li);
    return;
  }
  picked.forEach((p, index) => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = regionLabel(p);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '빼기';
    remove.addEventListener('click', () => {
      picked.splice(index, 1);
      renderPicked();
    });
    li.append(text, remove);
    pickedList.append(li);
  });
}

depthBox.addEventListener('change', (e) => {
  depth = lookupDepth((e.target as HTMLInputElement).value);
  showDepthInputs();
  if (lastResults.length > 0) renderResults(lastResults);
  picked.length = 0;
  renderPicked();
});

function addPlace(region: RegionArea): void {
  searchError.hidden = true;
  if (picked.length >= MAX_PLACES) return showSearchError(`최대 ${MAX_PLACES}곳까지 추가할 수 있습니다.`);
  if (picked.some((p) => regionLabel(p) === regionLabel(region))) return showSearchError('이미 추가한 곳입니다.');
  picked.push(region);
  renderPicked();
}

// The si/do depth: the 17 si/do names to pick from, since the address search
// does not look up a si/do or si/gun/gu name alone.
const sidoRow = el<HTMLDivElement>('region-sido');
const sidoSelect = el<HTMLSelectElement>('region-sido-select');
for (const s of SI_DO) {
  const o = document.createElement('option');
  o.value = s;
  o.textContent = s;
  sidoSelect.append(o);
}
el('region-sido-add').addEventListener('click', () => {
  searchError.hidden = true;
  if (picked.length >= MAX_PLACES) return showSearchError(`최대 ${MAX_PLACES}곳까지 추가할 수 있습니다.`);
  const sido = SI_DO.find((s) => s === sidoSelect.value);
  if (sido === undefined) return showSearchError('시·도를 고르세요.');
  addPlace({ area: sido });
});
const searchRow = el<HTMLDivElement>('region-search-row');
function showDepthInputs(): void {
  sidoRow.hidden = depth !== 'sido';
  searchRow.hidden = depth === 'sido';
  searchResults.hidden = depth === 'sido';
}
showDepthInputs();

const SEARCH_MESSAGES: Record<SearchRefusal, string> = {
  too_broad: '시·도나 시·군·구 이름만으로는 검색되지 않습니다. 그 안의 동 이름이나 도로명을 함께 넣으세요(예: 성남시 정자동). 결과는 고른 범위로 묶여 나옵니다.',
  too_many: '검색 결과가 너무 많습니다. 동 이름이나 도로명을 더해 좁혀 주세요.',
  keyword: '이 검색어로는 찾을 수 없습니다. 동 이름, 도로명이나 아파트 이름으로 다시 검색하세요.',
  rate_limited: '검색이 잠시 많았습니다. 1분 뒤 다시 시도하세요.',
  failed: '주소를 검색하지 못했습니다. 잠시 뒤 다시 시도하세요.',
};

let lastResults: SearchItem[] = [];
// Paging: the word searched (after any retry), the next page, and whether more exist.
const pager = el<HTMLElement>('region-pager');
let searchWord = '';
let pages = 1;

function renderPager(current: number): void {
  pager.replaceChildren();
  pager.hidden = pages <= 1;
  if (pages <= 1) return;
  const add = (label: string, page: number, disabled: boolean, on = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.disabled = disabled;
    if (on) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => void showPage(page));
    pager.append(b);
  };
  add('이전', current - 1, current <= 1);
  for (const n of pageNumbers(current, pages)) add(String(n), n, false, n === current);
  add('다음', current + 1, current >= pages);
}

async function showPage(page: number): Promise<void> {
  searchError.hidden = true;
  try {
    const found = await searchAddresses(config.apiUrl, searchWord, (url) => fetch(url), page);
    pages = pageCount(found.total);
    renderResults(found.items);
    renderPager(page);
  } catch (err) {
    showSearchError(SEARCH_MESSAGES[err instanceof SearchError ? err.refusal : 'failed']);
  }
}

function renderResults(items: SearchItem[]): void {
  lastResults = items;
  searchResults.replaceChildren();
  const options = placeOptions(items, depth);
  if (options.length === 0) {
    const li = document.createElement('li');
    li.textContent = items.length === 0 ? '검색 결과가 없습니다.' : `이 검색 결과에는 ${DEPTH_LABELS[depth]} 단위로 고를 곳이 없습니다.`;
    searchResults.append(li);
    return;
  }
  for (const option of options) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = option.label;
    li.append(text);
    let select: HTMLSelectElement | undefined;
    if (depth === 'building') {
      select = document.createElement('select');
      for (const b of option.buildings) {
        const o = document.createElement('option');
        o.value = b;
        o.textContent = b;
        select.append(o);
      }
      li.append(select);
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = '추가';
    add.addEventListener('click', () => addPlace(select === undefined ? option.region : { ...option.region, building: select.value }));
    li.append(add);
    searchResults.append(li);
  }
}

async function runSearch(): Promise<void> {
  searchError.hidden = true;
  const q = searchInput.value.trim();
  if (q.length < 2) return showSearchError('두 글자 이상 입력하세요.');
  pager.hidden = true;
  const search = (word: string) => searchAddresses(config.apiUrl, word, (url) => fetch(url), 1);
  try {
    let found;
    searchWord = q;
    try {
      found = await search(q);
    } catch (err) {
      // The search will not look up a si/gun/gu name alone; its office ("성남시청")
      // always lies inside it, so at that depth the office finds the area.
      if (depth === 'sigungu' && err instanceof SearchError && err.refusal === 'too_broad' && /[시군구]$/.test(q)) {
        searchWord = `${q}청`;
        found = await search(searchWord);
      } else throw err;
    }
    pages = pageCount(found.total);
    renderResults(found.items);
    renderPager(1);
  } catch (err) {
    showSearchError(SEARCH_MESSAGES[err instanceof SearchError ? err.refusal : 'failed']);
  }
}
el('region-search-go').addEventListener('click', () => void runSearch());
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void runSearch();
  }
});
renderPicked();

function showFields(): void {
  const spec = lookupChoice(selected);
  for (const field of ['birthRange', 'regions'] as const) {
    el(`field-${field}`).hidden = !spec.fields.includes(field);
  }
}
choices.addEventListener('change', (e) => {
  const target = e.target as HTMLInputElement;
  if (target.name === 'circuit') {
    lookupChoice(target.value);
    selected = target.value as CircuitId;
    showFields();
  }
});
showFields();

function formValues() {
  const get = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value;
  const optional = (name: string) => {
    const v = get(name).trim();
    return v.length === 0 ? undefined : v;
  };
  const range: BirthRange = selected === 'mdl_kr_age' ? birthRange() : {};
  return { scope: get('scope'), birthFrom: range.birthFrom, birthTo: range.birthTo, regions: selected === 'mdl_kr_region' ? [...picked] : undefined };
}

function showFormError(message: string): void {
  formError.textContent = message;
  formError.hidden = false;
}

let stopWatching: (() => void) | undefined;

/** Shows the answer at once, then each verification as it settles; only the latest answer draws. */
const verifier = createVerifier(verifyEnvironment, { verifyAnswer, verifyOffChain }, (s, v) => {
  result.replaceChildren(renderResult(document, s, v));
  result.hidden = false;
});
let busy = false;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  formError.hidden = true;

  let inputs: Record<string, unknown>;
  try {
    inputs = buildInputs(selected, formValues());
  } catch (err) {
    showFormError(describeError(err));
    return;
  }

  busy = true;
  submit.disabled = true;
  submit.textContent = '요청 만드는 중…';
  try {
    const circuitId = selected;
    const created = await relay.createRequest(circuitId, inputs, DAPP_NAME);
    await QRCode.toCanvas(qr, created.deepLink, { width: 220, margin: 1, errorCorrectionLevel: 'L' });
    openApp.href = created.deepLink;
    requestIdText.textContent = created.requestId;
    verifier.cancel();
    result.hidden = true;
    result.replaceChildren();
    statusLine.textContent = statusText({ requestId: created.requestId, status: 'pending' });
    form.hidden = true;
    panel.hidden = false;
    stopWatching = relay.watch(
      created.requestId,
      (s) => {
        statusLine.textContent = statusText(s);
        if (s.status !== 'pending' && s.status !== 'generating') verifier.show(circuitId, inputs, s);
      },
      (err) => {
        statusLine.textContent = `상태를 확인하지 못했습니다: ${err.message}`;
      },
    );
  } catch (err) {
    showFormError(describeError(err));
  } finally {
    busy = false;
    submit.disabled = false;
    submit.textContent = '증명 요청 만들기';
  }
});

el<HTMLButtonElement>('reset').addEventListener('click', () => {
  stopWatching?.();
  stopWatching = undefined;
  verifier.cancel();
  panel.hidden = true;
  form.hidden = false;
});
