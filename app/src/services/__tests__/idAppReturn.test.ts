/**
 * The iOS return link and the Android activity result, mapped to one outcome.
 */
import {deliverIdAppReturn, isIdAppReturn, parseIdAppReturn, waitForIdAppReturn} from '../idAppReturn';
import {androidOutcome, iosIdAppUrl} from '../idAppLinks';

describe('iOS return link', () => {
  it('recognises kproof://verify only', () => {
    expect(isIdAppReturn('kproof://verify?success=true&data=x')).toBe(true);
    expect(isIdAppReturn('kproof://verify')).toBe(true);
    expect(isIdAppReturn('KPROOF://VERIFY?success=true')).toBe(true);
    for (const u of ['kproof://proof-request?data=x', 'kproof://verifyx', 'https://verify', 'kproof://other/verify', 'evil://verify']) {
      expect(isIdAppReturn(u)).toBe(false);
    }
  });

  it('reads success and data, keeping + and = in base64 and decoding percent-escapes', () => {
    expect(parseIdAppReturn('kproof://verify?success=true&data=ab%2Bc%2F%3D%3D')).toEqual({success: true, data: 'ab+c/=='});
    expect(parseIdAppReturn('kproof://verify?success=true&data=ab+c==')).toEqual({success: true, data: 'ab+c=='});
    expect(parseIdAppReturn('kproof://verify?success=true&data=%7B%22cmd%22%3A%22400%22%7D')).toEqual({success: true, data: '{"cmd":"400"}'});
    expect(parseIdAppReturn('kproof://verify?success=false')).toEqual({success: false, data: null});
    expect(parseIdAppReturn('kproof://verify?result=true&success=true')).toEqual({success: true, data: null});
    expect(parseIdAppReturn('kproof://verify?result=false')).toEqual({success: false, data: null});
    expect(parseIdAppReturn('kproof://verify?success=true&data=')).toEqual({success: true, data: null});
    expect(parseIdAppReturn('kproof://verify?success=true&data=%ED%95%9C')).toEqual({success: true, data: '한'});
  });

  it('refuses a missing or odd success, a repeated name, broken escapes', () => {
    for (const u of ['kproof://verify', 'kproof://verify?success=yes', 'kproof://verify?success=TRUE', 'kproof://verify?success=1',
      'kproof://verify?success=true&success=false', 'kproof://verify?success=true&data=%E0%A4%A', 'kproof://verify?success=true&data=a&data=b']) {
      expect(() => parseIdAppReturn(u)).toThrow();
    }
  });

  it('one waiting import gets the link; nobody waiting is reported; a newer wait replaces an older one', async () => {
    expect(deliverIdAppReturn('kproof://verify?success=true&data=x')).toBe(false);
    const first = waitForIdAppReturn(new AbortController().signal);
    const second = waitForIdAppReturn(new AbortController().signal);
    await expect(first).rejects.toThrow(/superseded/);
    expect(deliverIdAppReturn('kproof://verify?success=true&data=x')).toBe(true);
    await expect(second).resolves.toEqual({success: true, data: 'x'});
    expect(deliverIdAppReturn('kproof://verify?success=true&data=x')).toBe(false);
  });

  it('a malformed link rejects the waiting import instead of resolving it', async () => {
    const w = waitForIdAppReturn(new AbortController().signal);
    expect(deliverIdAppReturn('kproof://verify?success=maybe')).toBe(true);
    await expect(w).rejects.toThrow(/success='maybe'/);
  });

  it('an aborted wait lets go, and an already-aborted signal rejects at once', async () => {
    const c = new AbortController();
    const w = waitForIdAppReturn(c.signal);
    c.abort();
    await expect(w).rejects.toThrow(/aborted/);
    expect(deliverIdAppReturn('kproof://verify?success=true')).toBe(false);
    const done = new AbortController();
    done.abort();
    await expect(waitForIdAppReturn(done.signal)).rejects.toThrow(/aborted/);
  });

  it('the link that opens the app carries the request, indirect mode and our scheme', () => {
    expect(iosIdAppUrl({idAppScheme: 'tMobileID'}, 'eyJh_-b==')).toBe('tMobileID://verify?mode=indirect&data=eyJh_-b%3D%3D&clientScheme=kproof');
  });
});

describe('Android activity result', () => {
  it.each([
    [{resultCode: -1, success: true, data: '{}'}, {kind: 'returned', success: true, data: '{}'}],
    [{resultCode: -1, success: false, data: 'm900'}, {kind: 'returned', success: false, data: 'm900'}],
    [{resultCode: -1, success: null, data: null}, {kind: 'returned', success: false, data: null}],
    [{resultCode: 0, success: null, data: null}, {kind: 'cancelled'}],
    [{resultCode: 404, success: null, data: null}, {kind: 'unavailable', detail: 'no mobile ID app is connected to the wallet app'}],
    [{resultCode: 7, success: true, data: '{}'}, {kind: 'unavailable', detail: 'the mobile ID app answered result code 7'}],
  ])('%j -> %j', (r, outcome) => {
    expect(androidOutcome(r)).toEqual(outcome);
  });
});
