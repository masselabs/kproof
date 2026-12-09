/**
 * Every error code has a title and a body in both languages.
 *
 * Mirrors the ZKProofport app's test. The error sheet looks the code up in the
 * current language; a code with no words there would show i18next's English
 * fallback, or the bare key, at exactly the moment something went wrong.
 */
import en from '../i18n/locales/en.json';
import ko from '../i18n/locales/ko.json';
import {SEARCH_REFUSAL_TEXT} from '@kproof/sdk';
import {ERROR_CODES} from '../errors';
import {REFUSAL_CODES, refusalOfCode} from '../services/placeSearch';

// The address-search refusals take their words from the SDK (the demo shows
// the same); every other code from the app's own files.
const SDK_WORDED = new Set<string>(Object.values(REFUSAL_CODES));
const APP_WORDED = ERROR_CODES.filter((code) => !SDK_WORDED.has(code));

const LANGUAGES = {en: en.errors, ko: ko.errors} as Record<string, Record<string, {title?: string; body?: string}>>;

describe('the words a person reads when something fails', () => {
  it('read the registry (an empty list would pass everything below)', () => {
    expect(ERROR_CODES.length).toBeGreaterThan(20);
    expect(ERROR_CODES).toContain('E1001');
    expect(ERROR_CODES).toContain('E1008');
    expect(ERROR_CODES).toContain('E6008');
  });

  it.each(Object.keys(LANGUAGES))('%s has a title and a body for every code the app words', (language) => {
    const errors = LANGUAGES[language];
    const incomplete = APP_WORDED.filter((code) => !errors[code]?.title?.trim() || !errors[code]?.body?.trim());
    expect(incomplete).toEqual([]);
  });

  it('the search refusal codes are registered, have the SDK\'s words in both languages, and no copy in the app', () => {
    expect(SDK_WORDED.size).toBe(5);
    for (const code of SDK_WORDED) {
      expect(ERROR_CODES).toContain(code);
      const refusal = refusalOfCode(code as (typeof ERROR_CODES)[number])!;
      for (const lang of ['ko', 'en'] as const) {
        expect(SEARCH_REFUSAL_TEXT[lang][refusal].title.trim()).not.toBe('');
        expect(SEARCH_REFUSAL_TEXT[lang][refusal].body.trim()).not.toBe('');
      }
      expect(LANGUAGES.ko![code]).toBeUndefined();
      expect(LANGUAGES.en![code]).toBeUndefined();
    }
    expect(refusalOfCode('E1001')).toBeNull();
  });

  it('has no leftover words for a code the registry dropped', () => {
    const stale = Object.entries(LANGUAGES).flatMap(([language, errors]) =>
      Object.keys(errors)
        .filter((code) => !(ERROR_CODES as readonly string[]).includes(code))
        .map((code) => `${language}: ${code}`),
    );
    expect(stale).toEqual([]);
  });

  it('says something different in Korean than in English', () => {
    const untranslated = APP_WORDED.filter((code) => LANGUAGES.en![code]!.title === LANGUAGES.ko![code]!.title || LANGUAGES.en![code]!.body === LANGUAGES.ko![code]!.body);
    expect(untranslated).toEqual([]);
  });
});
