import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkReturnScheme, detectReturnScheme } from '../returnScheme';
import { RelayClient } from '../relay';

const UA = {
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  firefoxIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
  chromeIpad: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
  safariIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  kakaoIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.9.0',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; SM-A235N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  desktopChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  spoofedDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CriOS/131.0',
};

describe('detectReturnScheme', () => {
  it.each([
    ['Chrome on iPhone', UA.chromeIos, 'googlechrome://'],
    ['Chrome on iPad', UA.chromeIpad, 'googlechrome://'],
    ['Firefox on iPhone', UA.firefoxIos, 'firefox://'],
    ['Safari on iPhone', UA.safariIos, undefined],
    ['a messenger web view on iPhone', UA.kakaoIos, undefined],
    ['Chrome on Android', UA.chromeAndroid, undefined],
    ['Chrome on a desktop', UA.desktopChrome, undefined],
    ['a desktop agent carrying CriOS', UA.spoofedDesktop, undefined],
    ['an empty agent', '', undefined],
  ])('%s -> %s', (_name, ua, expected) => {
    expect(detectReturnScheme(ua)).toBe(expected);
  });

  it('sends nothing where the agent is not a browser (Node)', () => {
    expect(detectReturnScheme()).toBeUndefined();
  });
});

describe('checkReturnScheme', () => {
  it.each(['mydapp://', 'googlechrome://', 'firefox://', 'my.app-2+x://'])('accepts %s', (s) => {
    expect(checkReturnScheme(s)).toEqual({ ok: true, normalized: s });
  });

  it('lowercases', () => {
    expect(checkReturnScheme('MyDapp://')).toEqual({ ok: true, normalized: 'mydapp://' });
  });

  it.each([
    'https://', 'http://', 'javascript://', 'tel://', 'intent://',
    'https://evil.example', 'mydapp://pay?to=x', 'mydapp:', 'mydapp', '1app://', 'my app://', '앱://', '',
    `a${'b'.repeat(130)}://`,
  ])('refuses %j', (s) => {
    expect(checkReturnScheme(s).ok).toBe(false);
  });

  it.each([undefined, null, 1, {}])('refuses a non-string %j', (s) => {
    expect(checkReturnScheme(s).ok).toBe(false);
  });
});

describe('createRequest and returnScheme', () => {
  const API = 'https://stg-api.koreanproof.com';
  const RID = '30924642-c99c-4349-b0bb-09e5641fe281';
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const relay = () => vi.fn()
    .mockResolvedValueOnce(json(200, { requestId: RID, challenge: '0xabc' }))
    .mockResolvedValueOnce(json(201, { requestId: RID, deepLink: 'kproof://proof-request?data=x' }));
  const sentBody = (f: ReturnType<typeof relay>) => JSON.parse(f.mock.calls[1]![1].body);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the browser scheme for a page in Chrome on iPhone', async () => {
    vi.stubGlobal('navigator', { userAgent: UA.chromeIos });
    const f = relay();
    await new RelayClient({ apiUrl: API, fetchImpl: f }).createRequest('mdl_kr_age', { scope: 's' }, 'd');
    expect(sentBody(f).returnScheme).toBe('googlechrome://');
  });

  it('sends nothing for a page in Safari', async () => {
    vi.stubGlobal('navigator', { userAgent: UA.safariIos });
    const f = relay();
    await new RelayClient({ apiUrl: API, fetchImpl: f }).createRequest('mdl_kr_age', { scope: 's' }, 'd');
    expect('returnScheme' in sentBody(f)).toBe(false);
  });

  it('a scheme the caller names wins over the browser one, lowercased', async () => {
    vi.stubGlobal('navigator', { userAgent: UA.chromeIos });
    const f = relay();
    await new RelayClient({ apiUrl: API, fetchImpl: f }).createRequest('mdl_kr_age', { scope: 's' }, 'd', { returnScheme: 'MyDapp://' });
    expect(sentBody(f).returnScheme).toBe('mydapp://');
  });

  it('a bad scheme fails before anything is sent', async () => {
    const f = relay();
    await expect(new RelayClient({ apiUrl: API, fetchImpl: f }).createRequest('mdl_kr_age', {}, 'd', { returnScheme: 'https://evil.example' }))
      .rejects.toMatchObject({ kind: 'bad_request' });
    expect(f).not.toHaveBeenCalled();
  });
});
