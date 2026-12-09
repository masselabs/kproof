/**
 * Handing the person back to the app or browser tab that asked, once its
 * request has its answer. ZKProofport's policy (proofport-app
 * src/utils/deeplink.ts `returnToRequester`), case for case:
 *
 * 1. The request named a `returnScheme` -> open it. That is an app naming
 *    itself, or the SDK naming `googlechrome://` / `firefox://` for a page in
 *    Chrome or Firefox on iOS. No `canOpenURL` check first: on iOS it answers
 *    false for every scheme not listed in Info.plist, which would stop this for
 *    everyone; `openURL` has no such limit, and its rejection is swallowed.
 * 2. Android, with no scheme or one that failed -> move this app's task to the
 *    back, so whatever was behind it resumes exactly as left (same tab, no
 *    reload).
 * 3. Otherwise (iOS, no scheme) -> a notice telling the person to go back with
 *    the "◀" link at the top left. iOS has no public way for an app to
 *    background itself (Apple QA1561); the private one breaks App Review 2.5.1
 *    and does nothing since iOS 17.
 *
 * Only for a request that came through a link the OS opened: one scanned from
 * another device or made on the 증명 tab has nobody waiting here.
 *
 * Best effort: the answer has already reached the service when this runs, so
 * nothing here throws or changes that result.
 */
import type {ProofRequest} from '../domain/request';
import {checkReturnScheme} from '../domain/request';

/**
 * What the notice says when the app cannot switch by itself: the proof was
 * sent; the person declined; the ID did not meet the condition (the service
 * was told so).
 */
export type ReturnNoticeKind = 'delivered' | 'declined' | 'unmet';

export type ReturnOutcome =
  /** The scheme was opened; the requesting app is coming forward. */
  | 'switched'
  /** Android: this app went to the back, so the previous one resumed. */
  | 'backgrounded'
  /** Nothing automatic was possible; the person was told to go back. */
  | 'stay'
  /** Nobody on this phone is waiting (scan, in-app, or unknown origin). */
  | 'not-returned';

export interface ReturnDeps {
  openURL(url: string): Promise<unknown>;
  /** Android only; resolves false where there is no such thing. */
  moveTaskToBack(): Promise<boolean>;
  showNotice(kind: ReturnNoticeKind): void;
  log(message: string): void;
}

/** A scheme safe to open, or null (the request's own check normally already refused a bad one). */
function usableScheme(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    return checkReturnScheme(value) ?? null;
  } catch {
    return null;
  }
}

export async function returnToRequester(deps: ReturnDeps, returnScheme: string | undefined, kind: ReturnNoticeKind): Promise<Exclude<ReturnOutcome, 'not-returned'>> {
  const target = usableScheme(returnScheme);
  if (target !== null) {
    try {
      await deps.openURL(target);
      deps.log(`[return] opened ${target}`);
      return 'switched';
    } catch (err) {
      deps.log(`[return] could not open ${target}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (returnScheme !== undefined) {
    deps.log(`[return] ignoring an unusable returnScheme: ${returnScheme}`);
  }

  let moved = false;
  try {
    moved = (await deps.moveTaskToBack()) === true;
  } catch (err) {
    deps.log(`[return] moveTaskToBack failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (moved) return 'backgrounded';

  try {
    deps.showNotice(kind);
  } catch (err) {
    deps.log(`[return] could not show the notice: ${err instanceof Error ? err.message : String(err)}`);
  }
  return 'stay';
}

/** Goes back to the requester when one is waiting on this phone. Never throws. */
export async function returnAfterAnswer(
  deps: ReturnDeps,
  request: Pick<ProofRequest, 'origin' | 'returnScheme' | 'requestId'>,
  kind: ReturnNoticeKind,
): Promise<ReturnOutcome> {
  // A log line must not be what breaks this either.
  const log = (message: string) => {
    try {
      deps.log(message);
    } catch {
      // nothing left to tell
    }
  };
  if (request.origin !== 'link') {
    log(`[return] request ${request.requestId} came from ${request.origin === undefined ? 'no recorded origin' : request.origin}; staying here`);
    return 'not-returned';
  }
  try {
    return await returnToRequester({...deps, log}, request.returnScheme, kind);
  } catch (err) {
    log(`[return] ${err instanceof Error ? err.message : String(err)}`);
    return 'stay';
  }
}
