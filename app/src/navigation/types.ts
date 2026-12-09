import type {NavigatorScreenParams} from '@react-navigation/native';
import type {CardTypeKey} from '../config/cardTypes';
import type {ProofRequest} from '../domain/request';

export type TabParamList = {
  Home: undefined;
  Proofs: undefined;
  /** Never shown: its tab-bar button opens the root `Scan` screen. */
  ScanTab: undefined;
  History: undefined;
  Settings: undefined;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  /** With `replace`, that already-imported card type is offered again (re-import replaces the stored card). */
  AddId: {replace: CardTypeKey} | undefined;
  SettingsLanguage: undefined;
  Demo: undefined;
  Scan: undefined;
  Request: undefined;
  /**
   * Phone identity verification. With `proveWith`, it was opened by approving
   * request `requestId` and continues to proving with that card afterwards;
   * without, it returns to where it was opened from.
   */
  IdentityVerification: {proveWith: CardTypeKey; requestId: string} | undefined;
  Proving: {card: CardTypeKey};
  /** `request` is the one this screen shows, kept even after a newer request becomes pending. */
  Done: {card: CardTypeKey; provingMs: number; verifyMs: number; at: string; request: ProofRequest};
};
