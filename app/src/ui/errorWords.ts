/**
 * The title and body a person reads for an error code. An address-search
 * refusal says the SDK's words (SEARCH_REFUSAL_TEXT, the same the demo shows);
 * every other code its own words from the app's language files.
 */
import {SEARCH_REFUSAL_TEXT} from '@kproof/sdk';
import i18n from '../i18n';
import type {AppLanguage} from '../i18n/languages';
import type {ErrorCode} from '../errors';
import {refusalOfCode} from '../services/placeSearch';

// The key is built from a code; the typed t() only takes literal keys.
const tKey = i18n.t.bind(i18n) as unknown as (key: string) => string;

export function errorWords(code: ErrorCode, lang: AppLanguage): {title: string; body: string} {
  const refusal = refusalOfCode(code);
  if (refusal !== null) return SEARCH_REFUSAL_TEXT[lang][refusal];
  return {title: tKey(`errors.${code}.title`), body: tKey(`errors.${code}.body`)};
}
