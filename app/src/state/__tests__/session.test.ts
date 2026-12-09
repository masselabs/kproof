import type {ProofRequest} from '../../domain/request';
import {session} from '../session';

const req = (requestId: string) => ({requestId}) as unknown as ProofRequest;

beforeEach(() => {
  session.setPendingRequest(null);
  session.setPendingRequest(null);
});

test('finishing a proved request shows the one queued behind it', () => {
  session.setPendingRequest(req('a'));
  session.startProving('a');
  session.setQueuedRequest(req('b'));
  session.setPendingRequest(null);
  expect(session.get().pendingRequest?.requestId).toBe('b');
  expect(session.get().queuedRequest).toBeNull();
  expect(session.get().provingRequestId).toBeNull();
  session.setPendingRequest(null);
  expect(session.get().pendingRequest).toBeNull();
});

test('a proof that failed without an answer goes back to review', () => {
  session.setPendingRequest(req('a'));
  session.startProving('a');
  session.stopProving();
  expect(session.get().provingRequestId).toBeNull();
  expect(session.get().pendingRequest?.requestId).toBe('a');
});

describe('a request whose answer reached the service', () => {
  beforeEach(() => {
    session.clearError();
    session.clearReturnNotice();
  });

  test('is answered, not busy, and stays pending for its done screen', () => {
    session.setPendingRequest(req('a'));
    session.startProving('a');
    session.markAnswered('a');
    expect(session.get().provingRequestId).toBeNull();
    expect(session.pendingIsAnswered()).toBe(true);
    expect(session.get().pendingRequest?.requestId).toBe('a');
  });

  test('a request queued while its answer was being sent comes forward at once', () => {
    session.setPendingRequest(req('a'));
    session.startProving('a');
    session.setQueuedRequest(req('b'));
    session.markAnswered('a');
    expect(session.get().pendingRequest?.requestId).toBe('b');
    expect(session.get().queuedRequest).toBeNull();
    expect(session.pendingIsAnswered()).toBe(false);
  });

  test('marking another id changes nothing', () => {
    session.setPendingRequest(req('a'));
    session.startProving('a');
    session.markAnswered('z');
    expect(session.get().provingRequestId).toBe('a');
    expect(session.pendingIsAnswered()).toBe(false);
  });

  test('a newer request replacing it is not answered', () => {
    session.setPendingRequest(req('a'));
    session.markAnswered('a');
    session.setPendingRequest(req('b'));
    expect(session.pendingIsAnswered()).toBe(false);
  });
});

describe('waiting for the error to be read', () => {
  test('resolves at once when no error shows', async () => {
    session.clearError();
    await expect(session.whenErrorCleared()).resolves.toBeUndefined();
  });

  test('resolves only once the error is closed', async () => {
    session.showError('E2002', 'x');
    let done = false;
    const waiting = session.whenErrorCleared().then(() => {
      done = true;
    });
    session.showReturnNotice('delivered');
    await Promise.resolve();
    expect(done).toBe(false);
    session.clearError();
    await waiting;
    expect(done).toBe(true);
    session.clearReturnNotice();
  });
});
