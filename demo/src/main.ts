import QRCode from 'qrcode';
import './tokens.css';
import './style.css';
import { RelayClient, SI_DO, regionLabel, type RegionArea, buildInputs, verifyAnswer, describeConditions, checkConditions, formRequest, startForm, type CircuitId } from '@kproof/sdk';
import { DEPTHS, MAX_REGIONS, PLACES_PER_VIEW, PLACE_TEXT, SEARCH_REFUSAL_TEXT, SWIPE_DISTANCE, SearchError, complexesWithoutBuildings, roadSearches, lookupDepth, pageCount, placeOptions, readPlacesUntil, searchAddresses, searchAtDepth, type Depth, type SearchItem, type SearchRefusal } from '@kproof/sdk';
import { verifyOffChain } from '@kproof/sdk/offchain';
import { CHOICES, lookupChoice } from './choices';
import { mountAgeForm, renderConditionLines } from './conditionEditor';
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
const stage = el<HTMLDivElement>('stage');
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
// a label that follows the blocks until the person writes their own, and the
// conditions in plain words as the app will show them. The form, its presets
// and its words are the SDK's (conditionForm); this page only draws it.
const ageForm = mountAgeForm(
  {
    presets: el<HTMLDivElement>('birth-presets'),
    presetsHelp: el<HTMLElement>('cond-presets-help'),
    blocks: el<HTMLDivElement>('cond-editor'),
    label: el<HTMLInputElement>('cond-label'),
    labelTitle: el<HTMLElement>('cond-label-title'),
    labelHelp: el<HTMLElement>('cond-label-help'),
    clear: el<HTMLButtonElement>('cond-clear'),
    preview: el<HTMLDivElement>('cond-preview-body'),
  },
  startForm('adult', new Date()),
  () => updateSubmit(),
);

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
// The places to check, each fixed as a request area when added. They all
// have the chosen depth: changing it empties the list.
const picked: RegionArea[] = [];
const searchInput = el<HTMLInputElement>('region-q');
const searchError = el<HTMLParagraphElement>('region-search-error');
const searchResults = el<HTMLUListElement>('region-results');
const pickedList = el<HTMLUListElement>('region-picked');
const depthBox = el<HTMLDivElement>('region-depths');
// Every word of the place picker is the SDK's (PLACE_TEXT), the same the app shows.
const P = PLACE_TEXT.ko;
const regionHelp = el<HTMLParagraphElement>('region-help');
for (const part of P.help) {
  if (part.bold) {
    const b = document.createElement('b');
    b.textContent = part.text;
    regionHelp.append(b);
  } else regionHelp.append(document.createTextNode(part.text));
}
depthBox.setAttribute('aria-label', P.depthsLabel);
el('region-sido-select').setAttribute('aria-label', P.sidoLabel);
el('region-sido-add').textContent = P.add;
searchInput.placeholder = P.searchPlaceholder;
el('region-search-go').textContent = P.search;
el('region-prev').setAttribute('aria-label', P.prevPlaces);
el('region-next').setAttribute('aria-label', P.nextPlaces);
el('region-picked-title').textContent = P.places;
el('region-places-note').textContent = P.placesNote(MAX_REGIONS);
for (const d of DEPTHS) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'depth';
  input.value = d;
  input.checked = d === depth;
  label.append(input, document.createTextNode(` ${P.depths[d]}`));
  depthBox.append(label);
}

function showSearchError(message: string): void {
  searchError.textContent = message;
  searchError.hidden = false;
}

function renderPicked(): void {
  updateTicket();
  pickedList.replaceChildren();
  if (picked.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = P.placesEmpty;
    pickedList.append(li);
    return;
  }
  picked.forEach((p, index) => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = regionLabel(p);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = P.remove;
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
  if (picked.length >= MAX_REGIONS) return showSearchError(P.limit(MAX_REGIONS));
  if (picked.some((p) => regionLabel(p) === regionLabel(region))) return showSearchError(P.alreadyAdded);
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
  if (picked.length >= MAX_REGIONS) return showSearchError(P.limit(MAX_REGIONS));
  const sido = SI_DO.find((s) => s === sidoSelect.value);
  if (sido === undefined) return showSearchError(P.pickSido);
  addPlace({ area: sido });
});
const searchRow = el<HTMLDivElement>('region-search-row');
function showDepthInputs(): void {
  sidoRow.hidden = depth !== 'sido';
  searchRow.hidden = depth === 'sido';
  searchResults.hidden = depth === 'sido';
}
showDepthInputs();

/** A refusal as one sentence: the SDK's words, the same the app shows. */
const searchMessage = (refusal: SearchRefusal) => `${SEARCH_REFUSAL_TEXT.ko[refusal].title}. ${SEARCH_REFUSAL_TEXT.ko[refusal].body}`;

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
  const range = places > PLACES_PER_VIEW || moreAddresses() ? ` · ${P.range(from, to)}` : '';
  resultsCount.textContent = `${P.resultsCount(total, places)}${places === 0 ? '' : range}${note === undefined ? '' : ` · ${note}`}`;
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
    renderHead(moved ? undefined : moreAddresses() ? P.moreNone : P.noMorePlaces);
  } catch (err) {
    showSearchError(searchMessage(err instanceof SearchError ? err.refusal : 'failed'));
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
  resultsNote.textContent = lacking.length === 0 ? '' : P.noBuildings(lacking);
  // One complex can be registered under two spellings at two entrances; the
  // search finds only the words typed, so its road is offered to search again.
  const roads = depth === 'complex' || depth === 'building' ? roadSearches(items) : [];
  roadHints.hidden = roads.length === 0;
  roadHints.replaceChildren();
  if (roads.length > 0) {
    const text = document.createElement('span');
    text.textContent = P.roadHint;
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
    li.textContent = items.length === 0 ? P.searchEmpty : P.searchNone(P.depths[depth]);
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
    add.textContent = P.add;
    let select: HTMLSelectElement | undefined;
    if (depth === 'building') {
      select = document.createElement('select');
      select.setAttribute('aria-label', P.buildingLabel(option.label));
      const none = document.createElement('option');
      none.value = '';
      none.textContent = P.buildingPlaceholder;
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
      if (select !== undefined && !option.buildings.includes(select.value)) return showSearchError(P.pickBuilding);
      addPlace(select === undefined ? option.region : { ...option.region, building: select.value });
    });
    li.append(add);
    searchResults.append(li);
  }
}

async function runSearch(): Promise<void> {
  searchError.hidden = true;
  const q = searchInput.value.trim();
  if (q.length < 2) return showSearchError(P.twoChars);
  resultsHead.hidden = true;
  try {
    // At the si/gun/gu depth the SDK retries a name the search will not take alone as its office.
    const found = await searchAtDepth(config.apiUrl, q, depth, (url) => fetch(url), 1);
    searchWord = found.word;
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
    showSearchError(searchMessage(err instanceof SearchError ? err.refusal : 'failed'));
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
  updateTicket();
}

/** The request as the person will be asked it: title, then the conditions or places, then what the service never gets. */
function updateTicket(): void {
  const spec = lookupChoice(selected);
  const isAge = selected === 'mdl_kr_age';
  const isRegion = selected === 'mdl_kr_region';
  const label = el<HTMLInputElement>('cond-label').value.trim();
  const title = el('ticket-title');
  // The age request's title is exactly what the title field holds; an empty field shows as empty, not as a stand-in.
  title.textContent = isAge ? (label.length > 0 ? label : '요청 제목을 적으세요') : spec.title;
  title.classList.toggle('empty', isAge && label.length === 0);
  const question = el('ticket-question');
  question.textContent = spec.question;
  question.hidden = isAge;
  el('cond-preview').hidden = !isAge;
  const places = el<HTMLUListElement>('ticket-places');
  places.replaceChildren();
  for (const area of isRegion ? picked : []) {
    const li = document.createElement('li');
    li.textContent = regionLabel(area);
    places.append(li);
  }
  places.hidden = places.childElementCount === 0;
  el('ticket-withheld').textContent = spec.withheld;
}
choices.addEventListener('change', (e) => {
  const target = e.target as HTMLInputElement;
  if (target.name === 'circuit') {
    lookupChoice(target.value);
    selected = target.value as CircuitId;
    showFields();
    updateSubmit();
  }
});
showFields();

function formValues() {
  const get = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value;
  const optional = (name: string) => {
    const v = get(name).trim();
    return v.length === 0 ? undefined : v;
  };
  const age = selected === 'mdl_kr_age' ? formRequest(ageForm.get(), 'ko') : null;
  if (age !== null && !age.ok) throw new AgeFormNotReady(age.problems.join(' '));
  return {
    scope: get('scope'),
    label: age?.ok ? age.label : undefined,
    conditions: age?.ok ? age.conditions : undefined,
    regions: selected === 'mdl_kr_region' ? [...picked] : undefined,
  };
}

/** The age form has rows or a label the request cannot carry; the message says which. */
class AgeFormNotReady extends Error {}

/**
 * The request button is off while the age form cannot be asked for, and the
 * reason (how many rows to fix, an empty label) shows above it.
 */
function updateSubmit(): void {
  updateTicket();
  if (busy) return;
  const age = selected === 'mdl_kr_age' ? formRequest(ageForm.get(), 'ko') : null;
  const blocked = age !== null && !age.ok;
  submit.disabled = blocked;
  if (blocked) showFormError(age.problems.join(' '));
  else formError.hidden = true;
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
updateSubmit();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  formError.hidden = true;

  let inputs: Record<string, unknown>;
  try {
    inputs = buildInputs(selected, formValues());
  } catch (err) {
    showFormError(err instanceof AgeFormNotReady ? err.message : describeError(err));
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
    showRequestWhat(circuitId, inputs);
    verifier.cancel();
    result.hidden = true;
    result.replaceChildren();
    statusLine.textContent = statusText({ requestId: created.requestId, status: 'pending' });
    stage.hidden = true;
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
    submit.textContent = '증명 요청 만들기';
    submit.disabled = false;
    updateSubmit();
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
  renderConditionLines(body, describeConditions(checkConditions(inputs.conditions), 'ko'));
  box.append(label, body);
}

el<HTMLButtonElement>('reset').addEventListener('click', () => {
  stopWatching?.();
  stopWatching = undefined;
  verifier.cancel();
  panel.hidden = true;
  stage.hidden = false;
});
