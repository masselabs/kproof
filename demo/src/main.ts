import QRCode from 'qrcode';
import './tokens.css';
import './style.css';
import { RelayClient, SI_DO, regionLabel, type RegionArea, buildInputs, verifyAnswer, describeConditions, checkConditions, type BirthCondition, type CircuitId } from '@kproof/sdk';
import { DEPTH_LABELS } from './addressSearch';
import { DEPTHS, PLACES_PER_VIEW, SearchError, complexesWithoutBuildings, roadSearches, lookupDepth, pageCount, placeOptions, readPlacesUntil, searchAddresses, type Depth, type SearchItem, type SearchRefusal } from '@kproof/sdk';
import { verifyOffChain } from '@kproof/sdk/offchain';
import { CHOICES, lookupChoice } from './choices';
import { FormError, PRESETS, fromConditions, toConditions, type Blocks } from './conditionForm';
import { mountConditionEditor } from './conditionEditor';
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
// The scope names the environment, so a nullifier made against one server is
// never compared with one made against another.
el<HTMLInputElement>('scope-input').value = `kproof-demo:${config.env}`;

startShell(document, window, {
  cuEnv: { apiUrl: config.apiUrl, environment: verifyEnvironment },
  loadCu: () => import('./cu/mount').then((m) => m.mountCu),
  onCuError: (err) => {
    el('panel-cu').textContent = `CU 데모를 불러오지 못했습니다: ${err instanceof Error ? err.message : String(err)}`;
  },
});

// The age question: birth-date conditions in blocks (AND inside, OR across),
// a label the service writes, and the conditions in plain words as the app
// will show them. The buttons fill all three from today's date in Korea;
// changing a condition by hand clears the button, never the label.
const presetBox = el<HTMLDivElement>('birth-presets');
const labelInput = el<HTMLInputElement>('cond-label');
const preview = el<HTMLDivElement>('cond-preview-body');

/** The conditions as lines, groups split by 또는; the error in place of them when the rows cannot be read. */
function renderConditions(target: HTMLElement, conditions: readonly BirthCondition[]): void {
  target.replaceChildren();
  describeConditions(conditions, 'ko').forEach((lines, gi) => {
    if (gi > 0) {
      const or = document.createElement('p');
      or.className = 'cond-or';
      or.textContent = '또는';
      target.append(or);
    }
    const ul = document.createElement('ul');
    ul.className = 'cond-lines';
    for (const line of lines) {
      const li = document.createElement('li');
      li.textContent = line;
      ul.append(li);
    }
    target.append(ul);
  });
}

function showPreview(blocks: Blocks): void {
  try {
    renderConditions(preview, checkConditions(toConditions(blocks)));
    preview.classList.remove('invalid');
  } catch (err) {
    preview.textContent = err instanceof FormError ? err.message : describeError(err);
    preview.classList.add('invalid');
  }
}

const editor = mountConditionEditor(el('cond-editor'), (blocks) => {
  for (const b of Array.from(presetBox.querySelectorAll('button'))) b.classList.remove('on');
  showPreview(blocks);
});

function applyPreset(label: string, make: () => BirthCondition[], button: HTMLButtonElement): void {
  editor.set(fromConditions(make()));
  labelInput.value = label;
  for (const b of Array.from(presetBox.querySelectorAll('button'))) b.classList.toggle('on', b === button);
  showPreview(editor.get());
}
for (const [label, make] of PRESETS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'preset';
  b.textContent = label;
  b.addEventListener('click', () => applyPreset(label, make, b));
  presetBox.append(b);
}
applyPreset(PRESETS[0]![0], PRESETS[0]![1], presetBox.querySelector('button')!);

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
  view = 0;
  if (lastResults.length > 0) renderResults(lastResults);
  renderHead();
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
// Results are shown as places, ten at a time, with arrows beside the count.
// The search answers addresses ten at a time and many addresses fold into one
// place at the chosen depth (every address in a city is that city), so the
// next arrow reads further addresses only when the places already found run
// out; going back shows places already found, without searching again.
const resultsHead = el<HTMLDivElement>('region-results-head');
const resultsCount = el<HTMLSpanElement>('region-results-count');
const prevButton = el<HTMLButtonElement>('region-prev');
const nextButton = el<HTMLButtonElement>('region-next');
const resultsNote = el<HTMLParagraphElement>('region-results-note');
const roadHints = el<HTMLDivElement>('region-road-hints');
let searchWord = '';
let total = 0;
let loaded = 0;
let view = 0;

const moreAddresses = () => loaded < pageCount(total);

function renderHead(note?: string): void {
  resultsHead.hidden = total === 0 || depth === 'sido';
  const places = placeOptions(lastResults, depth).length;
  const from = view * PLACES_PER_VIEW + 1;
  const to = Math.min(places, (view + 1) * PLACES_PER_VIEW);
  const range = places > PLACES_PER_VIEW || moreAddresses() ? ` · ${from}–${to}번째` : '';
  resultsCount.textContent = `주소 ${total.toLocaleString('ko-KR')}건에서 고를 곳 ${places}곳${places === 0 ? '' : range}${note === undefined ? '' : ` · ${note}`}`;
  const paging = places > PLACES_PER_VIEW || moreAddresses();
  prevButton.hidden = !paging;
  nextButton.hidden = !paging;
  prevButton.disabled = view === 0;
  nextButton.disabled = to >= places && !moreAddresses();
}

async function next(): Promise<void> {
  searchError.hidden = true;
  const shownUpTo = (view + 1) * PLACES_PER_VIEW;
  nextButton.disabled = true;
  try {
    // Enough for a full next page, and one more to know whether another follows.
    const read = await readPlacesUntil({ items: lastResults, total, loaded }, depth, shownUpTo + PLACES_PER_VIEW, (page) =>
      searchAddresses(config.apiUrl, searchWord, (url) => fetch(url), page),
    );
    total = read.total;
    loaded = read.loaded;
    const moved = placeOptions(read.items, depth).length > shownUpTo;
    if (moved) view += 1;
    renderResults(read.items);
    slideIn(moved ? 1 : 0);
    renderHead(moved ? undefined : moreAddresses() ? '다음 주소에서 새로 나온 곳이 없습니다' : '더 나올 곳이 없습니다');
  } catch (err) {
    showSearchError(SEARCH_MESSAGES[err instanceof SearchError ? err.refusal : 'failed']);
    renderHead();
  }
}
function prev(): void {
  if (view === 0) return;
  view -= 1;
  renderResults(lastResults);
  slideIn(-1);
  renderHead();
}
/** The list slides in from the side it was turned toward. */
function slideIn(from: number): void {
  if (from === 0) return;
  searchResults.classList.remove('slide-next', 'slide-prev');
  void searchResults.offsetWidth;
  searchResults.classList.add(from > 0 ? 'slide-next' : 'slide-prev');
}
// A sideways swipe on the list turns it on a phone; the arrows do it with a click.
let touchStart: { x: number; y: number } | null = null;
searchResults.addEventListener('touchstart', (e) => {
  const touch = e.touches[0];
  touchStart = touch === undefined ? null : { x: touch.clientX, y: touch.clientY };
}, { passive: true });
searchResults.addEventListener('touchend', (e) => {
  const touch = e.changedTouches[0];
  if (touchStart === null || touch === undefined) return;
  const dx = touch.clientX - touchStart.x;
  const dy = touch.clientY - touchStart.y;
  touchStart = null;
  if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  if (dx < 0 && !nextButton.disabled && !nextButton.hidden) void next();
  if (dx > 0 && !prevButton.disabled && !prevButton.hidden) prev();
});
/** How far a sideways swipe must travel to turn the list. */
const SWIPE_DISTANCE = 50;
prevButton.addEventListener('click', prev);
nextButton.addEventListener('click', () => void next());

function renderResults(items: SearchItem[]): void {
  lastResults = items;
  searchResults.replaceChildren();
  const all = placeOptions(items, depth);
  view = Math.min(view, Math.max(0, Math.ceil(all.length / PLACES_PER_VIEW) - 1));
  // At the building depth, a complex the search names no building for is left
  // out; the person is told which, and that the complex depth checks it.
  const lacking = depth === 'building' ? complexesWithoutBuildings(items) : [];
  resultsNote.hidden = lacking.length === 0;
  resultsNote.textContent =
    lacking.length === 0
      ? ''
      : `동 목록이 없는 단지 ${lacking.length}곳은 뺐습니다(${lacking.slice(0, 3).join(', ')}${lacking.length > 3 ? ` 외 ${lacking.length - 3}곳` : ''}). 이런 단지는 '아파트 단지' 범위로 고르세요.`;
  // One complex can be registered under two spellings at two entrances; the
  // search finds only the words typed, so its road is offered to search again.
  const roads = depth === 'complex' || depth === 'building' ? roadSearches(items) : [];
  roadHints.hidden = roads.length === 0;
  roadHints.replaceChildren();
  if (roads.length > 0) {
    const text = document.createElement('span');
    text.textContent = '다른 동이 안 보이면 같은 도로로 찾아보세요:';
    roadHints.append(text);
    for (const r of roads) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.query;
      b.addEventListener('click', () => {
        searchInput.value = r.query;
        void runSearch();
      });
      roadHints.append(b);
    }
  }
  if (all.length === 0) {
    const li = document.createElement('li');
    li.textContent = items.length === 0 ? '검색 결과가 없습니다.' : `이 검색 결과에는 ${DEPTH_LABELS[depth]} 단위로 고를 곳이 없습니다.`;
    searchResults.append(li);
    return;
  }
  for (const option of all.slice(view * PLACES_PER_VIEW, (view + 1) * PLACES_PER_VIEW)) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = option.label;
    li.append(text);
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = '추가';
    let select: HTMLSelectElement | undefined;
    if (depth === 'building') {
      select = document.createElement('select');
      select.setAttribute('aria-label', `${option.label}의 동`);
      const none = document.createElement('option');
      none.value = '';
      none.textContent = '동 선택';
      select.append(none);
      for (const b of option.buildings) {
        const o = document.createElement('option');
        o.value = b;
        o.textContent = b;
        select.append(o);
      }
      // Nothing is picked for the person: add waits for a building.
      add.disabled = true;
      const picker = select;
      picker.addEventListener('change', () => {
        add.disabled = picker.value === '';
      });
      li.append(select);
    }
    add.addEventListener('click', () => {
      if (select !== undefined && !option.buildings.includes(select.value)) return showSearchError('동을 고르세요.');
      addPlace(select === undefined ? option.region : { ...option.region, building: select.value });
    });
    li.append(add);
    searchResults.append(li);
  }
}

async function runSearch(): Promise<void> {
  searchError.hidden = true;
  const q = searchInput.value.trim();
  if (q.length < 2) return showSearchError('두 글자 이상 입력하세요.');
  resultsHead.hidden = true;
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
    // A full first page of places: read on until there are more than ten (or no more addresses).
    const read = await readPlacesUntil({ items: found.items, total: found.total, loaded: 1 }, depth, PLACES_PER_VIEW, (page) =>
      searchAddresses(config.apiUrl, searchWord, (url) => fetch(url), page),
    );
    total = read.total;
    loaded = read.loaded;
    view = 0;
    renderResults(read.items);
    renderHead();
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
  for (const field of ['conditions', 'regions'] as const) {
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
  const age = selected === 'mdl_kr_age';
  return {
    scope: get('scope'),
    label: age ? labelInput.value : undefined,
    conditions: age ? toConditions(editor.get()) : undefined,
    regions: selected === 'mdl_kr_region' ? [...picked] : undefined,
  };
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
    showFormError(err instanceof FormError ? err.message : describeError(err));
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
    showRequestWhat(circuitId, inputs);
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

/** What the request asks, as the app shows it: the label, then every condition. */
function showRequestWhat(circuitId: CircuitId, inputs: Record<string, unknown>): void {
  const box = el<HTMLDivElement>('request-what');
  box.replaceChildren();
  box.hidden = circuitId !== 'mdl_kr_age';
  if (box.hidden) return;
  const label = document.createElement('p');
  label.className = 'request-label';
  label.textContent = String(inputs.label);
  const body = document.createElement('div');
  renderConditions(body, checkConditions(inputs.conditions));
  box.append(label, body);
}

el<HTMLButtonElement>('reset').addEventListener('click', () => {
  stopWatching?.();
  stopWatching = undefined;
  verifier.cancel();
  panel.hidden = true;
  form.hidden = false;
});
