/**
 * Going back to the app that asked, once a request has its answer.
 *
 * EDGE-CASE MATRIX → coverage
 *   contract  → a scheme is opened (no canOpenURL gate); Android backgrounds; iOS shows the notice of the right kind
 *   failure   → openURL rejects → Android back / iOS notice; moveTaskToBack rejects or throws → notice; notice throws → still resolves
 *   origin    → link returns; scan, self and absent origin never return (nothing is opened, moved or shown)
 *   hostile   → a scheme that slipped past the request check (https, a path, a denied name, 200 characters) is never opened
 *   UTF-8     → a scheme with Korean letters is not opened
 *   integrity → returnAfterAnswer never throws, whatever the ports do
 *   N/A empty → an empty scheme cannot reach here (the request check refuses it); covered as "unusable" anyway
 */
import {returnAfterAnswer, returnToRequester, type ReturnDeps, type ReturnNoticeKind} from '../returnToRequester';

function deps(opts: {open?: 'ok' | 'reject'; move?: boolean | 'reject' | 'throw'; noticeThrows?: boolean} = {}) {
  const opened: string[] = [];
  const notices: ReturnNoticeKind[] = [];
  let moves = 0;
  const d: ReturnDeps = {
    openURL: async (url) => {
      opened.push(url);
      if (opts.open === 'reject') throw new Error('no app claims this scheme');
    },
    moveTaskToBack: async () => {
      moves++;
      if (opts.move === 'reject') return Promise.reject(new Error('native failed'));
      if (opts.move === 'throw') throw new Error('native threw');
      return opts.move ?? false;
    },
    showNotice: (kind) => {
      if (opts.noticeThrows) throw new Error('no root');
      notices.push(kind);
    },
    log: () => undefined,
  };
  return {d, opened, notices, moves: () => moves};
}

const LINK = {requestId: 'r', origin: 'link' as const};

describe('returnToRequester', () => {
  it('opens the scheme the request named, and nothing else happens', async () => {
    const x = deps({open: 'ok', move: true});
    await expect(returnToRequester(x.d, 'googlechrome://', 'delivered')).resolves.toBe('switched');
    expect(x.opened).toEqual(['googlechrome://']);
    expect(x.moves()).toBe(0);
    expect(x.notices).toEqual([]);
  });

  it('a scheme no app claims falls through to moving back (Android)', async () => {
    const x = deps({open: 'reject', move: true});
    await expect(returnToRequester(x.d, 'mydapp://', 'delivered')).resolves.toBe('backgrounded');
    expect(x.opened).toEqual(['mydapp://']);
    expect(x.notices).toEqual([]);
  });

  it('a scheme no app claims, where the app cannot move back (iOS), shows the notice', async () => {
    const x = deps({open: 'reject', move: false});
    await expect(returnToRequester(x.d, 'mydapp://', 'delivered')).resolves.toBe('stay');
    expect(x.notices).toEqual(['delivered']);
  });

  it('no scheme on Android moves the app to the back', async () => {
    const x = deps({move: true});
    await expect(returnToRequester(x.d, undefined, 'delivered')).resolves.toBe('backgrounded');
    expect(x.opened).toEqual([]);
  });

  it.each<ReturnNoticeKind>(['delivered', 'declined', 'unmet'])('no scheme on iOS shows the %s notice', async (kind) => {
    const x = deps({move: false});
    await expect(returnToRequester(x.d, undefined, kind)).resolves.toBe('stay');
    expect(x.notices).toEqual([kind]);
  });

  it.each(['reject', 'throw'] as const)('moving back that fails (%s) shows the notice instead', async (move) => {
    const x = deps({move});
    await expect(returnToRequester(x.d, undefined, 'declined')).resolves.toBe('stay');
    expect(x.notices).toEqual(['declined']);
  });

  it('a notice that cannot be shown still resolves', async () => {
    const x = deps({move: false, noticeThrows: true});
    await expect(returnToRequester(x.d, undefined, 'delivered')).resolves.toBe('stay');
  });

  it.each(['https://', 'https://evil.example/', 'mydapp://pay?to=x', 'javascript://', 'tel://', `a${'b'.repeat(200)}://`, '앱://', ''])(
    'never opens %j, and still goes back the platform way',
    async (scheme) => {
      const x = deps({move: false});
      await expect(returnToRequester(x.d, scheme, 'delivered')).resolves.toBe('stay');
      expect(x.opened).toEqual([]);
      expect(x.notices).toEqual(['delivered']);
    },
  );

  it('opens a mixed-case scheme in its lowercased form', async () => {
    const x = deps({open: 'ok'});
    await returnToRequester(x.d, 'MyDapp://', 'delivered');
    expect(x.opened).toEqual(['mydapp://']);
  });
});

describe('returnAfterAnswer', () => {
  it('goes back for a request that came through a link', async () => {
    const x = deps({open: 'ok'});
    await expect(returnAfterAnswer(x.d, {...LINK, returnScheme: 'firefox://'}, 'delivered')).resolves.toBe('switched');
    expect(x.opened).toEqual(['firefox://']);
  });

  it.each([['scan'], ['self'], [undefined]] as const)('stays for a request from %s: nothing opened, moved or shown', async (origin) => {
    const x = deps({open: 'ok', move: true});
    await expect(returnAfterAnswer(x.d, {requestId: 'r', origin, returnScheme: 'mydapp://'}, 'delivered')).resolves.toBe('not-returned');
    expect(x.opened).toEqual([]);
    expect(x.moves()).toBe(0);
    expect(x.notices).toEqual([]);
  });

  it('never throws, whatever every port does', async () => {
    const d: ReturnDeps = {
      openURL: () => {
        throw new Error('sync throw');
      },
      moveTaskToBack: () => {
        throw new Error('sync throw');
      },
      showNotice: () => {
        throw new Error('sync throw');
      },
      log: () => {
        throw new Error('even the log');
      },
    };
    await expect(returnAfterAnswer(d, {...LINK, returnScheme: 'mydapp://'}, 'delivered')).resolves.toBe('stay');
  });
});
