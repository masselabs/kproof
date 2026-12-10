/**
 * The demo against REAL services, over HTTP and Socket.IO. No mocks.
 *
 *   KPROOF_E2E_API_URL   kproof-server the page was built for
 *                        (https://stg-api.koreanproof.com, or a local stack)
 *   KPROOF_E2E_DEMO_URL  the served demo page (the container from this
 *                        directory's Dockerfile, or the deployed staging page)
 *
 * The app's part is played by POSTing to the relay's callback, exactly as the
 * app does, so the loop request -> deep link -> app answer -> page update runs
 * end to end on the real relay.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { RelayClient, ageAtLeast, buildInputs, checkAnswer, verifyAnswer, type CircuitId, type RequestStatus } from '@kproof/sdk';
import { CU_SCOPE_PREFIX } from '../src/cu/useCuProof';
import { translateCu } from '../src/cu/i18n';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the E2E run`);
  return value.replace(/\/$/, '');
}

const API = required('KPROOF_E2E_API_URL');
const DEMO = required('KPROOF_E2E_DEMO_URL');
const client = new RelayClient({ apiUrl: API, pollIntervalMs: 1000 });
const values = { scope: `kproof-demo-e2e:${Date.now()}`, label: '만 19세 이상', conditions: [{ kind: 'range', digits: 'YYYYMMDD', from: '00000000', to: '20071208', group: 0 }], regions: [{ area: '전북특별자치도' }] };
const CIRCUIT_IDS: CircuitId[] = ['mdl_kr_ownership', 'mdl_kr_age', 'mdl_kr_region'];

function decodeDeepLink(deepLink: string): Record<string, unknown> {
  const url = new URL(deepLink);
  expect(url.protocol).toBe('kproof:');
  expect(url.host).toBe('proof-request');
  const data = url.searchParams.get('data');
  if (!data) throw new Error(`deep link has no data: ${deepLink}`);
  return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
}

async function appAnswers(requestId: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${API}/api/v1/proof/callback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId, ...body }),
  });
}

describe('served page', () => {
  let html = '';
  let headers: Headers;
  beforeAll(async () => {
    const res = await fetch(`${DEMO}/`);
    expect(res.status).toBe(200);
    headers = res.headers;
    html = await res.text();
  });

  it('is the KProof demo', () => {
    expect(html).toContain('<title>KProof 데모</title>');
    expect(html).toContain('/brand/wordmark-color.svg');
  });

  it('was built for this relay, and only this relay', async () => {
    const script = html.match(/<script type="module"[^>]*src="([^"]+)"/)?.[1];
    if (!script) throw new Error('no module script in the page');
    const bundle = await (await fetch(new URL(script, `${DEMO}/`))).text();
    // The relay the page talks to is the build-time VITE_KPROOF_API_URL. Other
    // relays' addresses do appear in the bundle, inside the SDK's network table
    // (one row per environment); the page never connects to them, and the CSP
    // test below keeps the browser from doing so.
    expect(bundle).toContain(`VITE_KPROOF_API_URL:"${API}"`);
    for (const other of ['https://stg-api.koreanproof.com', 'https://api.koreanproof.com'].filter((u) => u !== API)) {
      expect(bundle).not.toContain(`VITE_KPROOF_API_URL:"${other}"`);
    }
  });

  it('sends a content security policy that only lets the page talk to its relay', () => {
    const csp = headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain(`connect-src 'self' ${API} ${API.replace(/^http/, 'ws')} https://sepolia-rpc.giwa.io data:;`);
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each(['/brand/favicon.svg', '/fonts/PretendardVariable.woff2'])('serves %s', async (path) => {
    expect((await fetch(`${DEMO}${path}`)).status).toBe(200);
  });

  it('hides the form fields the chosen question does not use', async () => {
    const sheet = html.match(/<link rel="stylesheet"[^>]*href="([^"]+)"/)?.[1];
    if (!sheet) throw new Error('no stylesheet in the page');
    const css = await (await fetch(new URL(sheet, `${DEMO}/`))).text();
    expect(css).toMatch(/\.field\[hidden\]\{display:none\}/);
  });

  it.each(['/cu/cu-symbol.svg', '/cu/budweiser.png'])('serves the CU tab asset %s', async (path) => {
    expect((await fetch(`${DEMO}${path}`)).status).toBe(200);
  });

  it('?tab=cu is the same page; the CU tab is a separate chunk with no relay of its own', async () => {
    const res = await fetch(`${DEMO}/?tab=cu`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(html);
    const script = html.match(/<script type="module"[^>]*src="([^"]+)"/)?.[1];
    if (!script) throw new Error('no module script in the page');
    const bundle = await (await fetch(new URL(script, `${DEMO}/`))).text();
    const chunk = bundle.match(/assets\/mount-[\w-]+\.js/)?.[0];
    if (!chunk) throw new Error('the page bundle does not load the CU chunk');
    const cu = await fetch(`${DEMO}/${chunk}`);
    expect(cu.status).toBe(200);
    const code = await cu.text();
    expect(code).toContain(CU_SCOPE_PREFIX);
    for (const relay of [API, 'https://stg-api.koreanproof.com', 'https://api.koreanproof.com']) expect(code).not.toContain(relay);
  });

  it('answers an unknown path with the page, not a server error', async () => {
    expect((await fetch(`${DEMO}/no/such/page`)).status).toBeLessThan(500);
  });
});

describe('request -> app answer -> page update, on the real relay', () => {
  const stops: Array<() => void> = [];
  afterAll(() => stops.forEach((stop) => stop()));

  it.each(CIRCUIT_IDS)('%s: the deep link carries exactly the request the page built', async (id) => {
    const inputs = buildInputs(id, values);
    const created = await client.createRequest(id, inputs, 'KProof 데모');
    const request = decodeDeepLink(created.deepLink);
    expect(request).toMatchObject({ requestId: created.requestId, circuitId: id, inputs, scope: values.scope, dappName: 'KProof 데모' });
    expect(request.callbackUrl).toBe(`${API}/api/v1/proof/callback`);
    expect((await client.getStatus(created.requestId)).status).toBe('pending');
  });

  it('the page sees generating, then the app\'s terminal answer, over the socket or the poll', async () => {
    const created = await client.createRequest('mdl_kr_age', buildInputs('mdl_kr_age', values), 'KProof 데모');
    const seen: RequestStatus[] = [];
    const done = new Promise<RequestStatus>((resolve, reject) => {
      stops.push(client.watch(created.requestId, (s) => {
        seen.push(s);
        if (s.status === 'cancelled') resolve(s);
      }, reject));
    });
    await new Promise((r) => setTimeout(r, 1500));
    expect((await appAnswers(created.requestId, { status: 'generating' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await appAnswers(created.requestId, { status: 'cancelled', circuit: 'mdl_kr_age' })).status).toBe(200);
    const last = await done;
    expect(last.status).toBe('cancelled');
    expect(seen.map((s) => s.status)).toContain('generating');
    // A second answer is refused: the request already ended.
    expect((await appAnswers(created.requestId, { status: 'cancelled' })).status).toBe(409);
  });

  it('a hostile error message from the app reaches the page as plain data', async () => {
    const created = await client.createRequest('mdl_kr_ownership', buildInputs('mdl_kr_ownership', values), 'KProof 데모');
    const hostile = '<img src=x onerror=alert(1)> 실패 😀';
    expect((await appAnswers(created.requestId, { status: 'error', errorCode: 'E2007', error: hostile })).status).toBe(200);
    const status = await client.getStatus(created.requestId);
    expect(status).toMatchObject({ status: 'error', errorCode: 'E2007', error: hostile });
  });

  it('a completed answer carrying a REAL proof is verified by the SDK on GIWA Sepolia', async () => {
    // The age fixture proof (sdk/fixtures/mdl_age) was made with a scope string
    // we do not have, the circuits' test issuer tree and test status key, for
    // 2026-12-10: so every check passes except those three, with the clock set
    // to that day for the checks only. relay -> page -> SDK -> chain runs end
    // to end on real services.
    const dir = new URL('../../sdk/fixtures/mdl_age/', import.meta.url);
    const proof = '0x' + readFileSync(new URL('proof', dir)).toString('hex');
    const raw = readFileSync(new URL('public_inputs', dir));
    const publicInputs: string[] = [];
    for (let i = 0; i < raw.length; i += 32) publicInputs.push('0x' + raw.subarray(i, i + 32).toString('hex'));

    // The SDK's age fixture proves one condition: born 19850101..19851231.
    const inputs = buildInputs('mdl_kr_age', { scope: values.scope, label: '1985년생', conditions: [{ kind: 'range', digits: 'YYYYMMDD', from: '19850101', to: '19851231', group: 0 }] });
    const created = await client.createRequest('mdl_kr_age', inputs, 'KProof 데모');
    expect((await appAnswers(created.requestId, { status: 'completed', circuit: 'mdl_kr_age', proof, publicInputs })).status).toBe(200);
    const answer = await client.getStatus(created.requestId);
    expect(answer).toMatchObject({ status: 'completed', circuit: 'mdl_kr_age', proof, publicInputs });

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T03:00:00Z'));
    let outcome: Awaited<ReturnType<typeof verifyAnswer>>;
    let refused: ReturnType<typeof checkAnswer>;
    const cu = buildInputs('mdl_kr_age', { scope: `${CU_SCOPE_PREFIX}${crypto.randomUUID()}`, label: '만 19세 조건', conditions: ageAtLeast(19, new Date()) });
    try {
      outcome = await verifyAnswer({ circuitId: 'mdl_kr_age', inputs }, answer, { environment: 'staging' });
      refused = checkAnswer({ circuitId: 'mdl_kr_age', inputs: cu }, answer, { environment: 'staging' });
    } finally {
      vi.useRealTimers();
    }
    expect(outcome.valid).toBe(false);
    expect(outcome.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['scope', 'issuer_root', 'status_key']);
    expect(outcome.checks.find((c) => c.name === 'on_chain')).toMatchObject({ ok: true });
    expect(outcome.nullifier).toMatch(/^0x[0-9a-f]{64}$/);
    expect(outcome.nullifierHolder).toMatch(/^0x[0-9a-f]{64}$/);

    // The CU checkout refuses the same real answer before any verifier runs: it is not for its request.
    expect(refused.valid).toBe(false);
    expect(refused.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['scope', 'birth_conditions', 'issuer_root', 'status_key']);
    expect(refused.checks.some((c) => c.name === 'on_chain')).toBe(false);
  });

  // The relay takes 10 requests a minute from one address; this file makes 9.
  it('CU checkout: the relay takes its request, and the deep link carries it exactly', async () => {
    // English, with '&': Korean names are already covered by the requests above.
    const inputs = buildInputs('mdl_kr_age', { scope: `${CU_SCOPE_PREFIX}${crypto.randomUUID()}`, label: '만 19세 조건', conditions: ageAtLeast(19, new Date()) });
    const dappName = translateCu('en', 'CU 성인인증 및 dKRW 결제');
    expect(dappName).toBe('CU age verification & dKRW payment');
    const created = await client.createRequest('mdl_kr_age', inputs, dappName);
    expect(decodeDeepLink(created.deepLink)).toMatchObject({ requestId: created.requestId, circuitId: 'mdl_kr_age', inputs, dappName });
    expect((await appAnswers(created.requestId, { status: 'cancelled', circuit: 'mdl_kr_age' })).status).toBe(200);
    expect((await client.getStatus(created.requestId)).status).toBe('cancelled');
  });

  it('the relay refuses a circuit the demo does not offer', async () => {
    await expect(client.createRequest('coinbase_attestation', { scope: 's' }, 'KProof 데모')).rejects.toThrow(/HTTP 400.*Unknown circuit 'coinbase_attestation'/);
  });

  it('the relay refuses a completed answer with no proof', async () => {
    const created = await client.createRequest('mdl_kr_region', buildInputs('mdl_kr_region', values), 'KProof 데모');
    const res = await appAnswers(created.requestId, { status: 'completed' });
    expect(res.status).toBe(400);
    expect((await client.getStatus(created.requestId)).status).toBe('pending');
  });
});
