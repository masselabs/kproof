/**
 * The three Korea Mobile ID circuits, with the canonical ids from their
 * Nargo.toml, and the exact files the app package carries for each.
 *
 * The table is `circuitFiles.json`, read by two programs: this module (the
 * app checks every file's sha256 before the prover may use it) and
 * `scripts/stage-circuit-files.js` (the iOS build phase and the Android Gradle
 * step copy the files from this repository's `circuits/` into the package,
 * and refuse to build when a file is missing or its sha256 differs). One file,
 * so the build and the app cannot disagree about which bytes are right.
 *
 * Each `source` is a path under the repository's `circuits/`; the digests
 * equal that build's `target/SHA256SUMS` and `target/vk/SHA256SUMS`. It is the
 * CI build of these circuits with nargo 1.0.0 / bb 6.0.0, the barretenberg the
 * mopro bindings link. The GIWA Sepolia verifiers were deployed from it
 * (circuits/deployments/giwa-sepolia/); each verifier's bytecode embeds the
 * vk_hash of the key below.
 *
 * The ownership and age circuits use byte-identical reference strings, so the
 * package holds that file once (`sameAs` makes the build check the second
 * copy still equals it).
 */
import {sha256} from '@noble/hashes/sha2';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import table from './circuitFiles.json';

export const CIRCUIT_IDS = ['mdl_kr_ownership', 'mdl_kr_age', 'mdl_kr_region'] as const;
export type CircuitId = (typeof CIRCUIT_IDS)[number];

export function isCircuitId(id: unknown): id is CircuitId {
  return typeof id === 'string' && (CIRCUIT_IDS as readonly string[]).includes(id);
}

/** Directory inside the app package (iOS bundle, Android assets) that holds the files. */
export const PACKAGED_CIRCUITS_DIR = 'circuits';

export interface CircuitFile {
  /** File name inside the package directory (and of its copy in app storage). */
  name: string;
  sha256: string;
}

export interface CircuitArtifacts {
  json: CircuitFile;
  srs: CircuitFile;
  vk: CircuitFile;
}

const KINDS = ['json', 'srs', 'vk'] as const;
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function readTable(): {files: readonly CircuitFile[]; circuits: Readonly<Record<CircuitId, CircuitArtifacts>>} {
  const files: Record<string, CircuitFile> = {};
  for (const [name, row] of Object.entries(table.files)) {
    if (!/^[a-z0-9_]+\.(json|srs|vk)$/.test(name)) throw new Error(`circuitFiles.json: bad file name '${name}'`);
    if (!/^[0-9a-f]{64}$/.test(row.sha256)) throw new Error(`circuitFiles.json: ${name} has no lowercase sha256`);
    files[name] = {name, sha256: row.sha256};
  }
  const names = Object.keys(table.circuits);
  const unknown = names.filter((id) => !isCircuitId(id));
  const missing = CIRCUIT_IDS.filter((id) => !names.includes(id));
  if (unknown.length || missing.length) {
    throw new Error(`circuitFiles.json circuits must be exactly ${CIRCUIT_IDS.join(', ')}; unknown: [${unknown.join(', ')}], missing: [${missing.join(', ')}]`);
  }
  const used = new Set<string>();
  const circuits = {} as Record<CircuitId, CircuitArtifacts>;
  for (const id of CIRCUIT_IDS) {
    const row = table.circuits[id] as Record<string, string>;
    const artifacts = {} as Record<(typeof KINDS)[number], CircuitFile>;
    for (const kind of KINDS) {
      const name = row[kind];
      if (typeof name !== 'string' || !has(files, name)) {
        throw new Error(`circuitFiles.json: ${id}.${kind} names '${String(name)}', which is not in files. Known: ${Object.keys(files).join(', ')}.`);
      }
      if (!name.endsWith(`.${kind}`)) throw new Error(`circuitFiles.json: ${id}.${kind} names '${name}'`);
      artifacts[kind] = files[name];
      used.add(name);
    }
    circuits[id] = artifacts;
  }
  const unused = Object.keys(files).filter((n) => !used.has(n));
  if (unused.length) throw new Error(`circuitFiles.json: files no circuit uses: ${unused.join(', ')}`);
  return {files: Object.values(files), circuits};
}

const TABLE = readTable();

/** Every file in the package, each once. */
export const PACKAGED_CIRCUIT_FILES: readonly CircuitFile[] = TABLE.files;

/**
 * Short fingerprint of the packaged file set (sha256 over the sorted
 * `name sha256` lines, first 12 hex digits), shown in Settings. It changes
 * exactly when a packaged file changes.
 */
export const CIRCUIT_SET_FINGERPRINT: string = bytesToHex(
  sha256(utf8ToBytes(PACKAGED_CIRCUIT_FILES.map((f) => `${f.name} ${f.sha256}\n`).sort().join(''))),
).slice(0, 12);

export function artifactsFor(circuit: CircuitId): CircuitArtifacts {
  if (typeof circuit !== 'string' || !has(TABLE.circuits, circuit)) {
    throw new Error(`Unknown circuit '${String(circuit)}'. Known: ${Object.keys(TABLE.circuits).join(', ')}.`);
  }
  return TABLE.circuits[circuit];
}
