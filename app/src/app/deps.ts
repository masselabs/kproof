/**
 * The real implementations behind every port, wired once.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {InteractionManager, Linking, Platform} from 'react-native';
import {currentEnv} from '../config/buildEnv';
import i18n from '../i18n';
import {createAnsweredStore, type KeyValueStore} from '../services/answeredStore';
import type {AnswerFlowDeps} from '../services/answerFlow';
import {removeLegacyDownloads} from '../services/circuitFiles';
import {circuitStorage} from '../services/fsAdapter';
import {keychain} from '../services/keychainAdapter';
import {moproAdapter} from '../services/moproAdapter';
import type {IdImportDeps} from '../services/idImport';
import type {RelayDeps} from '../services/relayAnswer';
import {openVault} from '../services/vault';

export const kv: KeyValueStore = {
  getItem: (k) => AsyncStorage.getItem(k),
  setItem: (k, v) => AsyncStorage.setItem(k, v),
};

const log = (message: string) => console.log(message);

export const answered = createAnsweredStore(kv, () => Date.now());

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
};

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
  return {
    baseUrl: currentEnv().idImportBaseUrl,
    fetch: (...a) => fetch(...a),
    platform: platform(),
    canOpenURL: (u) => Linking.canOpenURL(u),
    openURL: (u) => Linking.openURL(u),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log,
  };
}
