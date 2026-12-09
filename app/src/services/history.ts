/**
 * Proof history, on this phone only (AsyncStorage, plain text). Each record
 * says what was asked, of which card, by whom, and how it ended. No ID data.
 */
import type {KeyValueStore} from './answeredStore';
import type {CardTypeKey} from '../config/cardTypes';
import {currentInputs, type RequestInputs} from '../domain/request';

export type HistoryResult = 'sent' | 'declined' | 'failed' | 'expired';

export interface HistoryRecord {
  requestId: string;
  inputs: RequestInputs;
  dappName?: string;
  card?: CardTypeKey;
  result: HistoryResult;
  errorCode?: string;
  /** Milliseconds the prover took, for sent proofs. */
  provingMs?: number;
  at: string;
}

export const HISTORY_KEY = '@kproof:history';
export const HISTORY_MAX = 200;

/**
 * A record as the History screen shows it: `inputs` is null when an earlier
 * version wrote them in a shape this version does not read (currentInputs).
 * On 2026-12-09 such a record -- a region request from before the area list --
 * made the History screen throw and the app close, on opening the tab or
 * after declining a request.
 */
export type HistoryEntry = Omit<HistoryRecord, 'inputs'> & {inputs: RequestInputs | null};

async function readStored(kv: KeyValueStore): Promise<unknown[]> {
  const raw = await kv.getItem(HISTORY_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function readHistory(kv: KeyValueStore): Promise<HistoryEntry[]> {
  const stored = await readStored(kv);
  return stored
    .filter((r): r is HistoryRecord => typeof r === 'object' && r !== null && !Array.isArray(r))
    .map((r) => ({...r, inputs: currentInputs(r.inputs)}));
}

export async function addHistory(kv: KeyValueStore, record: HistoryRecord): Promise<void> {
  // Earlier records are kept exactly as they were written.
  const all = await readStored(kv);
  await kv.setItem(HISTORY_KEY, JSON.stringify([record, ...all].slice(0, HISTORY_MAX)));
}

export async function clearHistory(kv: KeyValueStore): Promise<void> {
  await kv.setItem(HISTORY_KEY, '[]');
}
