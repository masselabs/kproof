/**
 * The native app attestation module (native/kproof-native, `KProofAppIntegrity`):
 * iOS exposes isSupported / generateKey / attestKey / generateAssertion,
 * Android attestedKeyChain. The policy around them is appAttestation.ts.
 */
import {NativeModules} from 'react-native';
import type {AndroidIntegrityNative, IosIntegrityNative} from './appAttestation';

function native<T>(): T {
  const m = NativeModules.KProofAppIntegrity as T | undefined;
  if (!m) throw new Error('the KProofAppIntegrity native module is not linked into this build');
  return m;
}

export const iosIntegrity: IosIntegrityNative = {
  isSupported: () => native<IosIntegrityNative>().isSupported(),
  generateKey: () => native<IosIntegrityNative>().generateKey(),
  attestKey: (keyId, hash) => native<IosIntegrityNative>().attestKey(keyId, hash),
  generateAssertion: (keyId, hash) => native<IosIntegrityNative>().generateAssertion(keyId, hash),
};

export const androidIntegrity: AndroidIntegrityNative = {
  attestedKeyChain: (challenge) => native<AndroidIntegrityNative>().attestedKeyChain(challenge),
};
