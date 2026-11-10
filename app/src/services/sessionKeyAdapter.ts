/**
 * The native session key (native/kproof-native): RSA-2048, in memory, the
 * private half never handed to JavaScript.
 */
import {NativeModules} from 'react-native';
import {decodeBase64, encodeBase64} from '../domain/bytes';
import type {SessionKeyPort} from './idImport';

interface NativeSessionKey {
  generate(): Promise<{handle: string; publicKey: string}>;
  unwrap(handle: string, block: string): Promise<string>;
  discard(handle: string): Promise<void>;
}

function native(): NativeSessionKey {
  const m = NativeModules.KProofSessionKey as NativeSessionKey | undefined;
  if (!m) throw new Error('the KProofSessionKey native module is not linked into this build');
  return m;
}

export const sessionKey: SessionKeyPort = {
  async generate() {
    const {handle, publicKey} = await native().generate();
    const spki = decodeBase64(publicKey);
    if (spki === null) throw new Error('the native key module returned a public key that is not base64');
    return {handle, publicKeySpki: spki};
  },
  async unwrap(handle, rsaBlock) {
    const out = decodeBase64(await native().unwrap(handle, encodeBase64(rsaBlock)));
    if (out === null) throw new Error('the native key module returned something that is not base64');
    return out;
  },
  async discard(handle) {
    await native().discard(handle);
  },
};
