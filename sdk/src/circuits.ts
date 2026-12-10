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
  /**
   * The name and birth-date nullifier (32 one-byte words): keccak over the
   * government-signed name and birth date, bound to the scope. Same person,
   * same scope, same value, across re-issued cards.
   */
  nullifier: number;
  /** The holder nullifier (32 one-byte words): keccak over the card holder's identifier, bound to the scope. */
  nullifierHolder: number;
  /** One word: the root of the accepted issuer-key tree the government signature was checked against. */
  issuerRoot: number;
  /** One word: the day the proof is for, the integer YYYYMMDD (Korea time). */
  validOn: number;
  /** One word: the hash of the status key that signed the credential's status statement. */
  statusKey: number;
  /** Circuit-specific fields. */
  extra: Readonly<Record<string, { offset: number; words: number }>>;
}

// Offsets: docs/issuer-signature-circuit-design.md section 5 (age v8, ownership
// v5, region v7). The fields that existed before keep their place; the new ones
// are appended.
export const CIRCUITS: Readonly<Record<CircuitId, CircuitLayout>> = {
  mdl_kr_ownership: {
    dir: 'mdl/kr-ownership',
    vkSha256: '9e0bf64ef7e8225818c6a1e8c96b9f55d44da329e122da802969f1689964ae34',
    publicInputs: 132,
    scope: 0,
    nullifier: 32,
    nullifierHolder: 97,
    issuerRoot: 129,
    validOn: 130,
    statusKey: 131,
    extra: { discloseFlags: { offset: 64, words: 1 }, ownerCommit: { offset: 65, words: 32 } },
  },
  mdl_kr_age: {
    dir: 'mdl/kr-age',
    vkSha256: 'bb8beb83f1a0bc6149e3a31222fd043713b616b0085223acb451dcd12383342d',
    publicInputs: 131,
    scope: 0,
    nullifier: 32,
    nullifierHolder: 96,
    issuerRoot: 128,
    validOn: 129,
    statusKey: 130,
    // keccak256 of the 16 condition slots (conditions.ts).
    extra: { conditionSet: { offset: 64, words: 32 } },
  },
  mdl_kr_region: {
    dir: 'mdl/kr-region',
    vkSha256: '40be0a59adf9970f1771227c9fa311b214b722655b65566d49bd0b8da31dec6f',
    publicInputs: 131,
    scope: 0,
    nullifier: 32,
    nullifierHolder: 96,
    issuerRoot: 128,
    validOn: 129,
    statusKey: 130,
    extra: { regionSet: { offset: 64, words: 32 } },
  },
};

export function lookupCircuit(id: unknown): { id: CircuitId; layout: CircuitLayout } {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(CIRCUITS, id)) {
    throw new Error(`Unknown circuit '${String(id)}'. Known: ${Object.keys(CIRCUITS).join(', ')}.`);
  }
  return { id: id as CircuitId, layout: CIRCUITS[id as CircuitId] };
}

/**
 * Where each circuit's proofs are checked on chain, and what each KProof
 * environment vouches for, per environment.
 *
 * Verifier addresses come from this repository's deployment records
 * (circuits/deployments/giwa-sepolia/: age v8, ownership v5, region v7,
 * deployed 2026-12-10, blocks 43528523-43528553); the fixture proofs in
 * `fixtures/` verify against them (circuits `scripts/verify-onchain.sh`).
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
  /**
   * The key this environment's server signs credential status statements
   * with, as `GET <relayUrl>/sp/v1/status-key` publishes it (`publicKey`,
   * uncompressed 04 ‖ x ‖ y), and its hash as the circuits commit to it
   * (statusKeyHash.ts). A proof whose status_key is not `hash` was not made
   * with this environment's statements.
   */
  statusKey: { readonly publicKey: string; readonly hash: string };
  /**
   * Accepted issuer-key tree roots, 0x + 64 lowercase hex, as
   * `GET <relayUrl>/sp/v1/issuer-tree` publishes them (`root`). Every root
   * this environment has published and still accepts; a proof against any
   * other root is refused.
   */
  issuerRoots: readonly string[];
}

/**
 * Each environment's accepted issuer-key tree roots, as its server publishes
 * them (`GET /sp/v1/issuer-tree`, 2026-12-10, server 2ad24ed). Staging: the
 * testbed resident card and driver's licence issuers. Production: the driver's
 * licence and resident card issuers. The earlier
 * production root, with the licence issuer alone, stays accepted for proofs
 * made before the resident card issuer was added.
 */
const STAGING_ISSUER_ROOT = '0x0d96e1ec647e1b5d332d02b07f41393c93c718010d0bfc4c3302de386db8707a';
const PRODUCTION_ISSUER_ROOT = '0x08d7a80a0a787a7bf715426f48e71aab8f34dd93c4dc4346b55d14006c1be2a8';
const PRODUCTION_ISSUER_ROOT_LICENCE_ONLY = '0x071b866be0e3678c626dcef112d08b1501b104cb44bb1ba8dd33ee870ba077e5';

export const NETWORKS = {
  staging: {
    chainId: 91342,
    name: 'GIWA Sepolia',
    rpcUrl: 'https://sepolia-rpc.giwa.io',
    relayUrl: 'https://stg-api.koreanproof.com',
    verifiers: {
      mdl_kr_ownership: '0x17ed7935981ee1aa78fd56f792fed5feed8b367a',
      mdl_kr_age: '0x706c638844b71704c6599d7a5451dfc444ade00f',
      mdl_kr_region: '0x75b568a3aad541e172312d0f2c24614a7055c9f6',
    },
    // GET https://stg-api.koreanproof.com/sp/v1/status-key, keyId uOFg-DAhe7YmB2WaOT2K2zNmTATGKvFsty9p-pEPPhA, read 2026-12-10.
    statusKey: {
      publicKey: '044c1bc1782b0712ec19c32c1de402d2074f57b9768c4c8b55d55e7f77f10874d52bc8d6f715de5824239684a565268e273adf503fff621ae9d12c74512b09e957',
      hash: '0x07a01aec7f2b3baf84674460d91118d60b37c1559eb247d7c7abd80d5bd73eae',
    },
    issuerRoots: [STAGING_ISSUER_ROOT],
  },
  production: {
    chainId: 91342,
    name: 'GIWA Sepolia',
    rpcUrl: 'https://sepolia-rpc.giwa.io',
    relayUrl: 'https://api.koreanproof.com',
    verifiers: {
      mdl_kr_ownership: '0x17ed7935981ee1aa78fd56f792fed5feed8b367a',
      mdl_kr_age: '0x706c638844b71704c6599d7a5451dfc444ade00f',
      mdl_kr_region: '0x75b568a3aad541e172312d0f2c24614a7055c9f6',
    },
    // GET https://api.koreanproof.com/sp/v1/status-key, keyId 8s-e8JWI8z6xbYlDqOlEzUGri_IRA4jFgafF4QJ9q0w, read 2026-12-10.
    statusKey: {
      publicKey: '04bfff664386b87fa19369000cada20f3ad3726ce005742338db899f813c7a9af35c92bbf094f0ae60c2a221509559d377bafc3a154147eb3fc9191d804513d9cf',
      hash: '0x063821b0472a87b21092c616d8727ae1dfce6731cec4de2fb0bc63565c7e7528',
    },
    issuerRoots: [PRODUCTION_ISSUER_ROOT, PRODUCTION_ISSUER_ROOT_LICENCE_ONLY],
  },
} as const satisfies Record<string, Network>;

export type Environment = keyof typeof NETWORKS;

export function lookupNetwork(environment: unknown): Network {
  if (typeof environment !== 'string' || !Object.prototype.hasOwnProperty.call(NETWORKS, environment)) {
    throw new Error(`Unknown KProof environment '${String(environment)}'. Known: ${Object.keys(NETWORKS).join(', ')}.`);
  }
  return NETWORKS[environment as Environment];
}

/** A one-word public input as 0x + 64 lowercase hex. */
function normalizeWord(word: string): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(word)) throw new Error(`'${word}' is not a 32-byte hex word`);
  return word.toLowerCase();
}

/**
 * The issuer root `root` if `network` (the row of `environment`) accepts it;
 * throws naming the root and the environment otherwise. Never maps an unknown
 * root to a known one.
 */
export function lookupIssuerRoot(environment: string, network: Network, root: string): string {
  const wanted = normalizeWord(root);
  if (!network.issuerRoots.includes(wanted)) {
    throw new Error(`Unknown issuer root ${wanted} for KProof environment '${environment}'. Accepted: ${network.issuerRoots.join(', ')}.`);
  }
  return wanted;
}

/** Throws unless `statusKey` is the hash of the status key `environment` publishes. */
export function checkStatusKey(environment: string, network: Network, statusKey: string): string {
  const got = normalizeWord(statusKey);
  if (got !== network.statusKey.hash) {
    throw new Error(`status key ${got} is not the one KProof environment '${environment}' publishes (${network.statusKey.hash})`);
  }
  return got;
}
