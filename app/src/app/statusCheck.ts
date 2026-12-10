/**
 * When the app checks the cards' status statements on its own
 * (services/statusRefresh.ts): after the unlock at launch, when the app comes
 * to the foreground unlocked, when a link opens it, right after an import,
 * and from the home screen's retry. A check runs only for
 * cards whose statement is missing or expired, one check at a time; a trigger
 * that arrives during a check runs one more check after it.
 *
 * - a revoked card is deleted and the person sees E2006 (bring it in again);
 * - a check with no answer keeps the card and records it as needing a check
 *   (the home screen says so); no error sheet, since nothing was asked of the
 *   person. A proof with that card refreshes first and shows E2007 if it
 *   still cannot.
 */
import type {ErrorCode} from '../errors';
import {toAppError} from '../errors';
import type {Vault} from '../services/vault';
import {applyRefresh, cardStatusState, refreshExpiredCards, type StatusRefreshDeps} from '../services/statusRefresh';
import type {StatusCheckState} from '../state/session';

export type StatusCheckReason = 'unlock' | 'foreground' | 'link' | 'import' | 'retry';

export interface StatusCheckDeps {
  refresh: StatusRefreshDeps;
  /** The unlocked vault, or null while locked (nothing is checked then; the unlock triggers a check). */
  vault(): Vault | null;
  /** Writes the vault and updates the in-memory copy. */
  save(vault: Vault): Promise<void>;
  setState(state: StatusCheckState): void;
  showError(code: ErrorCode, detail: string): void;
  log(message: string): void;
}

export function createStatusCheck(deps: StatusCheckDeps): {run(reason: StatusCheckReason): Promise<void>} {
  let running: Promise<void> | null = null;

  const once = async (reason: StatusCheckReason): Promise<void> => {
    const vault = deps.vault();
    if (vault === null) return;
    const due = vault.cards.filter((c) => cardStatusState(c, deps.refresh.now()) === 'expired');
    if (due.length === 0) {
      deps.setState({checking: false, failed: []});
      return;
    }
    deps.log(`[status] ${reason}: checking ${due.map((c) => c.type).join(', ')}`);
    deps.setState(reason === 'import' ? {checking: true, failed: [], quiet: true} : {checking: true, failed: []});
    const outcome = await refreshExpiredCards(deps.refresh, vault);
    let deleted: string[] = [];
    const current = deps.vault();
    if (current !== null && (outcome.refreshed.length > 0 || outcome.revoked.length > 0)) {
      const applied = applyRefresh(current, outcome);
      try {
        await deps.save(applied.vault);
        deleted = applied.deleted;
      } catch (err) {
        const e = toAppError(err, 'E5001');
        deps.log(`[status] saving the checked cards failed: ${e.detail}`);
        deps.setState({checking: false, failed: outcome.failed.map((f) => f.type), result: 'failed'});
        deps.showError(e.code, e.detail);
        return;
      }
    }
    const result = deleted.length > 0 ? 'revoked' : outcome.failed.length > 0 ? 'failed' : 'valid';
    deps.setState({checking: false, failed: outcome.failed.map((f) => f.type), result});
    if (deleted.length > 0) {
      const statuses = outcome.revoked.filter((r) => deleted.includes(r.type)).map((r) => `${r.type}: ${r.statuses.join(', ')}`);
      deps.showError('E2006', `credential status: ${statuses.join('; ')}; deleted`);
    }
  };

  // A trigger during a check (an import that just stored a new card, say)
  // runs one more check after it, which skips every card already current.
  let again: StatusCheckReason | null = null;
  const start = (reason: StatusCheckReason): Promise<void> => {
    running = once(reason)
      .catch((err) => {
        deps.log(`[status] check failed: ${err instanceof Error ? err.message : String(err)}`);
        deps.setState({checking: false, failed: [], result: 'failed'});
      })
      .then(() => {
        const next = again;
        again = null;
        running = null;
        if (next !== null) return start(next);
      });
    return running;
  };

  return {
    run(reason) {
      if (running) {
        again = reason;
        return running;
      }
      return start(reason);
    },
  };
}
