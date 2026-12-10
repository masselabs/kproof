/**
 * The government signature check kept on a card (services/issuerSignatureCheck.ts),
 * as the lines the card detail shows. Claim TYPE names only; the record holds
 * no value.
 */
import type {TFunction} from 'i18next';
import type {ItemFailure} from '../domain/issuerSignature';
import type {IssuerSignatureRecord} from '../services/issuerSignatureCheck';

const CLAIM_WORDS = {
  name: 'home.signature.claim.name',
  birth: 'home.signature.claim.birth',
  address: 'home.signature.claim.address',
  dlphotoimage: 'home.signature.claim.dlphotoimage',
  ihidnum: 'home.signature.claim.ihidnum',
  sex: 'home.signature.claim.sex',
  dlno: 'home.signature.claim.dlno',
} as const;

const REASON_WORDS: Readonly<Record<ItemFailure, `home.signature.reason.${ItemFailure}`>> = {
  no_signature: 'home.signature.reason.no_signature',
  bad_signature: 'home.signature.reason.bad_signature',
  no_candidate: 'home.signature.reason.no_candidate',
  revoked_key: 'home.signature.reason.revoked_key',
  no_issuer: 'home.signature.reason.no_issuer',
  unknown_issuer: 'home.signature.reason.unknown_issuer',
  network: 'home.signature.reason.network',
  keys_unavailable: 'home.signature.reason.keys_unavailable',
};

/** A claim type's word; a type with no word is shown as its own name (a label: nothing is decided by it). */
function claimLabel(t: TFunction, type: string): string {
  return Object.prototype.hasOwnProperty.call(CLAIM_WORDS, type) ? t(CLAIM_WORDS[type as keyof typeof CLAIM_WORDS]) : type;
}

function itemLabel(t: TFunction, item: string): string {
  return item.split('+').map((type) => claimLabel(t, type)).join('·');
}

/** `t` is the screen's translator (useTranslation), so this stays plain logic. */
export function signatureLines(t: TFunction, record: IssuerSignatureRecord | undefined): string[] {
  if (record === undefined) return [];
  if (record.outcome === 'error') return [t('home.signature.uncheckedError')];
  const failed = record.items.filter((i) => !i.keyMatches);
  if (record.outcome === 'unchecked') {
    return [t(failed.some((i) => i.failure === 'network') ? 'home.signature.uncheckedNetwork' : 'home.signature.uncheckedServer')];
  }
  const lines: string[] = [];
  const ok = record.items.filter((i) => i.keyMatches);
  // The signed-text rule is named only when it is not the verifier library's own (`sdk`), so a real
  // ID that matched another rule shows which one (a label: nothing is decided by it).
  const rule = (c: string) => (c === 'sdk' ? '' : ` (${c})`);
  if (ok.length > 0) lines.push(t('home.signature.verified', {items: ok.map((i) => `${itemLabel(t, i.item)} ✓${rule(i.candidate)}`).join(', ')}));
  if (failed.length > 0) {
    const parts = failed.map((i) => `${itemLabel(t, i.item)} (${i.failure !== undefined ? t(REASON_WORDS[i.failure]) : '?'})`);
    lines.push(t('home.signature.failed', {items: parts.join(', ')}));
  }
  if (lines.length === 0) lines.push(t('home.signature.failed', {items: t('home.signature.noEntries')}));
  return lines;
}

/**
 * The issuer DIDs the signed entries named, each once, in the order first
 * seen. A public institution identifier, not personal data: shown in full so
 * it can be read off a card (`home.signature.issuerDid`).
 */
export function signatureIssuerDids(record: IssuerSignatureRecord | undefined): string[] {
  if (record === undefined) return [];
  const dids: string[] = [];
  for (const i of record.items) if (i.issuerDid !== null && !dids.includes(i.issuerDid)) dids.push(i.issuerDid);
  return dids;
}
