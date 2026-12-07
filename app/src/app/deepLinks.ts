/**
 * Incoming `kproof://` links, wired to the real stores. A link that fails
 * validation is shown as an error and never answered (its callbackUrl is
 * whatever its author wrote). The rules live in ./incoming.ts.
 */
import {currentEnv} from '../config/buildEnv';
import {decline} from '../services/answerFlow';
import {isClaimed} from '../services/relayAnswer';
import {session} from '../state/session';
import {answered, answerFlowDeps} from './deps';
import {deliverIdAppReturn, isIdAppReturn} from '../services/idAppReturn';
import {isIdentityReturn} from '../services/identityPage';
import {createIncomingHandler} from './incoming';

/**
 * A proof request, from a link, the QR scanner or the in-app request. Never
 * the mobile ID app's return link (a scanned code cannot be one: the scan gate
 * accepts proof requests only).
 */
export const handleIncomingUrl = createIncomingHandler({
  env: currentEnv,
  answered,
  isAnswering: isClaimed,
  pending: () => session.get().pendingRequest,
  setPending: (request) => session.setPendingRequest(request),
  pendingIsBusy: () => {
    const {pendingRequest, provingRequestId} = session.get();
    return pendingRequest !== null && provingRequestId === pendingRequest.requestId;
  },
  queued: () => session.get().queuedRequest,
  setQueued: (request) => session.setQueuedRequest(request),
  focus: () => session.focusRequest(),
  showError: (code, detail) => session.showError(code, detail),
  declineReplaced: async (previous) => {
    await decline(answerFlowDeps, previous, 'Replaced by a newer request on the phone', undefined);
  },
  log: (message) => console.log(message),
});

/**
 * Every link the OS opens the app with. The mobile ID app returning to an
 * import (iOS `kproof://verify`) goes to the waiting import and is never read
 * as a proof request; `kproof://identity` (phone identity verification) does
 * nothing; everything else is a proof request.
 */
export async function handleOpenedUrl(url: string): Promise<void> {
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
  await handleIncomingUrl(url);
}
