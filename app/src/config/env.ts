/**
 * One row per environment. Everything that differs by environment and decides
 * WHERE the app talks to lives here, and nowhere else.
 *
 * An unknown environment name throws. There is no default row.
 */
import {CARD_ORDER, cardType, type CardTypeKey} from './cardTypes';
import type {CiSlotSource} from '../domain/ciSlot';

export interface RelayEndpoint {
  /** `https:` everywhere except a developer's local relay. */
  protocol: 'https:' | 'http:';
  /** Exact host name. Compared for equality, never by suffix. */
  host: string;
  /** Explicit port, or '' for the protocol's default. */
  port: string;
}

export interface EnvRow {
  /**
   * The relays whose callback this build answers. A request naming any other
   * callback is refused by host name; the callback path is fixed
   * (RELAY_CALLBACK_PATH).
   */
  relays: readonly RelayEndpoint[];
  /**
   * The demo site for this environment's relay, linked from the home screen;
   * null when the environment has none, and then no link is shown.
   */
  demoUrl: string | null;
  /** How a mobile ID is imported in this environment. */
  idImport: IdImportRow;
  /** Phone identity verification in this environment (services/identityVerification.ts). */
  identity: IdentityRow;
}

export interface IdentityRow {
  /**
   * The KProof server that opens a verification session, serves its page and
   * hands the signed statement back (`/identity/v1/*`). Compared exactly, so
   * the page the app opens must be on this origin.
   */
  serverOrigin: string;
}

export interface IdImportRow {
  /** The KProof server that signs the request and checks credential status (`/sp/v1/*`). */
  serverOrigin: string;
  /**
   * Card type -> the service code the server signs the request for. The mobile
   * ID app decides which ID to submit from the service code's registration
   * (one identity card type per code), so each card type needs its own code. A
   * card type absent here is not offered for import.
   */
  services: Readonly<Partial<Record<CardTypeKey, string>>>;
  /**
   * Android: the mobile ID app, and the wallet app that picks one when it is
   * installed (null: open the mobile ID app directly).
   */
  android: {idAppScheme: string; idAppPackage: string; walletScheme: string | null; walletPackage: string | null};
  /** iOS: the mobile ID app's URL scheme. */
  ios: {idAppScheme: string};
  /**
   * The materials the circuits' ci input may be made from here, in
   * domain/ciSlot.ts's order. `name_birth_test` belongs to test environments
   * only: it is computable from a name and a birth date.
   */
  ciSlotPrecedence: readonly CiSlotSource[];
}

/** The test build of the mobile ID app, which the development signing identity is registered for. */
const TEST_ID_APP = {
  // The wallet app chooses among installed production apps, so the test build is opened directly.
  android: {idAppScheme: 'mobileid', idAppPackage: 'kr.go.mobileid.tbe', walletScheme: null, walletPackage: null},
  ios: {idAppScheme: 'tMobileID'},
} as const;

/**
 * The government mobile ID app as released. KOMSCO's App2App guide v2.3
 * (sections 2.1 and 3.1) and SP server guide 4.2: Android package
 * kr.go.mobileid opened by mobileid://, iOS scheme MobileID. Both are already
 * declared in AndroidManifest.xml <queries> and Info.plist
 * LSApplicationQueriesSchemes.
 */
const RELEASED_ID_APP = {
  android: {idAppScheme: 'mobileid', idAppPackage: 'kr.go.mobileid', walletScheme: null, walletPackage: null},
  ios: {idAppScheme: 'MobileID'},
} as const;

/**
 * The service codes registered for the development signing identity, which the
 * staging server signs with (its SP_VERIFIER_SERVICES must list each one).
 */
const TEST_SERVICES = {
  // Read from the registry through the staging server (2026-11-25): kproof.1
  // requires the test driver licence credential, kproof.2 the resident card.
  comrc_v1_5: 'kproof.2',
  comdl_v1_5: 'kproof.1',
} as const satisfies Partial<Record<CardTypeKey, string>>;

/**
 * The test environments' ID cards carry neither a registration number nor CI,
 * so they prove from the name and birth date. A row for real users must not
 * list `name_birth_test`.
 */
const TEST_CI_SLOT: readonly CiSlotSource[] = ['name_birth_rrn', 'ci', 'name_birth_test'];

/**
 * The production signing identity is registered under the same service codes
 * (KOMSCO portal, 2026-12-08: kproof.1 driver licence, kproof.2 resident card).
 */
const PRODUCTION_SERVICES = {
  comrc_v1_5: 'kproof.2',
  comdl_v1_5: 'kproof.1',
} as const satisfies Partial<Record<CardTypeKey, string>>;

/** Real cards: the registration number, then CI. Never name + birth alone. */
const PRODUCTION_CI_SLOT: readonly CiSlotSource[] = ['name_birth_rrn', 'ci'];

export const RELAY_CALLBACK_PATH = '/api/v1/proof/callback';

export const ENV = {
  development: {
    // A kproof-server started locally (kproof-server/scripts/dev.sh), reached
    // from the iOS simulator through the host's loopback. Plain http only here.
    relays: [
      {protocol: 'http:', host: 'localhost', port: '8080'},
      {protocol: 'https:', host: 'stg-api.koreanproof.com', port: ''},
    ],
    // The local relay has no demo site of its own.
    demoUrl: null,
    // The mobile ID side only answers the staging server's registered address.
    idImport: {serverOrigin: 'https://stg-api.koreanproof.com', services: TEST_SERVICES, ...TEST_ID_APP, ciSlotPrecedence: TEST_CI_SLOT},
    // The verification page is served from a public https origin; the local server has none.
    identity: {serverOrigin: 'https://stg-api.koreanproof.com'},
  },
  staging: {
    relays: [{protocol: 'https:', host: 'stg-api.koreanproof.com', port: ''}],
    demoUrl: 'https://stg-demo.koreanproof.com',
    idImport: {serverOrigin: 'https://stg-api.koreanproof.com', services: TEST_SERVICES, ...TEST_ID_APP, ciSlotPrecedence: TEST_CI_SLOT},
    identity: {serverOrigin: 'https://stg-api.koreanproof.com'},
  },
  production: {
    relays: [{protocol: 'https:', host: 'api.koreanproof.com', port: ''}],
    // No production demo site.
    demoUrl: null,
    idImport: {serverOrigin: 'https://api.koreanproof.com', services: PRODUCTION_SERVICES, ...RELEASED_ID_APP, ciSlotPrecedence: PRODUCTION_CI_SLOT},
    identity: {serverOrigin: 'https://api.koreanproof.com'},
  },
} as const satisfies Record<string, EnvRow>;

export type EnvName = keyof typeof ENV;

export function isEnvName(name: unknown): name is EnvName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(ENV, name);
}

export function getEnv(name: unknown): EnvRow {
  if (!isEnvName(name)) {
    throw new Error(`Unknown environment '${String(name)}'. Known: ${Object.keys(ENV).join(', ')}.`);
  }
  return ENV[name];
}

/** The card types this environment can import, in display order. */
export function importableCards(row: IdImportRow): CardTypeKey[] {
  return CARD_ORDER.filter((key) => Object.prototype.hasOwnProperty.call(row.services, key));
}

/** The service code to request a card type with. An unknown or unmapped card type throws, naming it. */
export function serviceCodeFor(row: IdImportRow, key: unknown): string {
  cardType(key);
  const k = key as CardTypeKey;
  const code = Object.prototype.hasOwnProperty.call(row.services, k) ? row.services[k] : undefined;
  if (typeof code !== 'string' || code === '') {
    throw new Error(`No service code for card type '${k}'. Mapped: [${importableCards(row).join(', ')}].`);
  }
  return code;
}

/**
 * The row's phone identity verification block. A row without one (or with an
 * origin that is not a bare https origin) throws, naming what is wrong; there
 * is no other row to borrow it from.
 */
export function identityRow(row: unknown): IdentityRow {
  const identity =
    typeof row === 'object' && row !== null && Object.prototype.hasOwnProperty.call(row, 'identity')
      ? (row as {identity: unknown}).identity
      : undefined;
  if (typeof identity !== 'object' || identity === null) {
    throw new Error('This environment has no phone identity verification row (identity).');
  }
  const origin = Object.prototype.hasOwnProperty.call(identity, 'serverOrigin') ? (identity as {serverOrigin: unknown}).serverOrigin : undefined;
  if (typeof origin !== 'string' || !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/.test(origin)) {
    throw new Error(`identity.serverOrigin '${String(origin)}' is not an https origin.`);
  }
  return {serverOrigin: origin};
}
