/**
 * Opens the mobile ID app and waits for its answer.
 *
 * Android: an activity result (native/kproof-native IdAppModule).
 * iOS: a URL scheme round trip; the app answers through `kproof://verify`.
 */
import {Linking, NativeModules} from 'react-native';
import type {IdImportRow} from '../config/env';
import type {IdAppPort} from './idImport';
import {waitForIdAppReturn} from './idAppReturn';
import {androidOutcome, iosIdAppUrl} from './idAppLinks';

interface NativeIdApp {
  launch(m200: string, idAppScheme: string, idAppPackage: string, walletScheme: string, walletPackage: string): Promise<{resultCode: number; success: boolean | null; data: string | null}>;
}

export function androidIdApp(row: IdImportRow['android']): IdAppPort {
  return {
    async launch(m200) {
      const native = NativeModules.KProofIdApp as NativeIdApp | undefined;
      if (!native) return {kind: 'unavailable', detail: 'the KProofIdApp native module is not linked into this build'};
      let r: {resultCode: number; success: boolean | null; data: string | null};
      try {
        r = await native.launch(m200, row.idAppScheme, row.idAppPackage, row.walletScheme ?? '', row.walletPackage ?? '');
      } catch (err) {
        const code = (err as {code?: unknown}).code;
        return {kind: 'unavailable', detail: `the mobile ID app could not be opened (${String(code)})`};
      }
      return androidOutcome(r);
    },
  };
}

export function iosIdApp(row: IdImportRow['ios']): IdAppPort {
  return {
    async launch(m200, signal) {
      if (!(await Linking.canOpenURL(`${row.idAppScheme}://`))) {
        return {kind: 'unavailable', detail: `nothing on this phone opens ${row.idAppScheme}:// links`};
      }
      // Our own controller, so a failed open stops the wait as well.
      const local = new AbortController();
      const onAbort = () => local.abort();
      signal.addEventListener('abort', onAbort);
      const answer = waitForIdAppReturn(local.signal);
      answer.catch(() => undefined);
      try {
        try {
          await Linking.openURL(iosIdAppUrl(row, m200));
        } catch (err) {
          local.abort();
          return {kind: 'unavailable', detail: `opening ${row.idAppScheme}:// failed (${err instanceof Error ? err.message : String(err)})`};
        }
        const r = await answer;
        return {kind: 'returned', success: r.success, data: r.data};
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    },
  };
}
