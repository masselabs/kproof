/**
 * One row per environment. Everything that differs by environment and decides
 * WHERE the app talks to lives here, and nowhere else.
 *
 * An unknown environment name throws. There is no default row.
 */
import {CARD_ORDER, cardType, type CardTypeKey} from './cardTypes';
import {CIRCUITS_SOURCE, type CircuitsSource} from './circuits';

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
  /** The repository and commit the circuit files are read from (config/circuits.ts). */
  circuits: CircuitsSource;
  /**
   * The demo site for this environment's relay, linked from the home screen;
   * null when the environment has none, and then no link is shown.
   */
  demoUrl: string | null;
  /** How a mobile ID is imported in this environment. */
  idImport: IdImportRow;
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
}

/** The test build of the mobile ID app, which the development signing identity is registered for. */
const TEST_ID_APP = {
  // The wallet app chooses among installed production apps, so the test build is opened directly.
  android: {idAppScheme: 'mobileid', idAppPackage: 'kr.go.mobileid.tbe', walletScheme: null, walletPackage: null},
  ios: {idAppScheme: 'tMobileID'},
} as const;

/**
 * The service codes registered for the development signing identity, which the
 * staging server signs with (its SP_VERIFIER_SERVICES must list each one).
 */
const TEST_SERVICES = {
  comrc_v1_5: 'kproof.1',
} as const satisfies Partial<Record<CardTypeKey, string>>;

export const RELAY_CALLBACK_PATH = '/api/v1/proof/callback';

export const ENV = {
  development: {
    // A kproof-server started locally (kproof-server/scripts/dev.sh), reached
    // from the iOS simulator through the host's loopback. Plain http only here.
    relays: [
      {protocol: 'http:', host: 'localhost', port: '8080'},
      {protocol: 'https:', host: 'stg-api.koreanproof.com', port: ''},
    ],
    circuits: CIRCUITS_SOURCE,
    // The local relay has no demo site of its own.
    demoUrl: null,
    // The mobile ID side only answers the staging server's registered address.
    idImport: {serverOrigin: 'https://stg-api.koreanproof.com', services: TEST_SERVICES, ...TEST_ID_APP},
  },
  staging: {
    relays: [{protocol: 'https:', host: 'stg-api.koreanproof.com', port: ''}],
    circuits: CIRCUITS_SOURCE,
    demoUrl: 'https://stg-demo.koreanproof.com',
    idImport: {serverOrigin: 'https://stg-api.koreanproof.com', services: TEST_SERVICES, ...TEST_ID_APP},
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
