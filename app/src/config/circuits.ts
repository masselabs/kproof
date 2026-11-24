/**
 * The three Korea Mobile ID circuits, with the canonical ids from their
 * Nargo.toml, and the exact files the app downloads for each.
 *
 * Files are read from ONE repository at ONE commit (CIRCUITS_SOURCE) and each
 * one is checked against the sha256 recorded here, copied from that commit's
 * `circuits/mdl/kr-*\/target/SHA256SUMS` and `target/vk/SHA256SUMS`. The
 * digests live in the app rather than being downloaded beside the files, so a
 * changed file on the server cannot bring its own matching manifest. Another
 * source has no row: asking for it throws instead of reading files nobody
 * checked.
 *
 * masselabs/kproof 362c34c is the CI build of these circuits with nargo
 * 1.0.0 / bb 6.0.0, the barretenberg the mopro bindings link. The Base
 * Sepolia verifiers were deployed from that build (circuits/deployments/
 * base-sepolia/); each verifier's bytecode embeds the vk_hash of the key
 * below.
 */

export const CIRCUIT_IDS = ['mdl_kr_ownership', 'mdl_kr_age', 'mdl_kr_region'] as const;
export type CircuitId = (typeof CIRCUIT_IDS)[number];

export function isCircuitId(id: unknown): id is CircuitId {
  return typeof id === 'string' && (CIRCUIT_IDS as readonly string[]).includes(id);
}

export interface CircuitFile {
  /** Path inside the circuits repository. */
  path: string;
  sha256: string;
}

export interface CircuitArtifacts {
  json: CircuitFile;
  srs: CircuitFile;
  vk: CircuitFile;
}

const SHARED_SMALL_SRS = '2063ff0d8655f90f64bda1023b486f80c99ecdfc41dd39d1340e076fdf071585';

/**
 * Where the circuit files come from: ONE repository at ONE commit. `root` is
 * the directory inside that repository the artifact paths below start from.
 * Changing this entry is the whole switch; the digests below must then be
 * re-read from the new commit's SHA256SUMS.
 */
export interface CircuitsSource {
  repo: string;
  commit: string;
  root: string;
}

export const CIRCUITS_SOURCE: CircuitsSource = {
  repo: 'masselabs/kproof',
  commit: '362c34cc3ae62381e3f90aa1a31cae4527f02da7',
  root: 'circuits/',
};

/** Digests per source, keyed `<repo>@<commit>`. */
export const CIRCUIT_ARTIFACTS: Readonly<Record<string, Readonly<Record<CircuitId, CircuitArtifacts>>>> = {
  'masselabs/kproof@362c34cc3ae62381e3f90aa1a31cae4527f02da7': {
    mdl_kr_ownership: {
      json: {path: 'mdl/kr-ownership/target/mdl_kr_ownership.json', sha256: 'e413b6ff6f5bfea31c39cb977c9f8b8ceae16f6e7a80631e824569720d011cad'},
      srs: {path: 'mdl/kr-ownership/target/mdl_kr_ownership.srs', sha256: SHARED_SMALL_SRS},
      vk: {path: 'mdl/kr-ownership/target/vk/vk', sha256: '96a25113305df5350263b1a7772403e982678089c5ab4f4d1a1fc0f9c57da1d4'},
    },
    mdl_kr_age: {
      json: {path: 'mdl/kr-age/target/mdl_kr_age.json', sha256: 'da36dfbbb4547ef0ca00f0bbed9f0bf8665a3da1428ef78aeded75e03a1bdbe1'},
      srs: {path: 'mdl/kr-age/target/mdl_kr_age.srs', sha256: SHARED_SMALL_SRS},
      vk: {path: 'mdl/kr-age/target/vk/vk', sha256: 'fdfef3d8adc6d03b509e397085f1cb7c9c76618da19395f635bfab8d7d8dd8a2'},
    },
    mdl_kr_region: {
      json: {path: 'mdl/kr-region/target/mdl_kr_region.json', sha256: 'e5d8566b8ec3e2bb663dfc517c6f27eeaa7cf3bae307642ada0745939c80c818'},
      srs: {path: 'mdl/kr-region/target/mdl_kr_region.srs', sha256: '49107e2302da935a175adbf5692d9944fe8ed4d272c23883027fb8a9d643fb7a'},
      vk: {path: 'mdl/kr-region/target/vk/vk', sha256: 'cc1aa0dba26618852c460618f219fc818f52f21e65c522d8fa09a6f7d0cccefe'},
    },
  },
};

export function sourceKey(source: CircuitsSource): string {
  return `${source.repo}@${source.commit}`;
}

export function artifactsFor(source: CircuitsSource, circuit: CircuitId): CircuitArtifacts {
  const key = sourceKey(source);
  if (!Object.prototype.hasOwnProperty.call(CIRCUIT_ARTIFACTS, key)) {
    throw new Error(`No circuit files are pinned for '${key}'. Known: ${Object.keys(CIRCUIT_ARTIFACTS).join(', ')}.`);
  }
  const row = CIRCUIT_ARTIFACTS[key];
  if (!Object.prototype.hasOwnProperty.call(row, circuit)) {
    throw new Error(`Unknown circuit '${circuit}'. Known: ${Object.keys(row).join(', ')}.`);
  }
  return row[circuit];
}

export function circuitFileUrl(source: CircuitsSource, file: CircuitFile): string {
  if (!/^[0-9a-f]{40}$/.test(source.commit)) {
    throw new Error(`circuits commit must be a full 40-character sha, got '${source.commit}'`);
  }
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(source.repo)) {
    throw new Error(`circuits repo must be <owner>/<name>, got '${source.repo}'`);
  }
  if (source.root !== '' && !/^[A-Za-z0-9._/-]+\/$/.test(source.root)) {
    throw new Error(`circuits root must be '' or end with '/', got '${source.root}'`);
  }
  return `https://raw.githubusercontent.com/${source.repo}/${source.commit}/${source.root}${file.path}`;
}
