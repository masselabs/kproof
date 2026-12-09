import {NETWORKS, SearchError, lookupNetwork, searchAddresses, searchAtDepth, type AddressFetch, type Depth, type Environment, type SearchItem, type SearchRefusal} from '@kproof/sdk';
import {AppError, type ErrorCode} from '../errors';

/**
 * The 증명 tab's address search: the build's own server (the relay's origin,
 * the same kproof-server), so the approval key stays there. Only what the
 * person types is sent; nothing from their ID.
 */
export interface PlaceSearchDeps {
  /** The build's environment name; the SDK throws for one it has no network row for. */
  environment: string;
  fetchImpl: AddressFetch;
}

export interface PlaceSearchPage {
  /** The word the server answered for (after the si/gun/gu retry, below). */
  word: string;
  total: number;
  items: SearchItem[];
}

/**
 * Why a search was refused -> the code the ErrorModal shows. The words for
 * these codes are the SDK's (SEARCH_REFUSAL_TEXT), the same the demo shows;
 * the ErrorModal reads them through refusalOfCode.
 */
export const REFUSAL_CODES: Readonly<Record<SearchRefusal, ErrorCode>> = {
  too_broad: 'E3005',
  too_many: 'E3006',
  keyword: 'E3007',
  rate_limited: 'E3008',
  failed: 'E3009',
};

const BY_CODE: Readonly<Partial<Record<ErrorCode, SearchRefusal>>> = Object.fromEntries(
  (Object.entries(REFUSAL_CODES) as [SearchRefusal, ErrorCode][]).map(([refusal, code]) => [code, refusal]),
);

/** The search refusal an error code stands for, or null for every other code. */
export function refusalOfCode(code: ErrorCode): SearchRefusal | null {
  return BY_CODE[code] ?? null;
}

function serverOrigin(environment: string): string {
  if (!Object.prototype.hasOwnProperty.call(NETWORKS, environment)) {
    throw new Error(`The SDK has no network for environment '${environment}'. Known: ${Object.keys(NETWORKS).join(', ')}.`);
  }
  return lookupNetwork(environment as Environment).relayUrl;
}

function asAppError(err: unknown): AppError {
  if (err instanceof SearchError) return new AppError(REFUSAL_CODES[err.refusal], err.message);
  return new AppError('E3009', err instanceof Error ? err.message : String(err));
}

/**
 * One page of results; at the si/gun/gu depth the SDK retries a name the
 * search will not take alone as its office. Every failure is an AppError
 * naming the code to show.
 */
export async function searchPlaces(deps: PlaceSearchDeps, q: string, depth: Depth, page = 1): Promise<PlaceSearchPage> {
  try {
    return await searchAtDepth(serverOrigin(deps.environment), q, depth, deps.fetchImpl, page);
  } catch (err) {
    throw asAppError(err);
  }
}

/** A page of an earlier search, by the word the server answered for. */
export async function searchPage(deps: PlaceSearchDeps, word: string, page: number): Promise<PlaceSearchPage> {
  try {
    const found = await searchAddresses(serverOrigin(deps.environment), word, deps.fetchImpl, page);
    return {word, ...found};
  } catch (err) {
    throw asAppError(err);
  }
}
