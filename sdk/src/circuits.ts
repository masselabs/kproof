/**
 * The Korea Mobile ID circuits KProof answers for, keyed by the canonical id
 * from each circuit's Nargo.toml. One table; an id not in it is refused by
 * name, never mapped to another circuit.
 *
 * Public inputs are a flat array of 32-byte words fixed by each circuit's ABI
 * (`circuits/mdl/kr-*` in this repository): every `[u8; 32]` is 32 words
 * of one byte each, every `u8`/`u32` is one word.
 */
export type CircuitId = 'mdl_kr_ownership' | 'mdl_kr_age' | 'mdl_kr_region';

export interface CircuitLayout {
  /** The circuit's directory under circuits/ (its compiled files are in <dir>/target). */
  dir: string;
  /**
   * SHA-256 of the circuit's verification key (`<dir>/target/vk/vk`), the key
   * every deployed verifier below embeds. Off-chain verification refuses any
   * other key.
   */
  vkSha256: string;
  /** Total number of public input words. */
  publicInputs: number;
  /** Word offsets of each named public input. */
  scope: number;
  nullifier: number;
  /** Circuit-specific fields after the nullifier. */
  extra: Readonly<Record<string, { offset: number; words: number }>>;
}

export const CIRCUITS: Readonly<Record<CircuitId, CircuitLayout>> = {
  mdl_kr_ownership: {
    dir: 'mdl/kr-ownership',
    vkSha256: '96a25113305df5350263b1a7772403e982678089c5ab4f4d1a1fc0f9c57da1d4',
    publicInputs: 97,
    scope: 0,
    nullifier: 32,
    extra: { discloseFlags: { offset: 64, words: 1 }, ownerCommit: { offset: 65, words: 32 } },
  },
  mdl_kr_age: {
    dir: 'mdl/kr-age',
    vkSha256: 'fdfef3d8adc6d03b509e397085f1cb7c9c76618da19395f635bfab8d7d8dd8a2',
    publicInputs: 66,
    scope: 0,
    nullifier: 32,
    extra: { ageThreshold: { offset: 64, words: 1 }, currentYear: { offset: 65, words: 1 } },
  },
  mdl_kr_region: {
    dir: 'mdl/kr-region',
    vkSha256: 'cc1aa0dba26618852c460618f219fc818f52f21e65c522d8fa09a6f7d0cccefe',
    publicInputs: 96,
    scope: 0,
    nullifier: 32,
    extra: { regionCode: { offset: 64, words: 32 } },
  },
};

export function lookupCircuit(id: unknown): { id: CircuitId; layout: CircuitLayout } {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(CIRCUITS, id)) {
    throw new Error(`Unknown circuit '${String(id)}'. Known: ${Object.keys(CIRCUITS).join(', ')}.`);
  }
  return { id: id as CircuitId, layout: CIRCUITS[id as CircuitId] };
}

/**
 * Where each circuit's proofs are checked on chain, per KProof environment.
 * Addresses come from this repository's deployment records
 * (circuits/deployments/giwa-sepolia/, bb 6.0.0 verifiers, 2026-11-27); the
 * fixture proofs in `fixtures/` verify against them (circuits
 * `scripts/verify-onchain.sh`).
 *
 * Production uses its own relay and, for the open beta, the same GIWA Sepolia
 * verifiers as staging (decided 2026-12-08: the mainnet chain is chosen at the
 * full release, and this row changes then). An environment not listed here
 * throws.
 */
export interface Network {
  chainId: number;
  name: string;
  rpcUrl: string;
  /** The kproof-server relay origin for this environment. */
  relayUrl: string;
  verifiers: Readonly<Record<CircuitId, string>>;
}

export const NETWORKS = {
  staging: {
    chainId: 91342,
    name: 'GIWA Sepolia',
    rpcUrl: 'https://sepolia-rpc.giwa.io',
    relayUrl: 'https://stg-api.koreanproof.com',
    verifiers: {
      mdl_kr_ownership: '0x36b354b6d41a2f124d020588b561bbf621031d52',
      mdl_kr_age: '0x23cb4e2a90cc09f483d2b370bdcf662238846472',
      mdl_kr_region: '0x21d00ccdea20427ccd0b696d023da3cb426dfeff',
    },
  },
  production: {
    chainId: 91342,
    name: 'GIWA Sepolia',
    rpcUrl: 'https://sepolia-rpc.giwa.io',
    relayUrl: 'https://api.koreanproof.com',
    verifiers: {
      mdl_kr_ownership: '0x36b354b6d41a2f124d020588b561bbf621031d52',
      mdl_kr_age: '0x23cb4e2a90cc09f483d2b370bdcf662238846472',
      mdl_kr_region: '0x21d00ccdea20427ccd0b696d023da3cb426dfeff',
    },
  },
} as const satisfies Record<string, Network>;

export type Environment = keyof typeof NETWORKS;

export function lookupNetwork(environment: unknown): Network {
  if (typeof environment !== 'string' || !Object.prototype.hasOwnProperty.call(NETWORKS, environment)) {
    throw new Error(`Unknown KProof environment '${String(environment)}'. Known: ${Object.keys(NETWORKS).join(', ')}.`);
  }
  return NETWORKS[environment as Environment];
}
