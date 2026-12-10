/**
 * App-wide state: the lock, the unlocked vault (in memory only while
 * unlocked), the request waiting to be shown, and the error modal.
 */
import {useSyncExternalStore} from 'react';
import {INITIAL_LOCK, onBackground, onForeground, onUnlocked, type LockState} from '../domain/lock';
import type {ProofRequest} from '../domain/request';
import type {ErrorCode} from '../errors';
import type {DeviceSecurity, Vault} from '../services/vault';
import type {InAppRequest} from '../services/inAppProof';
import type {ReturnNoticeKind} from '../services/returnToRequester';
import type {CardTypeKey} from '../config/cardTypes';

export interface ShownError {
  code: ErrorCode;
  detail: string;
}

export interface SessionState {
  lock: LockState;
  vault: Vault | null;
  security: DeviceSecurity | null;
  pendingRequest: ProofRequest | null;
  /**
   * The pending request's id once the person approved it, until it is done.
   * While set, a newer request never replaces it: it waits in queuedRequest
   * and is shown when this one finishes (as proofport-app does).
   */
  provingRequestId: string | null;
  /**
   * The pending request's id once its answer reached the service (the done
   * screen is showing it). Such a request is finished: a newer one replaces it
   * at once and is never queued behind it, and it is never declined.
   */
  answeredRequestId: string | null;
  /** The newest request that arrived while pendingRequest was being proved. */
  queuedRequest: ProofRequest | null;
  /** A request this app created for itself from the 증명 tab; its answer is verified on the done screen. */
  inAppRequest: InAppRequest | null;
  /** Bumped when an incoming link names the request already open, so it is brought to the front. */
  requestFocus: number;
  error: ShownError | null;
  /** "Go back yourself" after an answer, when the app could not switch by itself. */
  returnNotice: ReturnNoticeKind | null;
  /** The cards' status statements: a check running, and the cards the last check could not refresh. */
  statusCheck: StatusCheckState;
}

export interface StatusCheckState {
  checking: boolean;
  /** Card types whose statement is still missing or expired because the last check got no answer. */
  failed: CardTypeKey[];
  /** How the last check that actually asked the server ended; absent while one runs or when nothing was due. */
  result?: 'valid' | 'failed' | 'revoked';
  /** A check started by an import runs behind the import screen's own progress: no overlay. */
  quiet?: boolean;
}

let state: SessionState = {
  lock: INITIAL_LOCK,
  vault: null,
  security: null,
  pendingRequest: null,
  provingRequestId: null,
  answeredRequestId: null,
  queuedRequest: null,
  inAppRequest: null,
  requestFocus: 0,
  error: null,
  returnNotice: null,
  statusCheck: {checking: false, failed: []},
};
const errorClearedWaiters: Array<() => void> = [];
const listeners = new Set<() => void>();
const unlockWaiters: Array<(vault: Vault) => void> = [];

function set(next: Partial<SessionState>): void {
  state = {...state, ...next};
  if (state.error === null) errorClearedWaiters.splice(0).forEach((w) => w());
  listeners.forEach((l) => l());
}

export const session = {
  get: () => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setSecurity(security: DeviceSecurity): void {
    set({security});
  },
  unlocked(vault: Vault): void {
    set({lock: onUnlocked(), vault});
    unlockWaiters.splice(0).forEach((w) => w(vault));
  },
  setVault(vault: Vault): void {
    set({vault});
  },
  background(now: number): void {
    set({lock: onBackground(state.lock, now)});
  },
  foreground(now: number): void {
    const lock = onForeground(state.lock, now);
    // Locking drops the cards from memory; they come back only through the prompt.
    set(lock.locked ? {lock, vault: null} : {lock});
  },
  /** Resolves with the vault once the person has unlocked (immediately if unlocked). */
  whenUnlocked(): Promise<Vault> {
    if (!state.lock.locked && state.vault) return Promise.resolve(state.vault);
    return new Promise((resolve) => unlockWaiters.push(resolve));
  },
  /**
   * Shows `request`, or with null finishes the one shown; a request queued
   * behind it then takes its place.
   */
  setPendingRequest(request: ProofRequest | null): void {
    if (request === null && state.queuedRequest) {
      set({pendingRequest: state.queuedRequest, queuedRequest: null, provingRequestId: null, answeredRequestId: null});
      return;
    }
    set({pendingRequest: request, provingRequestId: null, answeredRequestId: null});
  },
  /**
   * The pending request's answer reached the service. It stays pending for the
   * done screen, but no longer holds anything back: a request queued behind it
   * takes its place now (the done screen gives way to it).
   */
  markAnswered(requestId: string): void {
    if (state.pendingRequest?.requestId !== requestId) return;
    if (state.queuedRequest) {
      set({pendingRequest: state.queuedRequest, queuedRequest: null, provingRequestId: null, answeredRequestId: null});
      return;
    }
    set({provingRequestId: null, answeredRequestId: requestId});
  },
  /** True when the pending request has its answer and only its done screen remains. */
  pendingIsAnswered(): boolean {
    return state.pendingRequest !== null && state.answeredRequestId === state.pendingRequest.requestId;
  },
  /** The person approved the pending request; it is now being proved. */
  startProving(requestId: string): void {
    set({provingRequestId: requestId});
  },
  /** Proving ended without an answer; the request is back in review. */
  stopProving(): void {
    set({provingRequestId: null});
  },
  setQueuedRequest(request: ProofRequest): void {
    set({queuedRequest: request});
  },
  focusRequest(): void {
    set({requestFocus: state.requestFocus + 1});
  },
  setInAppRequest(request: InAppRequest | null): void {
    set({inAppRequest: request});
  },
  showError(code: ErrorCode, detail: string): void {
    console.log(`[error] ${code}: ${detail}`);
    set({error: {code, detail}});
  },
  clearError(): void {
    set({error: null});
  },
  /** Resolves once no error is on screen (immediately when none is). */
  whenErrorCleared(): Promise<void> {
    if (state.error === null) return Promise.resolve();
    return new Promise((resolve) => errorClearedWaiters.push(resolve));
  },
  showReturnNotice(kind: ReturnNoticeKind): void {
    set({returnNotice: kind});
  },
  clearReturnNotice(): void {
    set({returnNotice: null});
  },
  setStatusCheck(statusCheck: StatusCheckState): void {
    set({statusCheck});
  },
};

export function useSession<T>(select: (s: SessionState) => T): T {
  return useSyncExternalStore(session.subscribe, () => select(session.get()));
}
