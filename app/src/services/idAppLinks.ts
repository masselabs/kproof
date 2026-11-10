/**
 * The pure parts of opening the mobile ID app (no React Native imports, so
 * they are unit-tested): the Android result mapping and the iOS link.
 */
import type {IdImportRow} from '../config/env';
import type {IdAppOutcome} from './idImport';

/** Android's activity result codes, and the mobile ID wallet's "no app connected" code (integration guide 2.2.4). */
const RESULT_OK = -1;
const RESULT_CANCELED = 0;
const RESULT_NO_APP = 404;

/** The client scheme the mobile ID app returns to (iOS). Same as the app's URL scheme in Info.plist. */
export const CLIENT_SCHEME = 'kproof';

export function androidOutcome(r: {resultCode: number; success: boolean | null; data: string | null}): IdAppOutcome {
  switch (r.resultCode) {
    case RESULT_OK:
      return {kind: 'returned', success: r.success === true, data: r.data};
    case RESULT_CANCELED:
      return {kind: 'cancelled'};
    case RESULT_NO_APP:
      return {kind: 'unavailable', detail: 'no mobile ID app is connected to the wallet app'};
    default:
      return {kind: 'unavailable', detail: `the mobile ID app answered result code ${r.resultCode}`};
  }
}

export function iosIdAppUrl(row: IdImportRow['ios'], m200: string): string {
  return `${row.idAppScheme}://verify?mode=indirect&data=${encodeURIComponent(m200)}&clientScheme=${CLIENT_SCHEME}`;
}

