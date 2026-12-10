/**
 * The real implementations behind every port, wired once.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import {AppState, InteractionManager, Platform} from 'react-native';
import {BUILD_ENV, currentEnv} from '../config/buildEnv';
import i18n from '../i18n';
import {createAnsweredStore, type KeyValueStore} from '../services/answeredStore';
import type {AnswerFlowDeps} from '../services/answerFlow';
import {removeLegacyDownloads} from '../services/circuitFiles';
import {circuitStorage} from '../services/fsAdapter';
import {keychain} from '../services/keychainAdapter';
import {moproAdapter} from '../services/moproAdapter';
import type {IdImportDeps} from '../services/idImport';
import {androidIdApp, iosIdApp} from '../services/idAppAdapter';
import {createAttestation} from '../services/appAttestation';
import {androidIntegrity, iosIntegrity} from '../services/appAttestationAdapter';
import {sessionKey} from '../services/sessionKeyAdapter';
import type {RelayDeps} from '../services/relayAnswer';
import {openVault, withIdentity, writeVault, type Vault, type WriteReauth} from '../services/vault';
import {identityRow} from '../config/env';
import type {IdentityDeps} from '../services/identityVerification';
import {session} from '../state/session';
import type {StatusRefreshDeps} from '../services/statusRefresh';
import {createStatusCheck} from './statusCheck';

export const kv: KeyValueStore = {
  getItem: (k) => AsyncStorage.getItem(k),
  setItem: (k, v) => AsyncStorage.setItem(k, v),
};

const log = (message: string) => console.log(message);

/**
 * The mobile ID import's own log, also appended to a file in the app's
 * Documents folder in development and staging builds only. Those lines carry step names and claim
 * NAMES, never a value (idImport.test.ts asserts it), and on iPhone the JS
 * console reaches no log the Mac can read (app-dev.md), so the file is how a
 * real submission's shape is read: `xcrun devicectl device copy from --device
 * <udid> --domain-type appDataContainer --domain-identifier
 * com.masselabs.kproof --source Documents/import-diagnostics.log --destination
 * <dir>`. A failed append is ignored: it must never stop an import.
 */
const IMPORT_LOG_FILE = `${RNFS.DocumentDirectoryPath}/import-diagnostics.log`;
/** The builds that write it; any other environment (production, once it exists) does not. */
const DIAGNOSTIC_ENVS: ReadonlySet<string> = new Set(['development', 'staging']);
const importLog = (message: string) => {
  log(message);
  if (!DIAGNOSTIC_ENVS.has(BUILD_ENV)) return;
  RNFS.appendFile(IMPORT_LOG_FILE, `${new Date().toISOString()} ${message}\n`, 'utf8').catch(() => undefined);
};

export const answered = createAnsweredStore(kv, () => Date.now());

/** The status statement calls (services/statusRefresh.ts): this build's import server, the card's credential ids only. */
const statusRefreshDeps: StatusRefreshDeps = {
  fetch: (...a) => fetch(...a),
  serverOrigin: currentEnv().idImport.serverOrigin,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  log,
};

/** Android's vault key needs a recent fingerprint / passcode check to write (services/vault.ts). */
export function writeReauth(): WriteReauth {
  return Platform.OS === 'android' ? {prompt: {title: i18n.t('lock.savePrompt'), cancel: i18n.t('lock.cancel')}} : null;
}

/** Writes the vault; the in-memory copy follows when unlocked (a locked app holds no cards in memory). */
async function saveVault(next: Vault): Promise<void> {
  await writeVault(keychain, next, writeReauth());
  const now = session.get();
  if (!now.lock.locked && now.vault !== null) session.setVault(next);
}

export const relayDeps: RelayDeps = {fetch: (...a) => fetch(...a), answered, log};

export const answerFlowDeps: AnswerFlowDeps = {
  relay: relayDeps,
  openVault: () => openVault(keychain, {title: i18n.t('lock.proofPrompt'), cancel: i18n.t('lock.cancel')}),
  circuitFiles: circuitStorage,
  prover: moproAdapter,
  history: kv,
  now: () => new Date(),
  yieldFrame: () =>
    new Promise((resolve) => {
      InteractionManager.runAfterInteractions(() => setTimeout(resolve, 50));
    }),
  log,
  importOrigin: currentEnv().idImport.serverOrigin,
  identityOrigin: identityRow(currentEnv()).serverOrigin,
  statusRefresh: statusRefreshDeps,
  saveVault,
};

/**
 * The cards' status statements, refreshed when missing or expired: after the
 * unlock, on coming to the foreground, when a link opens the app (App.tsx,
 * deepLinks.ts), and from the home screen's retry.
 */
export const statusCheck = createStatusCheck({
  refresh: statusRefreshDeps,
  vault: () => {
    const now = session.get();
    return now.lock.locked ? null : now.vault;
  },
  save: saveVault,
  setState: (state) => session.setStatusCheck(state),
  showError: (code, detail) => session.showError(code, detail),
  log,
});

/**
 * Launch-time removal of the circuit files earlier versions downloaded
 * (services/circuitFiles.ts removeLegacyDownloads). Nothing waits on it and
 * no proof needs it: a failure only leaves the old files on disk, it is
 * logged, and the next launch tries again.
 */
export function removeOldCircuitDownloads(): void {
  removeLegacyDownloads(circuitStorage, log).catch((err) => log(`[circuits] removing old downloaded circuit files failed; next launch retries: ${String(err)}`));
}

function platform(): 'ios' | 'android' {
  switch (Platform.OS) {
    case 'ios':
      return 'ios';
    case 'android':
      return 'android';
    default:
      throw new Error(`KProof runs on iOS and Android, not '${Platform.OS}'`);
  }
}

export function idImportDeps(): IdImportDeps {
  const row = currentEnv().idImport;
  const os = platform();
  return {
    row,
    fetch: (...a) => fetch(...a),
    sessionKey,
    idApp: os === 'ios' ? iosIdApp(row.ios) : androidIdApp(row.android),
    attestation: createAttestation({
      platform: os,
      serverOrigin: row.serverOrigin,
      ios: iosIntegrity,
      android: androidIntegrity,
      storage: {
        getItem: (k) => AsyncStorage.getItem(k),
        setItem: (k, v) => AsyncStorage.setItem(k, v),
        removeItem: (k) => AsyncStorage.removeItem(k),
      },
      log,
    }),
    now: () => Date.now(),
    log: importLog,
    whenActive: (signal) =>
      new Promise<void>((resolve) => {
        if (AppState.currentState === 'active') return resolve();
        const done = () => {
          sub.remove();
          signal.removeEventListener('abort', done);
          resolve();
        };
        const sub = AppState.addEventListener('change', (next) => {
          if (next === 'active') done();
        });
        // A cancelled import is reported by the caller's own check.
        signal.addEventListener('abort', done);
      }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/**
 * Phone identity verification. The statement is written into the vault the
 * person has unlocked: a bank app can take long enough for the app to lock,
 * and the write waits for the unlock rather than writing over a vault it has
 * not read.
 */
export function identityDeps(): IdentityDeps {
  return {
    row: identityRow(currentEnv()),
    fetch: (...a) => fetch(...a),
    now: () => Date.now(),
    save: async (record) => {
      const current = await session.whenUnlocked();
      const next = withIdentity(current, record);
      await writeVault(keychain, next, writeReauth());
      session.setVault(next);
    },
    log,
  };
}
