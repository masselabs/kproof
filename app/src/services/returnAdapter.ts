/**
 * The real ports for returnToRequester: React Native's Linking, the Android
 * KProofAppSwitcher module (native/kproof-native), and the session's notice.
 */
import {Linking, NativeModules, Platform} from 'react-native';
import {session} from '../state/session';
import type {ReturnDeps} from './returnToRequester';

export const returnDeps: ReturnDeps = {
  openURL: (url) => Linking.openURL(url),
  moveTaskToBack: async () => {
    if (Platform.OS !== 'android') return false;
    const module = NativeModules.KProofAppSwitcher as {moveTaskToBack?: () => Promise<boolean>} | undefined;
    // A JS bundle on a native build that predates the module: tell the person instead.
    if (typeof module?.moveTaskToBack !== 'function') return false;
    return (await module.moveTaskToBack()) === true;
  },
  showNotice: (kind) => session.showReturnNotice(kind),
  log: (message) => console.log(message),
};
