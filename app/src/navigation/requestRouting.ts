import type {RootStackParamList} from './types';

/**
 * Screens a waiting proof request does not pull the person away from.
 *
 * The request screen comes forward whenever a request is waiting and the
 * person is elsewhere, re-checked on every navigation. Each screen here is one
 * the person is on BECAUSE of the request, or one that must not be left in the
 * middle:
 * - Request, Proving, Done: the request itself.
 * - Scan: replaces itself with the request (ScanScreen).
 * - IdentityVerification: keeps its page and a bank app round trip until it ends.
 * - AddId: opened from the request to import another ID; it leaves for the
 *   tabs when the import ends, and the request comes back then. Without it the
 *   import screen showed for a moment and the request took over again.
 */
const HOLDS_REQUEST: ReadonlySet<keyof RootStackParamList> = new Set<keyof RootStackParamList>([
  'Request',
  'Proving',
  'Done',
  'Scan',
  'IdentityVerification',
  'AddId',
]);

/** Whether a waiting request should be brought forward over this screen. */
export function requestTakesOver(route: string | undefined): boolean {
  return route === undefined || !HOLDS_REQUEST.has(route as keyof RootStackParamList);
}
