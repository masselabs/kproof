import {isIdentityReturn, MAX_PAGE_MESSAGE, navigationDecision, parseIntentUrl, parsePageMessage} from '../identityPage';

describe('navigations inside the verification page', () => {
  test.each(['https://stg-api.koreanproof.com/identity/v1/page/x', 'https://bank.example/auth', 'http://localhost:4100/x', 'about:blank', 'about:srcdoc'])('%s loads in the WebView', (url) => {
    expect(navigationDecision(url)).toEqual({kind: 'load'});
  });

  // eslint-disable-next-line no-script-url -- refusing script URLs is what is tested
  test.each(['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'blob:https://x/1', 'file:///etc/passwd', 'content://x', 'vbscript:x'])('%s is never opened', (url) => {
    expect(navigationDecision(url).kind).toBe('ignore');
  });

  test.each(['kproof://identity', 'KPROOF://identity?x=1', 'kproof://proof-request?data=x'])('this app\'s own link %s is not followed (the app is already in front)', (url) => {
    expect(navigationDecision(url).kind).toBe('ignore');
  });

  test.each(['', 'not a url', '//x', '%_\\'])('"%s" is not a URL and is ignored', (url) => {
    expect(navigationDecision(url).kind).toBe('ignore');
  });

  test('an app link opens outside, unchanged', () => {
    const url = 'bankapp://auth?token=abc&back=kproof%3A%2F%2Fidentity';
    expect(navigationDecision(url)).toEqual({kind: 'external', url, storePackage: null});
  });

  test('an Android intent link becomes its app link, with the store as fallback', () => {
    expect(navigationDecision('intent://auth?t=1#Intent;scheme=bankapp;package=com.bank.app;end')).toEqual({kind: 'external', url: 'bankapp://auth?t=1', storePackage: 'com.bank.app'});
    expect(parseIntentUrl('intent:#Intent;scheme=certapp;end')).toEqual({url: 'certapp://', storePackage: null});
    expect(parseIntentUrl('intent://x#Intent;package=com.bank.app;end')).toEqual({url: 'market://details?id=com.bank.app', storePackage: null});
    expect(parseIntentUrl('intent://x#Intent;S.browser_fallback_url=https%3A%2F%2Fx;scheme=b;package=a.b;end')).toEqual({url: 'b://x', storePackage: 'a.b'});
  });

  test.each([
    ['no #Intent', 'intent://x'],
    ['no ;end', 'intent://x#Intent;scheme=b'],
    ['neither scheme nor package', 'intent://x#Intent;end'],
    ['scheme javascript', 'intent://x#Intent;scheme=javascript;end'],
    ['scheme https', 'intent://x#Intent;scheme=https;end'],
    ['scheme intent', 'intent://x#Intent;scheme=intent;end'],
    ['malformed scheme', 'intent://x#Intent;scheme=a b;end'],
    ['malformed package', 'intent://x#Intent;scheme=b;package=../x;end'],
  ])('a malformed intent link (%s) is not opened', (_label, url) => {
    expect(navigationDecision(url).kind).toBe('ignore');
  });
});

describe('messages from the page', () => {
  test('done, closed, error with its code', () => {
    expect(parsePageMessage('{"type":"identity:done"}')).toEqual({kind: 'done'});
    expect(parsePageMessage('{"type":"identity:closed"}')).toEqual({kind: 'closed'});
    expect(parsePageMessage('{"type":"identity:error","code":"relay_failed"}')).toEqual({kind: 'error', code: 'E7004', pageCode: 'relay_failed'});
    expect(parsePageMessage('{"type":"identity:error","code":"identity_mismatch"}')).toEqual({kind: 'error', code: 'E7005', pageCode: 'identity_mismatch'});
  });

  test('an error with no code, a malformed code, or a code that is a prototype name: E7004 "unknown" or as written', () => {
    expect(parsePageMessage('{"type":"identity:error"}')).toEqual({kind: 'error', code: 'E7004', pageCode: 'unknown'});
    expect(parsePageMessage('{"type":"identity:error","code":"<b>"}')).toEqual({kind: 'error', code: 'E7004', pageCode: 'unknown'});
    expect(parsePageMessage(`{"type":"identity:error","code":"${'x'.repeat(65)}"}`)).toEqual({kind: 'error', code: 'E7004', pageCode: 'unknown'});
    for (const code of ['__proto__', 'constructor', 'tostring']) {
      expect(parsePageMessage(`{"type":"identity:error","code":"${code}"}`)).toEqual({kind: 'error', code: 'E7004', pageCode: code});
    }
  });

  test.each([
    ['not JSON', 'identity:done'],
    ['an array', '["identity:done"]'],
    ['null', 'null'],
    ['another type', '{"type":"identity:other"}'],
    ['a type that is a prototype name', '{"type":"__proto__"}'],
    ['toString', '{"type":"toString"}'],
    ['type inherited, not own', '{"__proto__":{"type":"identity:done"}}'],
    ['a non-string type', '{"type":1}'],
    ['empty', ''],
    ['oversized', `{"type":"identity:done","pad":"${'x'.repeat(MAX_PAGE_MESSAGE)}"}`],
  ])('%s is somebody else\'s message and ignored', (_label, data) => {
    expect(parsePageMessage(data)).toEqual({kind: 'other'});
  });

  test('a non-string message is ignored', () => {
    expect(parsePageMessage(undefined)).toEqual({kind: 'other'});
    expect(parsePageMessage({type: 'identity:done'})).toEqual({kind: 'other'});
  });
});

describe('the return link', () => {
  test.each(['kproof://identity', 'kproof://identity?code=x', 'kproof://identity/', 'KPROOF://IDENTITY', 'kproof://identity#x'])('%s is the identity return', (url) => {
    expect(isIdentityReturn(url)).toBe(true);
  });
  test.each(['kproof://identityx', 'kproof://verify', 'kproof://proof-request?data=x', 'https://kproof/identity', ''])('%s is not', (url) => {
    expect(isIdentityReturn(url)).toBe(false);
  });
});
