/**
 * The verifier contract a circuit's proofs are checked against, and its page
 * on the chain's block explorer. Chain name, chain id and address come from
 * the SDK's network table; the only thing the demo adds is the explorer origin
 * per chain id, and a chain without one is an error rather than a missing link.
 */
import { lookupCircuit, lookupNetwork, type CircuitId, type Environment } from '@kproof/sdk';

/** Block explorers by chain id. */
export const EXPLORERS: Readonly<Record<number, string>> = {
  91342: 'https://sepolia-explorer.giwa.io',
};

export interface VerifierContract {
  /** The SDK's network name, e.g. "GIWA Sepolia". */
  chainName: string;
  chainId: number;
  address: string;
  /** The contract's page on the chain's explorer. */
  url: string;
}

export function explorerFor(chainId: number): string {
  if (!Object.prototype.hasOwnProperty.call(EXPLORERS, chainId)) {
    throw new Error(`No block explorer for chain ${chainId}. Known: ${Object.keys(EXPLORERS).join(', ')}.`);
  }
  return EXPLORERS[chainId]!;
}

export function verifierContract(environment: Environment, circuitId: CircuitId): VerifierContract {
  const network = lookupNetwork(environment);
  const { id } = lookupCircuit(circuitId);
  if (!Object.prototype.hasOwnProperty.call(network.verifiers, id)) {
    throw new Error(`No verifier for circuit '${id}' on ${network.name}. Known: ${Object.keys(network.verifiers).join(', ')}.`);
  }
  const address = network.verifiers[id];
  return {
    chainName: network.name,
    chainId: network.chainId,
    address,
    url: `${explorerFor(network.chainId)}/address/${address}?tab=contract`,
  };
}
