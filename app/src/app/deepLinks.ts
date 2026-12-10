/**
 * Incoming `kproof://` links, wired to the real stores. A link that fails
 * validation is shown as an error and never answered (its callbackUrl is
 * whatever its author wrote). The rules live in ./incoming.ts.
 */
import {currentEnv} from '../config/buildEnv';
import {decline} from '../services/answerFlow';
import {isClaimed} from '../services/relayAnswer';
import {session} from '../state/session';
import {answered, answerFlowDeps, statusCheck} from './deps';
import {deliverIdAppReturn, isIdAppReturn} from '../services/idAppReturn';
import {isIdentityReturn} from '../services/identityPage';
import {createIncomingHandler} from './incoming';

/**
 * A proof request, from a link, the QR scanner or the in-app request. Never
 * the mobile ID app's return link (a scanned code cannot be one: the scan gate
 * accepts proof requests only). Each caller names where it came from, which
 * decides whether the app goes back to another app after answering.
 */
const handleRequestUrl = createIncomingHandler({
  env: currentEnv,
  answered,
  isAnswering: isClaimed,
  pending: () => session.get().pendingRequest,
  setPending: (request) => session.setPendingRequest(request),
  pendingIsBusy: () => {
    const {pendingRequest, provingRequestId} = session.get();
    return pendingRequest !== null && provingRequestId === pendingRequest.requestId;
  },
  pendingIsAnswered: () => session.pendingIsAnswered(),
  queued: () => session.get().queuedRequest,
  setQueued: (request) => session.setQueuedRequest(request),
  focus: () => session.focusRequest(),
  showError: (code, detail) => session.showError(code, detail),
  declineReplaced: async (previous) => {
    await decline(answerFlowDeps, previous, 'Replaced by a newer request on the phone', undefined);
  },
  log: (message) => console.log(message),
});

/** A request read from a QR code: it was shown on another device. */
export const handleScannedUrl = (url: string) => handleRequestUrl(url, 'scan');

/** The 증명 tab's own request: nobody else is waiting for the answer. */
export const handleInAppUrl = (url: string) => handleRequestUrl(url, 'self');

/** The 증명 tab's call (ProofsScreen); the same as handleInAppUrl. */
export const handleIncomingUrl = handleInAppUrl;

/**
 * Every link the OS opens the app with. The mobile ID app returning to an
 * import (iOS `kproof://verify`) goes to the waiting import and is never read
 * as a proof request; `kproof://identity` (phone identity verification) does
 * nothing; everything else is a proof request.
 */
export async function handleOpenedUrl(url: string): Promise<void> {
  // Entering by any link is a moment to bring expired status statements up to
  // date (a request may follow at once); it runs beside the link's handling.
  void statusCheck.run('link');
  // A bank or certificate app returning to phone identity verification: the
  // OS has already brought the app forward and the page carries on by itself.
  if (isIdentityReturn(url)) return;
  if (isIdAppReturn(url)) {
    let delivered = false;
    try {
      delivered = deliverIdAppReturn(url);
    } catch (err) {
      session.showError('E6001', `return link: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!delivered) session.showError('E6001', 'the mobile ID app returned, but no import was waiting');
    return;
  }
  await handleRequestUrl(url, 'link');
}
