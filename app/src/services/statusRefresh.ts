/**
 * Keeping each card's status statement current (domain/statusStatement.ts).
 *
 * A card proves only with a statement whose window contains today (KST); the
 * circuits check it, so a proof with an expired one would fail anyway. The
 * app asks the server for a new one only when a card's statement is missing
 * or expired: at launch (after the unlock), when the app comes to the
 * foreground, when a link opens it, and when a proof starts with an expired
 * one. Only the card's credential ids are sent.
 *
 * - every credential accepted: the new statement is verified with the
 *   server's status key and stored on the card;
 * - one not accepted (revoked, suspended, unknown): the card is DELETED and
 *   the person is told to import it again (E2006);
 * - no answer (network, server, malformed): the card is kept and cannot prove
 *   until a later check succeeds (E2007, retryable).
 */
import {AppError, toAppError} from '../errors';
import type {CardTypeKey} from '../config/cardTypes';
import {kstDate, statementValidOn, verifyStatusStatement, type CardStatusStatement} from '../domain/statusStatement';
import {fetchStatusKey, requestCredentialStatus, type CredentialStatusDeps, type StatusKey} from './credentialStatus';
import type {StoredCard} from './importCard';
import {withCard, withoutCard, type Vault} from './vault';

export interface StatusRefreshDeps extends CredentialStatusDeps {
  now(): number;
  log(message: string): void;
}

/** What a card's statement allows today. */
export type CardStatusState = 'valid' | 'expired' | 'no_ids';

/**
 * A kept statement counts only while its window holds today AND it verifies
 * for the card's ids with its key: one signed over an earlier message layout
 * (or damaged) is treated as missing, so it is fetched again before the
 * circuit would refuse it.
 */
export function cardStatusState(card: StoredCard, nowMs: number): CardStatusState {
  if (card.vcIds === undefined) return 'no_ids';
  const st = card.statusStatement;
  if (st === undefined || !statementValidOn(st, kstDate(nowMs))) return 'expired';
  return verifyStatusStatement(st, card.vcIds) ? 'valid' : 'expired';
}

export type CardRefresh = {kind: 'valid'; card: StoredCard} | {kind: 'revoked'; statuses: string[]};

/**
 * A new statement for one card. Throws AppError E2007 when none can be had;
 * E2008 for a card that keeps no credential ids.
 */
export async function refreshCardStatus(deps: StatusRefreshDeps, card: StoredCard, keyCache?: {key?: StatusKey}): Promise<CardRefresh> {
  if (card.vcIds === undefined) throw new AppError('E2008', `the ${card.type} card keeps no credential ids`);
  const answer = await requestCredentialStatus(deps, card.vcIds);
  if (!answer.accepted) return {kind: 'revoked', statuses: answer.statuses};
  const key = keyCache?.key ?? (await fetchStatusKey(deps));
  if (keyCache) keyCache.key = key;
  if (answer.statement.keyId !== key.keyId) {
    throw new AppError('E2007', `credential-status: the statement names key ${answer.statement.keyId}, the server publishes ${key.keyId}`);
  }
  const {notBefore, notAfter, signatures} = answer.statement;
  const statement: CardStatusStatement = {keyId: key.keyId, publicKey: key.publicKey, notBefore, notAfter, signatures};
  if (!verifyStatusStatement(statement, card.vcIds)) throw new AppError('E2007', 'credential-status: the statement does not verify with the status key');
  const today = kstDate(deps.now());
  if (!statementValidOn(statement, today)) {
    throw new AppError('E2007', `credential-status: the statement (${statement.notBefore}..${statement.notAfter}) does not cover this phone's date ${today}`);
  }
  deps.log(`[status] ${card.type}: statement ${statement.notBefore}..${statement.notAfter}`);
  return {kind: 'valid', card: {...card, statusStatement: statement}};
}

export interface VaultRefresh {
  /** Cards that got a new statement. */
  refreshed: StoredCard[];
  /** Cards whose credentials are no longer accepted: to be deleted. */
  revoked: Array<{type: CardTypeKey; importedAt: string; statuses: string[]}>;
  /** Cards whose check could not be made; kept, and they cannot prove until a later check. */
  failed: Array<{type: CardTypeKey; code: string; detail: string}>;
}

/** Refreshes every card whose statement is missing or expired. Cards without ids, or still valid, are left alone. */
export async function refreshExpiredCards(deps: StatusRefreshDeps, vault: Vault): Promise<VaultRefresh> {
  const out: VaultRefresh = {refreshed: [], revoked: [], failed: []};
  const keyCache: {key?: StatusKey} = {};
  for (const card of vault.cards) {
    if (cardStatusState(card, deps.now()) !== 'expired') continue;
    try {
      const r = await refreshCardStatus(deps, card, keyCache);
      if (r.kind === 'valid') out.refreshed.push(r.card);
      else out.revoked.push({type: card.type, importedAt: card.importedAt, statuses: r.statuses});
    } catch (err) {
      const e = toAppError(err, 'E2007');
      deps.log(`[status] ${card.type}: check failed (${e.code}: ${e.detail})`);
      out.failed.push({type: card.type, code: e.code, detail: e.detail});
    }
  }
  return out;
}

/**
 * The outcome applied to the vault as it is NOW (the person may have deleted
 * or re-imported a card while the check ran): a change lands only on the same
 * card it was made for (same type and import time).
 */
export function applyRefresh(current: Vault, outcome: VaultRefresh): {vault: Vault; deleted: CardTypeKey[]} {
  let vault = current;
  const deleted: CardTypeKey[] = [];
  const same = (type: CardTypeKey, importedAt: string) => vault.cards.some((c) => c.type === type && c.importedAt === importedAt);
  for (const card of outcome.refreshed) {
    if (same(card.type, card.importedAt)) vault = withCard(vault, card);
  }
  for (const r of outcome.revoked) {
    if (!same(r.type, r.importedAt)) continue;
    vault = withoutCard(vault, r.type);
    deleted.push(r.type);
  }
  return {vault, deleted};
}
