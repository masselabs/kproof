/**
 * Links the OS opens the app with: the mobile ID app's return link goes to the
 * waiting import and never reaches the proof-request handler; every other link
 * is a proof request.
 */
import {waitForIdAppReturn} from '../../services/idAppReturn';
import {handleOpenedUrl} from '../deepLinks';

const mockProofRequest = jest.fn(async (_url: string, _origin?: string) => 'shown');
const mockShowError = jest.fn();

jest.mock('../incoming', () => ({createIncomingHandler: () => (url: string, origin: string) => mockProofRequest(url, origin)}));
const mockStatusRun = jest.fn(async (_reason: string) => undefined);
jest.mock('../deps', () => ({answered: {}, answerFlowDeps: {}, statusCheck: {run: (reason: string) => mockStatusRun(reason)}}));
jest.mock('../../services/answerFlow', () => ({decline: jest.fn()}));
jest.mock('../../services/relayAnswer', () => ({isClaimed: () => false}));
jest.mock('../../config/buildEnv', () => ({currentEnv: () => ({})}));
jest.mock('../../state/session', () => ({session: {showError: (code: string, detail: string) => mockShowError(code, detail)}}));

beforeEach(() => {
  mockProofRequest.mockClear();
  mockShowError.mockClear();
  mockStatusRun.mockClear();
});

describe('handleOpenedUrl', () => {
  it('hands the return link to the waiting import, and never treats it as a proof request', async () => {
    const waiting = waitForIdAppReturn(new AbortController().signal);
    await handleOpenedUrl('kproof://verify?success=true&data=abc');
    await expect(waiting).resolves.toEqual({success: true, data: 'abc'});
    expect(mockProofRequest).not.toHaveBeenCalled();
    expect(mockShowError).not.toHaveBeenCalled();
  });

  it('a return link with no import waiting is E6001, not a proof request', async () => {
    await handleOpenedUrl('kproof://verify?success=true');
    expect(mockShowError).toHaveBeenCalledWith('E6001', expect.stringContaining('no import was waiting'));
    expect(mockProofRequest).not.toHaveBeenCalled();
  });

  it('a malformed return link rejects the waiting import, and is not a proof request', async () => {
    const waiting = waitForIdAppReturn(new AbortController().signal);
    await handleOpenedUrl('kproof://verify?success=maybe');
    await expect(waiting).rejects.toThrow("success='maybe'");
    expect(mockProofRequest).not.toHaveBeenCalled();
  });

  it('the phone identity verification return link only brings the app forward: no error, no proof request', async () => {
    for (const url of ['kproof://identity', 'kproof://identity?result=ok', 'KPROOF://identity/']) await handleOpenedUrl(url);
    expect(mockProofRequest).not.toHaveBeenCalled();
    expect(mockShowError).not.toHaveBeenCalled();
  });

  it('every other link goes to the proof-request handler unchanged', async () => {
    for (const url of ['kproof://proof-request?data=x', 'kproof://verifyx', 'kproof://identityx', 'https://example.com/verify', '']) {
      await handleOpenedUrl(url);
    }
    expect(mockProofRequest.mock.calls.map((c) => c[0])).toEqual(['kproof://proof-request?data=x', 'kproof://verifyx', 'kproof://identityx', 'https://example.com/verify', '']);
    // A link the OS opened: the app goes back to whoever opened it after answering.
    expect(new Set(mockProofRequest.mock.calls.map((c) => c[1]))).toEqual(new Set(['link']));
    expect(mockShowError).not.toHaveBeenCalled();
  });

  it('every opened link, of every kind, brings expired status statements up to date once', async () => {
    const urls = ['kproof://verify?success=true', 'kproof://identity', 'kproof://proof-request?data=x', ''];
    for (const url of urls) await handleOpenedUrl(url);
    expect(mockStatusRun.mock.calls).toEqual(urls.map(() => ['link']));
  });
});
