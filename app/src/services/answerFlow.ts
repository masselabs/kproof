/**
 * Approving a request: re-authenticate, prove on the phone, answer the relay.
 * Declining: answer `cancelled`. Every path that tells the relay "generating"
 * ends with exactly one terminal answer.
 */
import {AppError, toAppError, type ErrorCode} from '../errors';
import type {CardTypeKey} from '../config/cardTypes';
import type {ProofRequest} from '../domain/request';
import {buildCircuitInputs, type CardSecrets} from '../domain/mdlInputs';
import {canProve, isUnmetCondition} from '../domain/predicates';
import {ciSlotForProof, CiSlotError, type CiSlotSource, type ProofSlot} from '../domain/ciSlot';
import {identityGate} from '../domain/identityStatement';
import {ensureCircuitFiles, type CircuitStorage} from './circuitFiles';
import {bufferToHex, type ProverPort} from './prover';
import {answerRequest, isClaimed, outcomeErrorCode, sendGenerating, type AnswerOutcome, type RelayDeps} from './relayAnswer';
import {addHistory, type HistoryResult} from './history';
import type {KeyValueStore} from './answeredStore';
import {withCard, withoutCard, type Vault} from './vault';
import {importedHere, type StoredCard} from './importCard';
import {cardStatusState, refreshCardStatus, type StatusRefreshDeps} from './statusRefresh';

/** `status`: the card's status statement had expired and a new one is being fetched (skipped when it is current). */
export type ProvingStep = 'status' | 'files' | 'inputs' | 'prove' | 'verify' | 'send';

export interface AnswerFlowDeps {
  relay: RelayDeps;
  /** Reads the vault through the OS prompt (proof re-authentication). */
  openVault(): Promise<Vault>;
  /** The circuit files in the app package and their copies (services/circuitFiles.ts). */
  circuitFiles: CircuitStorage;
  prover: ProverPort;
  history: KeyValueStore;
  now(): Date;
  /** Lets the screen draw before the synchronous prover blocks the JS thread. */
  yieldFrame(): Promise<void>;
  log(message: string): void;
  /** The environment's accepted ci-slot materials (config/env.ts). */
  ciSlotPrecedence: readonly CiSlotSource[];
  /** This build's import server (config/env.ts idImport.serverOrigin): a card imported through another is refused. */
  importOrigin: string;
  /** This build's identity server (config/env.ts identity.serverOrigin): a verification from another counts as none. */
  identityOrigin: string;
  /**
   * Fetches a card's status statement when it has expired
   * (services/statusRefresh.ts). Sends the card's credential ids and nothing
   * else.
   */
  statusRefresh: StatusRefreshDeps;
  /** Writes the vault back (a new statement, or a revoked card removed) and updates the in-memory copy. */
  saveVault(vault: Vault): Promise<void>;
}

/** What the service reads in an E2002 answer: the same words for every unmet condition. */
export const UNMET_CONDITION_TEXT = "The ID does not meet the condition the service asked for, so no proof was made.";

export type FlowResult =
  | {ok: true; provingMs: number; verifyMs: number}
  /** Failed before anything was sent; the request is still open and can be declined. */
  | {ok: false; answered: false; code: ErrorCode; detail: string}
  /** The relay was told (or telling it failed); `code` is what the person sees. */
  | {ok: false; answered: true; code: ErrorCode; detail: string; outcome: AnswerOutcome}
  /** The same request is already being proved in this runtime; this call did nothing. */
  | {ok: false; inProgress: true; code: 'E1007'; detail: string};

/** Requests being approved right now. Claimed before the first await. */
const approving = new Set<string>();

export function resetApprovalsForTests(): void {
  approving.clear();
}

function historyResult(outcome: AnswerOutcome, success: boolean): HistoryResult {
  if (outcome.kind === 'expired') return 'expired';
  if (outcome.kind === 'delivered') return success ? 'sent' : 'failed';
  return 'failed';
}

/**
 * The circuit inputs a stored card supplies. With a valid phone identity
 * verification of the card's holder, its material fills the ci slot.
 * Without one, a card whose recorded ci-slot material is missing, unknown, or
 * no longer what its fields select must be imported again (E2005): its
 * nullifier would otherwise change silently.
 */
function secretsOf(precedence: readonly CiSlotSource[], fields: Record<string, string>, identityMaterial: string | null): CardSecrets {
  let slot: ProofSlot;
  try {
    slot = ciSlotForProof(precedence, fields, identityMaterial);
  } catch (err) {
    if (err instanceof CiSlotError) throw new AppError('E2005', `ci slot: ${err.message}`);
    throw err;
  }
  return {
    ciSlot: slot.bytes,
    name: fields.name,
    birth: fields.birth,
    ...(fields.telno !== undefined && {telno: fields.telno}),
    ...(fields.sex !== undefined && {sex: fields.sex}),
    ...(fields.address !== undefined && {address: fields.address}),
  };
}

async function record(
  deps: AnswerFlowDeps,
  request: ProofRequest,
  card: CardTypeKey,
  result: HistoryResult,
  extra: {errorCode?: string; provingMs?: number},
): Promise<void> {
  try {
    await addHistory(deps.history, {
      requestId: request.requestId,
      inputs: request.inputs,
      ...(request.dappName !== undefined && {dappName: request.dappName}),
      card,
      result,
      ...extra,
      at: deps.now().toISOString(),
    });
  } catch (err) {
    deps.log(`[history] write failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function approveAndProve(
  deps: AnswerFlowDeps,
  request: ProofRequest,
  cardType: CardTypeKey,
  onStep: (step: ProvingStep) => void,
): Promise<FlowResult> {
  // A second approval of the same request (a double tap, a second screen) does nothing.
  if (approving.has(request.requestId)) {
    deps.log(`[prove] ${request.requestId} is already being approved; ignoring a second approval`);
    return {ok: false, inProgress: true, code: 'E1007', detail: `request ${request.requestId} is already being approved`};
  }
  approving.add(request.requestId);
  try {
    // A request this phone already answered is never proved again.
    if (isClaimed(request.requestId) || (await deps.relay.answered.has(request.requestId))) {
      deps.log(`[prove] ${request.requestId} was already answered on this phone; not proving again`);
      return {ok: false, answered: true, code: 'E1007', detail: `request ${request.requestId} was already answered`, outcome: {kind: 'duplicate'}};
    }
    return await approveOnce(deps, request, cardType, onStep);
  } finally {
    approving.delete(request.requestId);
  }
}

async function approveOnce(
  deps: AnswerFlowDeps,
  request: ProofRequest,
  cardType: CardTypeKey,
  onStep: (step: ProvingStep) => void,
): Promise<FlowResult> {
  // 1. Re-authenticate: the card is read through the OS prompt, every time.
  let vault: Vault;
  try {
    vault = await deps.openVault();
  } catch (err) {
    const e = toAppError(err, 'E4001');
    return {ok: false, answered: false, code: e.code, detail: e.detail};
  }
  const stored = vault.cards.find((c) => c.type === cardType);
  if (!stored) {
    return {ok: false, answered: false, code: 'E2001', detail: `no ${cardType} card on this phone`};
  }
  // A card imported in another environment had its status checked on that
  // environment's chain; this build has never checked it.
  if (!importedHere(stored, deps.importOrigin)) {
    return {ok: false, answered: false, code: 'E2005', detail: `the ${cardType} card was imported through ${stored.importedFrom ?? 'an unrecorded server'}, not ${deps.importOrigin}`};
  }
  // Phone identity verification, read from the vault just re-read through the
  // prompt and checked against this phone's clock: a valid one of this card's
  // holder, or nothing is proved.
  const gate = identityGate(vault.identity, stored.fields, deps.now().getTime(), deps.identityOrigin);
  if (gate.kind === 'needed') {
    return {ok: false, answered: false, code: 'E7006', detail: `phone identity verification is ${gate.status === 'none' ? 'missing' : 'expired'}`};
  }
  if (gate.kind === 'mismatch') {
    return {ok: false, answered: false, code: 'E7005', detail: 'the phone identity verification names another person than this card'};
  }
  let secrets: CardSecrets;
  try {
    secrets = secretsOf(deps.ciSlotPrecedence, stored.fields, gate.material);
  } catch (err) {
    const e = toAppError(err, 'E2005');
    return {ok: false, answered: false, code: e.code, detail: e.detail};
  }
  // The request's condition is left to the circuit; only a card that cannot
  // answer anything (no ci slot) stops here.
  const feasible = canProve(secrets, request.inputs);
  if (!feasible.ok && !isUnmetCondition(feasible)) {
    return {ok: false, answered: false, code: 'E2005', detail: feasible.reason};
  }

  // A status statement valid today, or nothing is proved: the circuit checks
  // it, so an expired one is fetched again first. A revoked card is deleted;
  // a check that cannot be made stops here. Nothing has been sent to the
  // relay yet, so the request stays open to retry or decline.
  const status = await currentStatus(deps, vault, stored, onStep);
  if (!status.ok) return status.result;

  // 2. From here on the relay hears about it, and gets one terminal answer.
  await sendGenerating(deps.relay, request);

  const fail = async (err: AppError): Promise<FlowResult> => {
    const outcome = await answerRequest(deps.relay, request, {status: 'error', errorCode: err.code, error: err.detail});
    await record(deps, request, cardType, outcome.kind === 'expired' ? 'expired' : 'failed', {errorCode: err.code});
    return {ok: false, answered: true, code: err.code, detail: err.detail, outcome};
  };

  let proofHex: string;
  let publicInputs: string[];
  let provingMs: number;
  let verifyMs: number;
  try {
    onStep('files');
    const paths = await ensureCircuitFiles(deps.circuitFiles, request.circuitId, deps.log);

    onStep('inputs');
    let flat: string[];
    try {
      flat = buildCircuitInputs(secrets, request.inputs);
    } catch (err) {
      throw new AppError('E2004', `inputs: ${err instanceof Error ? err.message : String(err)}`);
    }
    const vk = await deps.prover.readFile(paths.vk);

    onStep('prove');
    await deps.yieldFrame();
    const started = Date.now();
    let full: ArrayBuffer;
    try {
      full = deps.prover.generate(paths.json, paths.srs, flat, vk);
    } catch (err) {
      throw new AppError('E2004', `prover: ${err instanceof Error ? err.message : String(err)}`);
    }
    provingMs = Date.now() - started;

    // Off-chain check on the phone before anything is sent: a proof the
    // phone's own verifier rejects is never handed to the relay.
    onStep('verify');
    await deps.yieldFrame();
    const verifyStarted = Date.now();
    let valid: boolean;
    try {
      valid = deps.prover.verify(paths.json, full, vk);
    } catch (err) {
      throw new AppError('E2004', `off-chain verify: ${err instanceof Error ? err.message : String(err)}`);
    }
    verifyMs = Date.now() - verifyStarted;
    if (!valid) throw new AppError('E2004', 'off-chain verify: the proof did not verify on this phone');
    const n = deps.prover.numPublicInputs(paths.json);
    const split = deps.prover.split(full, n);
    proofHex = bufferToHex(split.proof);
    publicInputs = split.publicInputs.map(bufferToHex);
    deps.log(`[prove] ${request.circuitId}: ${split.proof.byteLength} bytes, ${n} public inputs, ${provingMs} ms; verified on the phone in ${verifyMs} ms`);
  } catch (err) {
    // A proof that failed for a card that does not meet the request's
    // condition is that answer, told to the service as E2002 with fixed text:
    // never the birth date or the address, nor which part did not match.
    if (isUnmetCondition(feasible)) {
      deps.log(`[prove] ${request.circuitId}: the card does not meet the request's condition (${!feasible.ok ? feasible.reason : ''})`);
      return fail(new AppError('E2002', UNMET_CONDITION_TEXT));
    }
    return fail(toAppError(err, 'E2004'));
  }

  onStep('send');
  const outcome = await answerRequest(deps.relay, request, {status: 'completed', proof: proofHex, publicInputs});
  await record(deps, request, cardType, historyResult(outcome, true), {provingMs});
  const code = outcomeErrorCode(outcome);
  if (code !== null) {
    return {ok: false, answered: true, code, detail: `the relay did not take the proof (${outcome.kind})`, outcome};
  }
  return {ok: true, provingMs, verifyMs};
}

/** Writes the vault back; a failed write is logged and never changes the outcome. */
async function save(deps: AnswerFlowDeps, next: Vault, what: string): Promise<void> {
  try {
    await deps.saveVault(next);
  } catch (err) {
    deps.log(`[prove] could not save ${what}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The card with a status statement valid today, or the result that stops the proof. */
async function currentStatus(
  deps: AnswerFlowDeps,
  vault: Vault,
  card: StoredCard,
  onStep: (step: ProvingStep) => void,
): Promise<{ok: true; card: StoredCard} | {ok: false; result: FlowResult}> {
  const state = cardStatusState(card, deps.now().getTime());
  if (state === 'no_ids') {
    return {ok: false, result: {ok: false, answered: false, code: 'E2008', detail: `the ${card.type} card keeps no credential ids, so its status cannot be checked`}};
  }
  if (state === 'valid') return {ok: true, card};
  onStep('status');
  let refreshed: Awaited<ReturnType<typeof refreshCardStatus>>;
  try {
    refreshed = await refreshCardStatus(deps.statusRefresh, card);
  } catch (err) {
    const e = toAppError(err, 'E2007');
    return {ok: false, result: {ok: false, answered: false, code: e.code, detail: e.detail}};
  }
  if (refreshed.kind === 'revoked') {
    await save(deps, withoutCard(vault, card.type), `the removal of the revoked ${card.type} card`);
    return {ok: false, result: {ok: false, answered: false, code: 'E2006', detail: `credential status: ${refreshed.statuses.join(', ')}; the ${card.type} card was deleted`}};
  }
  await save(deps, withCard(vault, refreshed.card), `the ${card.type} card's status statement`);
  return {ok: true, card: refreshed.card};
}

/** The person declined, or the request cannot be answered from this phone. */
export async function decline(
  deps: Pick<AnswerFlowDeps, 'relay' | 'history' | 'now' | 'log'>,
  request: ProofRequest,
  reason: string,
  card: CardTypeKey | undefined,
): Promise<AnswerOutcome> {
  const outcome = await answerRequest(deps.relay, request, {status: 'cancelled', reason});
  if (outcome.kind !== 'duplicate') {
    try {
      await addHistory(deps.history, {
        requestId: request.requestId,
        inputs: request.inputs,
        ...(request.dappName !== undefined && {dappName: request.dappName}),
        ...(card !== undefined && {card}),
        result: outcome.kind === 'expired' ? 'expired' : 'declined',
        at: deps.now().toISOString(),
      });
    } catch (err) {
      deps.log(`[history] write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return outcome;
}
