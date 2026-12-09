import {ENV, getEnv, identityRow, importableCards, serviceCodeFor} from '../env';
import {isCardTypeKey} from '../cardTypes';
import {CIRCUIT_IDS, isCircuitId} from '../circuits';
import {SYMBOL_COLOR, WORDMARK_COLOR} from '../../ui/brandMarks';
import ko from '../../i18n/locales/ko.json';
import {ERROR_CODES} from '../../errors';
import {SEARCH_REFUSAL_TEXT} from '@kproof/sdk';
import {refusalOfCode} from '../../services/placeSearch';
import {checkPrecedence} from '../../domain/ciSlot';

// Node built-ins, typed locally so node's types do not leak into app code.
declare const __dirname: string;
declare function require(id: 'fs'): {readFileSync(path: string, encoding: 'utf8'): string};
declare function require(id: 'path'): {join(...parts: string[]): string};
const fs = require('fs');
const path = require('path');

describe('environment table', () => {
  test('unknown environment names throw', () => {
    for (const name of ['prod', 'toString', '__proto__', '', undefined, 'STAGING', 'Production']) {
      expect(() => getEnv(name)).toThrow(/Unknown environment/);
    }
    expect(getEnv('staging').relays.map((r) => r.host)).toEqual(['stg-api.koreanproof.com']);
    expect(getEnv('production').relays.map((r) => r.host)).toEqual(['api.koreanproof.com']);
  });

  test('production talks only to the production server and opens the released mobile ID app, never the test build', () => {
    const row = getEnv('production');
    expect(row.relays).toEqual([{protocol: 'https:', host: 'api.koreanproof.com', port: ''}]);
    expect(row.idImport.serverOrigin).toBe('https://api.koreanproof.com');
    expect(identityRow(row).serverOrigin).toBe('https://api.koreanproof.com');
    expect(row.idImport.android).toEqual({idAppScheme: 'mobileid', idAppPackage: 'kr.go.mobileid', walletScheme: null, walletPackage: null});
    expect(row.idImport.ios).toEqual({idAppScheme: 'MobileID'});
    expect(row.demoUrl).toBe('https://demo.koreanproof.com');
    // No production row may reach a staging host or the test build of the ID app.
    expect(JSON.stringify(row)).not.toMatch(/stg-|\.tbe|tMobileID|localhost/);
  });

  test('the ID app identifiers each row opens are declared for the OS to allow (Android queries, iOS query schemes)', () => {
    const manifest = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    const plist = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'ios', 'KProof', 'Info.plist'), 'utf8');
    for (const [name, row] of Object.entries(ENV)) {
      expect([name, manifest.includes(`<package android:name="${row.idImport.android.idAppPackage}" />`)]).toEqual([name, true]);
      expect([name, plist.includes(`<string>${row.idImport.ios.idAppScheme}</string>`)]).toEqual([name, true]);
    }
  });

  test('only the development row allows plain http', () => {
    for (const [name, row] of Object.entries(ENV)) {
      for (const r of row.relays) {
        if (r.protocol === 'http:') expect([name, r.host]).toEqual(['development', 'localhost']);
      }
    }
  });

  test('the demo site: staging links its own, development and production have none, and every link is an https origin', () => {
    expect(getEnv('staging').demoUrl).toBe('https://stg-demo.koreanproof.com');
    expect(getEnv('development').demoUrl).toBeNull();
    expect(getEnv('production').demoUrl).toBe('https://demo.koreanproof.com');
    for (const row of Object.values(ENV)) {
      if (row.demoUrl === null) continue;
      expect(row.demoUrl).toMatch(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
  });

  test('every row has a phone identity verification origin, on https', () => {
    for (const row of Object.values(ENV)) expect(identityRow(row).serverOrigin).toMatch(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    expect(getEnv('staging').identity.serverOrigin).toBe('https://stg-api.koreanproof.com');
  });

  test('circuit ids are the canonical three', () => {
    expect(CIRCUIT_IDS).toEqual(['mdl_kr_ownership', 'mdl_kr_age', 'mdl_kr_region']);
    for (const bad of ['toString', '__proto__', 'mdl-kr-age']) expect(isCircuitId(bad)).toBe(false);
  });
});

describe('which materials the circuits\' ci input may come from', () => {
  test('every row lists a well-formed set', () => {
    for (const row of Object.values(ENV)) expect(() => checkPrecedence(row.idImport.ciSlotPrecedence)).not.toThrow();
  });

  test('the test rows (development, staging) accept name + birth, after the registration number and CI', () => {
    for (const name of ['development', 'staging'] as const) {
      expect(getEnv(name).idImport.ciSlotPrecedence).toEqual(['name_birth_rrn', 'ci', 'name_birth_test']);
    }
  });

  test('only the test rows accept name + birth: a new row must be added to this list on purpose', () => {
    const accepting = Object.entries(ENV)
      .filter(([, row]) => (row.idImport.ciSlotPrecedence as readonly string[]).includes('name_birth_test'))
      .map(([name]) => name)
      .sort();
    expect(accepting).toEqual(['development', 'staging']);
    expect(getEnv('production').idImport.ciSlotPrecedence).toEqual(['name_birth_rrn', 'ci']);
  });
});

describe('card type -> service code', () => {
  test('staging: the resident card (kproof.2) and the driver licence (kproof.1) have codes; the others are not importable', () => {
    const row = getEnv('staging').idImport;
    expect(row.services).toEqual({comrc_v1_5: 'kproof.2', comdl_v1_5: 'kproof.1'});
    expect(importableCards(row)).toEqual(['comrc_v1_5', 'comdl_v1_5']);
    expect(serviceCodeFor(row, 'comrc_v1_5')).toBe('kproof.2');
    expect(serviceCodeFor(row, 'comdl_v1_5')).toBe('kproof.1');
    for (const key of ['comnh_v1_5', 'comdc_v1_5', 'coresidence_v1_5']) {
      expect(() => serviceCodeFor(row, key)).toThrow(`No service code for card type '${key}'`);
    }
  });

  test('every row maps only known card types, to non-empty distinct codes', () => {
    for (const row of Object.values(ENV)) {
      const entries = Object.entries(row.idImport.services);
      for (const [key, code] of entries) {
        expect(isCardTypeKey(key)).toBe(true);
        expect(typeof code === 'string' && /^\S+$/.test(code)).toBe(true);
      }
      expect(new Set(entries.map(([, code]) => code)).size).toBe(entries.length);
    }
  });

  test('an unknown card type throws naming it', () => {
    const row = getEnv('staging').idImport;
    for (const key of ['passport', '', '__proto__', 'toString', undefined, null, 1]) {
      expect(() => serviceCodeFor(row, key)).toThrow(`Unknown card type '${String(key)}'`);
    }
  });

  test('importable cards keep the display order', () => {
    const row = {...getEnv('staging').idImport, services: {coresidence_v1_5: 'c', comrc_v1_5: 'a', comdl_v1_5: 'b'}};
    expect(importableCards(row)).toEqual(['comrc_v1_5', 'comdl_v1_5', 'coresidence_v1_5']);
  });
});

describe('copy and assets', () => {
  test('brand marks equal the files in assets/brand', () => {
    const dir = path.join(__dirname, '..', '..', '..', 'assets', 'brand');
    expect(WORDMARK_COLOR).toBe(fs.readFileSync(path.join(dir, 'wordmark-color.svg'), 'utf8').replace(/\n$/, ''));
    expect(SYMBOL_COLOR).toBe(fs.readFileSync(path.join(dir, 'symbol-color.svg'), 'utf8').replace(/\n$/, ''));
  });

  test('every error code has Korean text and the relay format', () => {
    for (const code of ERROR_CODES) {
      expect(code).toMatch(/^E\d{4}$/);
      // An address-search refusal's words are the SDK's; every other code's are in ko.json.
      const refusal = refusalOfCode(code);
      const title = refusal !== null ? SEARCH_REFUSAL_TEXT.ko[refusal].title : (ko.errors as Record<string, {title: string}>)[code]!.title;
      expect(title.length).toBeGreaterThan(0);
    }
  });
});

