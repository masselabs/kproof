/**
 * The mobile ID card types KProof can hold. One table; an unknown key throws.
 *
 * Which credential becomes which card is decided in one place,
 * CREDENTIAL_TYPES in services/submission.ts, from the credential type code
 * the submission carries.
 */
export const CARD_TYPES = {
  comrc_v1_5: {color: '#0047A0'},
  comdl_v1_5: {color: '#161619'},
  comnh_v1_5: {color: '#CD2E3A'},
  comdc_v1_5: {color: '#3264DA'},
  coresidence_v1_5: {color: '#10204B'},
} as const;

export type CardTypeKey = keyof typeof CARD_TYPES;
export type CardType = (typeof CARD_TYPES)[CardTypeKey];

/** Display order in the wallet and the import list. */
export const CARD_ORDER: readonly CardTypeKey[] = ['comrc_v1_5', 'comdl_v1_5', 'comnh_v1_5', 'comdc_v1_5', 'coresidence_v1_5'];

export function isCardTypeKey(key: unknown): key is CardTypeKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(CARD_TYPES, key);
}

export function cardType(key: unknown): CardType {
  if (!isCardTypeKey(key)) {
    throw new Error(`Unknown card type '${String(key)}'. Known: ${Object.keys(CARD_TYPES).join(', ')}.`);
  }
  return CARD_TYPES[key];
}
