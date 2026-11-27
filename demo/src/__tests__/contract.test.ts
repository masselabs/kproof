import { describe, expect, it } from 'vitest';
import { CIRCUITS, NETWORKS, type CircuitId } from '@kproof/sdk';
import { EXPLORERS, explorerFor, verifierContract } from '../contract';

describe('verifierContract', () => {
  it.each(Object.keys(CIRCUITS) as CircuitId[])('%s: name, chain and address are the SDK row, linked on the GIWA explorer', (id) => {
    const address = NETWORKS.staging.verifiers[id];
    expect(verifierContract('staging', id)).toEqual({
      chainName: NETWORKS.staging.name,
      chainId: NETWORKS.staging.chainId,
      address,
      url: `https://sepolia-explorer.giwa.io/address/${address}?tab=contract`,
    });
  });

  it('refuses an unknown environment and an unknown circuit by name', () => {
    expect(() => verifierContract('production' as never, 'mdl_kr_age')).toThrow(/Unknown KProof environment 'production'/);
    for (const id of ['coinbase_attestation', 'toString', '__proto__']) {
      expect(() => verifierContract('staging', id as never)).toThrow(/Unknown circuit/);
    }
  });
});

describe('explorerFor', () => {
  it('has a row for the chain of every SDK environment', () => {
    for (const network of Object.values(NETWORKS)) expect(explorerFor(network.chainId)).toBe(EXPLORERS[network.chainId]);
  });

  it.each([8453, 84532, 0, -1, Number.NaN])('a chain with no row (%s) is an error naming the known chains', (chainId) => {
    expect(() => explorerFor(chainId)).toThrow(`No block explorer for chain ${chainId}. Known: 91342.`);
  });

  it('does not take inherited keys for a row', () => {
    expect(() => explorerFor('toString' as never)).toThrow(/No block explorer for chain toString/);
  });
});
