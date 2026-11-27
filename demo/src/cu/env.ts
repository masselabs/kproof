/**
 * Where the CU checkout sends its request and which network it verifies
 * against: the same relay and environment as the rest of the demo
 * (VITE_KPROOF_API_URL / VITE_KPROOF_ENV, see ../config.ts), passed in by the
 * page rather than chosen here.
 */
import type { CircuitId, Environment } from '@kproof/sdk';
import { verifierContract, type VerifierContract } from '../contract';

export interface CuEnv {
  /** Relay origin, e.g. https://stg-api.koreanproof.com. */
  apiUrl: string;
  /** SDK environment whose verifier contracts the answers are checked against. */
  environment: Environment;
}

/** The checkout asks one question: age 19 or over. */
export const CU_CIRCUIT: CircuitId = 'mdl_kr_age';
export const CU_AGE_THRESHOLD = 19;

/** The contract the checkout's on-chain verification asks, with its explorer page. */
export function cuVerifierContract(environment: Environment): VerifierContract {
  return verifierContract(environment, CU_CIRCUIT);
}
