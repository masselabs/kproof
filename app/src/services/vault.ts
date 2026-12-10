/**
 * The vault: every imported card, in ONE Keychain item (Android: Keystore,
 * AES-GCM) whose access control requires the person.
 *
 * - Biometrics enrolled: BIOMETRY_CURRENT_SET. Re-enrolling invalidates the
 *   item; the person imports again (E4003).
 * - No biometrics, device passcode set: DEVICE_PASSCODE.
 * - Neither: the app refuses to hold an ID (E4002).
 *
 * Reading the item IS the unlock: the OS shows the prompt, and nothing is
 * readable without it. One item keeps it to one prompt per unlock.
 */
import {parseSignatureRecord} from './issuerSignatureCheck';
import {AppError} from '../errors';
import {isCardTypeKey} from '../config/cardTypes';
import type {StoredCard} from './importCard';
import {IdentityStatementError, ORIGIN_RE, parseIdentityRecord, type IdentityRecord} from '../domain/identityStatement';
import {isVcIdList} from './credentialStatus';
import {parseCardStatusStatement, StatusStatementError} from '../domain/statusStatement';
import {parseSignedClaims} from '../domain/signedEntry';

export const VAULT_SERVICE = 'com.masselabs.kproof.vault';
const VAULT_USER = 'kproof';

export interface Vault {
  v: 1;
  cards: StoredCard[];
  /**
   * The phone identity verification (signed statement + signature), kept in
   * the same item as the cards so it has the same protection and is read with
   * the same prompt. Absent when the person has none.
   */
  identity?: IdentityRecord;
}

export const EMPTY_VAULT: Vault = {v: 1, cards: []};

export type DeviceSecurity = {kind: 'biometry'; biometry: string} | {kind: 'passcode'} | {kind: 'none'};

/** The parts of react-native-keychain the vault uses, injected for tests. */
export interface KeychainPort {
  getSupportedBiometryType(): Promise<string | null>;
  isPasscodeAuthAvailable(): Promise<boolean>;
  hasGenericPassword(options: {service: string}): Promise<boolean>;
  getGenericPassword(options: {
    service: string;
    authenticationPrompt: {title: string; cancel: string};
  }): Promise<false | {password: string}>;
  setGenericPassword(
    username: string,
    password: string,
    options: {
      service: string;
      accessControl: 'BiometryCurrentSet' | 'DevicePasscode';
      /** Android: the prompt shown when the write needs a fresh check. */
      authenticationPrompt?: {title: string; cancel: string};
    },
  ): Promise<false | object>;
  resetGenericPassword(options: {service: string}): Promise<boolean>;
}

export async function deviceSecurity(kc: KeychainPort): Promise<DeviceSecurity> {
  const biometry = await kc.getSupportedBiometryType();
  if (biometry) return {kind: 'biometry', biometry};
  if (await kc.isPasscodeAuthAvailable()) return {kind: 'passcode'};
  return {kind: 'none'};
}

function accessControlFor(security: DeviceSecurity): 'BiometryCurrentSet' | 'DevicePasscode' {
  switch (security.kind) {
    case 'biometry':
      return 'BiometryCurrentSet';
    case 'passcode':
      return 'DevicePasscode';
    case 'none':
      throw new AppError('E4002', 'no biometrics and no device passcode');
  }
}

export function parseVault(text: string): Vault {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new AppError('E4003', 'the vault is not JSON');
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new AppError('E4003', 'the vault is not an object');
  }
  const obj = json as Record<string, unknown>;
  if (obj.v !== 1) throw new AppError('E4003', `unknown vault version '${String(obj.v)}'`);
  if (!Array.isArray(obj.cards)) throw new AppError('E4003', 'the vault has no card list');
  const seen = new Set<string>();
  const cards: StoredCard[] = obj.cards.map((c, i) => {
    if (typeof c !== 'object' || c === null) throw new AppError('E4003', `card ${i} is not an object`);
    const card = c as Record<string, unknown>;
    if (!isCardTypeKey(card.type)) throw new AppError('E4003', `card ${i} has unknown type '${String(card.type)}'`);
    if (seen.has(card.type)) throw new AppError('E4003', `card type ${card.type} appears twice`);
    seen.add(card.type);
    if (typeof card.importedAt !== 'string') throw new AppError('E4003', `card ${i} has no import time`);
    const fields = card.fields;
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
      throw new AppError('E4003', `card ${i} has no fields`);
    }
    for (const [k, v] of Object.entries(fields)) {
      if (typeof v !== 'string') throw new AppError('E4003', `card ${i} field ${k} is not text`);
    }
    // Cards from the direct import carry no `ci`; older ones do.
    for (const k of ['name', 'birth']) {
      if (typeof (fields as Record<string, unknown>)[k] !== 'string') {
        throw new AppError('E4003', `card ${i} is missing ${k}`);
      }
    }
    const parsed: StoredCard = {type: card.type, importedAt: card.importedAt, fields: fields as Record<string, string>};
    // A measurement kept for display only: one this build cannot read is left off, the card is kept.
    const signature = Object.prototype.hasOwnProperty.call(card, 'issuerSignature') ? parseSignatureRecord(card.issuerSignature) : null;
    if (signature !== null) parsed.issuerSignature = signature;
    // Signed entries this build cannot read are left off: the card is kept and must be imported again to prove.
    const signedClaims = Object.prototype.hasOwnProperty.call(card, 'signedClaims') ? parseSignedClaims(card.signedClaims) : null;
    if (signedClaims !== null) parsed.signedClaims = signedClaims;
    if (Object.prototype.hasOwnProperty.call(card, 'vcIds')) {
      if (!isVcIdList(card.vcIds)) throw new AppError('E4003', `card ${i} has malformed credential ids`);
      parsed.vcIds = [...card.vcIds];
    }
    // A status statement that does not fit the card is left off: the card is
    // kept and gets a new one at the next check (nothing proves without one).
    if (parsed.vcIds !== undefined && Object.prototype.hasOwnProperty.call(card, 'statusStatement')) {
      try {
        parsed.statusStatement = parseCardStatusStatement(card.statusStatement, parsed.vcIds);
      } catch (err) {
        if (!(err instanceof StatusStatementError)) throw err;
      }
    }
    if (!Object.prototype.hasOwnProperty.call(card, 'importedFrom')) return parsed;
    if (typeof card.importedFrom !== 'string' || !ORIGIN_RE.test(card.importedFrom)) {
      throw new AppError('E4003', `card ${i} has a malformed import origin`);
    }
    return {...parsed, importedFrom: card.importedFrom};
  });
  if (!Object.prototype.hasOwnProperty.call(obj, 'identity')) return {v: 1, cards};
  let identity: IdentityRecord;
  try {
    identity = parseIdentityRecord(obj.identity);
  } catch (err) {
    if (err instanceof IdentityStatementError) throw new AppError('E4003', `the stored identity verification is malformed: ${err.message}`);
    throw err;
  }
  return {v: 1, cards, identity};
}

/**
 * How a write is retried when the OS refuses it for want of a recent
 * fingerprint / passcode check. On Android the vault key allows writes only
 * within a few seconds of one (react-native-keychain's AES-GCM key: 5 s), and
 * some Keystore builds report the expired window as a plain failure
 * (INVALID_AUTHORIZATION_TIMEOUT on a Galaxy A23, 2026-12-10) instead of
 * asking. The retry reads the vault once through the prompt, which renews the
 * window, then writes again. iOS never needs it: null.
 */
export type WriteReauth = {prompt: {title: string; cancel: string}} | null;

export async function writeVault(kc: KeychainPort, vault: Vault, reauth: WriteReauth): Promise<void> {
  const security = await deviceSecurity(kc);
  const write = () =>
    kc.setGenericPassword(VAULT_USER, JSON.stringify(vault), {
      service: VAULT_SERVICE,
      accessControl: accessControlFor(security),
      ...(reauth === null ? {} : {authenticationPrompt: reauth.prompt}),
    });
  const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
  let result: false | object;
  try {
    result = await write();
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (reauth === null || !(await kc.hasGenericPassword({service: VAULT_SERVICE}))) {
      throw new AppError('E5001', `Keychain write failed: ${message(err)}`);
    }
    try {
      await kc.getGenericPassword({service: VAULT_SERVICE, authenticationPrompt: reauth.prompt});
    } catch (authErr) {
      throw new AppError('E4001', `authentication before saving did not complete: ${message(authErr)}`);
    }
    try {
      result = await write();
    } catch (again) {
      throw new AppError('E5001', `Keychain write failed after re-authentication: ${message(again)} (first: ${message(err)})`);
    }
  }
  if (result === false) throw new AppError('E5001', 'Keychain write returned false');
}

/**
 * Read the vault through the OS prompt. Creates an empty vault on first run.
 * A cancelled or failed prompt is E4001 and nothing is returned.
 */
export async function openVault(kc: KeychainPort, prompt: {title: string; cancel: string}): Promise<Vault> {
  const security = await deviceSecurity(kc);
  if (security.kind === 'none') throw new AppError('E4002', 'no biometrics and no device passcode');

  let exists: boolean;
  try {
    exists = await kc.hasGenericPassword({service: VAULT_SERVICE});
  } catch (err) {
    throw new AppError('E4003', `Keychain lookup failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!exists) await writeVault(kc, EMPTY_VAULT, null);
  let item: false | {password: string};
  try {
    item = await kc.getGenericPassword({service: VAULT_SERVICE, authenticationPrompt: prompt});
  } catch (err) {
    throw new AppError('E4001', `authentication did not complete: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (item === false) {
    // The item exists but cannot be read: on iOS, what a BIOMETRY_CURRENT_SET
    // item looks like after Face ID / Touch ID was re-enrolled.
    throw new AppError('E4003', 'the vault exists but could not be read');
  }
  return parseVault(item.password);
}

export async function resetVault(kc: KeychainPort): Promise<void> {
  await kc.resetGenericPassword({service: VAULT_SERVICE});
}

/** The vault with `cards`, keeping its identity verification. */
function withCards(vault: Vault, cards: StoredCard[]): Vault {
  return vault.identity === undefined ? {v: 1, cards} : {v: 1, cards, identity: vault.identity};
}

export function withCard(vault: Vault, card: StoredCard): Vault {
  return withCards(vault, [...vault.cards.filter((c) => c.type !== card.type), card]);
}

export function withoutCard(vault: Vault, type: string): Vault {
  return withCards(vault, vault.cards.filter((c) => c.type !== type));
}

/** The vault without its identity verification, keeping every card. */
export function withoutIdentity(vault: Vault): Vault {
  return {v: 1, cards: vault.cards};
}

/** The vault with this identity verification in place of any earlier one. */
export function withIdentity(vault: Vault, identity: IdentityRecord): Vault {
  return {v: 1, cards: vault.cards, identity};
}
