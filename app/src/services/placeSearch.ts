import {NETWORKS, SearchError, lookupNetwork, searchAddresses, type AddressFetch, type Depth, type Environment, type SearchItem} from '@kproof/sdk';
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

/** Why a search was refused -> the code the ErrorModal shows. */
const REFUSAL_CODES: Record<SearchError['refusal'], ErrorCode> = {
  too_broad: 'E3005',
  too_many: 'E3006',
  keyword: 'E3007',
  rate_limited: 'E3008',
  failed: 'E3009',
};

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
 * One page of results. At the si/gun/gu depth a name the search will not take
 * alone ("성남시") is retried as its office ("성남시청"), which always lies
 * inside it. Every failure is an AppError naming the code to show.
 */
export async function searchPlaces(deps: PlaceSearchDeps, q: string, depth: Depth, page = 1): Promise<PlaceSearchPage> {
  const origin = serverOrigin(deps.environment);
  const word = q.trim();
  try {
    const found = await searchAddresses(origin, word, deps.fetchImpl, page);
    return {word, ...found};
  } catch (err) {
    if (depth === 'sigungu' && err instanceof SearchError && err.refusal === 'too_broad' && /[시군구]$/.test(word)) {
      try {
        const retried = `${word}청`;
        const found = await searchAddresses(origin, retried, deps.fetchImpl, page);
        return {word: retried, ...found};
      } catch (again) {
        throw asAppError(again);
      }
    }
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
