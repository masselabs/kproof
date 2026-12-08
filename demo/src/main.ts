import QRCode from 'qrcode';
import './tokens.css';
import './style.css';
import { RelayClient, birthRangeForAge, birthRangeForYear, buildInputs, verifyAnswer, type BirthRange, type CircuitId } from '@kproof/sdk';
import { parseRegionLines, regionLine } from './regionLines';
import { DEPTHS, DEPTH_LABELS, lookupDepth, regionAtDepth, searchAddresses, searchAvailable, type Depth, type SearchItem } from './addressSearch';
import { verifyOffChain } from '@kproof/sdk/offchain';
import { CHOICES, lookupChoice } from './choices';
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

// Age questions as birth-date ranges, computed here from today's date in Korea.
const birthFrom = form.elements.namedItem('birthFrom') as HTMLInputElement;
const birthTo = form.elements.namedItem('birthTo') as HTMLInputElement;
const PRESETS: ReadonlyArray<[string, () => BirthRange]> = [
  ['만 19세 이상', () => birthRangeForAge({ minAge: 19 }, new Date())],
  ['만 40~49세', () => birthRangeForAge({ minAge: 40, maxAge: 49 }, new Date())],
  ['만 65세 이상', () => birthRangeForAge({ minAge: 65 }, new Date())],
  ['1985년생', () => birthRangeForYear(1985)],
];
function setRange(range: BirthRange): void {
  birthFrom.value = range.birthFrom ?? '';
  birthTo.value = range.birthTo ?? '';
}
const presetBox = el<HTMLDivElement>('birth-presets');
for (const [label, make] of PRESETS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'preset';
  b.textContent = label;
  b.addEventListener('click', () => setRange(make()));
  presetBox.append(b);
}
setRange(birthRangeForAge({ minAge: 19 }, new Date()));
el('birth-range-note').textContent = '만 나이는 오늘 날짜로 계산한 출생일 범위로 요청합니다. 생년월일은 서비스에 가지 않습니다.';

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

// Address search: offered when this page's server has it. A picked result
// becomes a line of the region field at the chosen depth.
let searchEnabled = false;
let depth: Depth = 'complex';
const regionsBox = form.elements.namedItem('regions') as HTMLTextAreaElement;
const searchBox = el<HTMLDivElement>('region-search');
const searchInput = el<HTMLInputElement>('region-q');
const searchError = el<HTMLParagraphElement>('region-search-error');
const searchResults = el<HTMLUListElement>('region-results');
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
depthBox.addEventListener('change', (e) => {
  depth = lookupDepth((e.target as HTMLInputElement).value);
  for (const item of Array.from(searchResults.querySelectorAll<HTMLSelectElement>('select'))) item.hidden = depth !== 'building';
});

function addRegionLine(item: SearchItem, building: string | undefined): void {
  searchError.hidden = true;
  try {
    const line = regionLine(regionAtDepth(item, depth, building));
    const current = regionsBox.value.trim();
    regionsBox.value = current === '' || current === '경기도' ? line : `${regionsBox.value.replace(/\s+$/, '')}\n${line}`;
  } catch (err) {
    searchError.textContent = describeError(err);
    searchError.hidden = false;
  }
}

function renderResults(items: SearchItem[]): void {
  searchResults.replaceChildren();
  if (items.length === 0) {
    const li = document.createElement('li');
    li.textContent = '검색 결과가 없습니다.';
    searchResults.append(li);
    return;
  }
  for (const item of items) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = item.roadAddress;
    const select = document.createElement('select');
    select.hidden = depth !== 'building';
    for (const b of item.buildingList.split(',').map((s) => s.trim()).filter((s) => s.length > 0 && !/[\s(),/]/.test(s))) {
      const option = document.createElement('option');
      option.value = b;
      option.textContent = b;
      select.append(option);
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = '추가';
    add.addEventListener('click', () => addRegionLine(item, select.value || undefined));
    li.append(text, select, add);
    searchResults.append(li);
  }
}

async function runSearch(): Promise<void> {
  searchError.hidden = true;
  const q = searchInput.value.trim();
  if (q.length < 2) {
    searchError.textContent = '두 글자 이상 입력하세요.';
    searchError.hidden = false;
    return;
  }
  try {
    renderResults(await searchAddresses(config.apiUrl, q, (url) => fetch(url)));
  } catch {
    searchError.textContent = '주소를 검색하지 못했습니다. 잠시 뒤 다시 시도하세요.';
    searchError.hidden = false;
  }
}
el('region-search-go').addEventListener('click', () => void runSearch());
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    void runSearch();
  }
});

function showFields(): void {
  const spec = lookupChoice(selected);
  for (const field of ['birthRange', 'regions'] as const) {
    el(`field-${field}`).hidden = !spec.fields.includes(field);
  }
  searchBox.hidden = !spec.fields.includes('regions') || !searchEnabled;
}
void searchAvailable(config.apiUrl, (url) => fetch(url)).then((on) => {
  searchEnabled = on;
  showFields();
});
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
  return { scope: get('scope'), birthFrom: optional('birthFrom'), birthTo: optional('birthTo'), regions: parseRegionLines(get('regions')) };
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
