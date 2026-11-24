/**
 * Circuit files on the phone. They ship inside the app package
 * (config/circuits.ts, scripts/stage-circuit-files.js); nothing is downloaded.
 *
 * - A file the package exposes as a path (iOS bundle) is used in place.
 * - Everything else is copied once into `copyDir`: every file on Android,
 *   whose assets are not file paths, and the reference string (.srs) on both
 *   platforms, because the prover writes its `bn254-crs/` folder next to the
 *   first .srs a process loads (proverCrsDir), and the iOS bundle is
 *   read-only. A copy is written under a temporary name, hashed, and only then
 *   renamed into place, so a copy cut short (app killed, disk full) never
 *   carries the final name.
 * - Before EVERY use the file the prover will open is hashed against the
 *   pinned digest. A copy that differs is deleted and copied again once; a
 *   packaged file that differs, or a fresh copy that differs, stops the proof
 *   with E2003 and is never handed to the prover.
 */
import {AppError} from '../errors';
import {artifactsFor, type CircuitFile, type CircuitId} from '../config/circuits';

export interface FsPort {
  exists(path: string): Promise<boolean>;
  /** Creates the directory and its parents. */
  mkdir(path: string): Promise<void>;
  /** Deletes a file, or a directory with everything in it. */
  unlink(path: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
  /** Lowercase hex sha256 of the file. */
  sha256(path: string): Promise<string>;
}

/** The circuit files inside the app package. */
export interface PackagedFiles {
  /**
   * Directory of the package's files when they are plain paths (iOS bundle),
   * null when they are not (Android assets).
   */
  root: string | null;
  exists(name: string): Promise<boolean>;
  /** Copies the packaged file to `dest`, replacing what is there. */
  copyTo(name: string, dest: string): Promise<void>;
}

export interface CircuitStorage {
  fs: FsPort;
  packaged: PackagedFiles;
  /** Writable, app-private directory for copies; never inside the package. */
  copyDir: string;
  /** Directories earlier app versions downloaded circuit files into. */
  legacyDirs: readonly string[];
}

export interface CircuitPaths {
  json: string;
  srs: string;
  vk: string;
}

/** Name of the folder the prover keeps its reference string in (mopro `CRS_DIR_NAME`). */
export const PROVER_CRS_DIR_NAME = 'bn254-crs';
const PARTIAL = '.partial';

/**
 * Where the prover puts its reference-string folder when the process's first
 * .srs is `srsPath`: mopro's `default_crs_dir`, `<dir of srsPath>/bn254-crs`.
 * The app sets no other directory, so this is where it lands.
 */
export function proverCrsDir(srsPath: string): string {
  const slash = srsPath.lastIndexOf('/');
  return slash < 0 ? PROVER_CRS_DIR_NAME : `${srsPath.slice(0, slash)}/${PROVER_CRS_DIR_NAME}`;
}

/** True when `path` is `dir` or anywhere below it. */
export function isWithin(path: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, '');
  return path === d || path.startsWith(`${d}/`);
}

/** The layout rules every storage must satisfy; a violation is a wiring bug, so it throws. */
export function checkStorageLayout(storage: CircuitStorage): void {
  const {copyDir, packaged, legacyDirs} = storage;
  if (!copyDir.startsWith('/')) throw new Error(`circuit copy directory must be absolute, got '${copyDir}'`);
  if (packaged.root !== null && (isWithin(copyDir, packaged.root) || isWithin(packaged.root, copyDir))) {
    throw new Error(`circuit copy directory ${copyDir} overlaps the app package ${packaged.root}`);
  }
  for (const legacy of legacyDirs) {
    if (isWithin(copyDir, legacy) || isWithin(legacy, copyDir)) {
      throw new Error(`circuit copy directory ${copyDir} overlaps the old download directory ${legacy}`);
    }
  }
}

/** One copy per destination at a time: ownership and age share one .srs. */
const inFlight = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
  // Nothing in flight for this destination is the normal case, not a lookup miss.
  const pending = inFlight.get(key);
  const next = pending === undefined ? run() : pending.then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  inFlight.set(key, settled);
  void settled.then(() => {
    if (inFlight.get(key) === settled) inFlight.delete(key);
  });
  return next;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function hashOf(fs: FsPort, path: string, name: string): Promise<string> {
  try {
    return await fs.sha256(path);
  } catch (err) {
    throw new AppError('E2003', `${name}: could not read ${path}: ${message(err)}`);
  }
}

async function packagedInPlace(storage: CircuitStorage, root: string, file: CircuitFile): Promise<string> {
  const path = `${root}/${file.name}`;
  if (!(await storage.fs.exists(path))) {
    throw new AppError('E2003', `circuit file ${file.name} is not in the app package`);
  }
  const digest = await hashOf(storage.fs, path, file.name);
  if (digest !== file.sha256) {
    throw new AppError('E2003', `${file.name}: packaged digest ${digest} is not the pinned ${file.sha256}`);
  }
  return path;
}

async function copyFromPackage(storage: CircuitStorage, file: CircuitFile, dest: string, log: (m: string) => void): Promise<void> {
  const {fs, packaged} = storage;
  const partial = dest + PARTIAL;
  if (await fs.exists(partial)) await fs.unlink(partial);
  if (!(await packaged.exists(file.name))) {
    throw new AppError('E2003', `circuit file ${file.name} is not in the app package`);
  }
  log(`[circuits] copying ${file.name} from the app package to ${dest}`);
  try {
    await packaged.copyTo(file.name, partial);
  } catch (err) {
    if (await fs.exists(partial)) await fs.unlink(partial);
    throw new AppError('E2003', `${file.name}: copy into app storage failed: ${message(err)}`);
  }
  const digest = await hashOf(fs, partial, file.name);
  if (digest !== file.sha256) {
    await fs.unlink(partial);
    throw new AppError('E2003', `${file.name}: copied digest ${digest} is not the pinned ${file.sha256}`);
  }
  if (await fs.exists(dest)) await fs.unlink(dest);
  await fs.move(partial, dest);
}

async function copied(storage: CircuitStorage, file: CircuitFile, log: (m: string) => void): Promise<string> {
  const dest = `${storage.copyDir}/${file.name}`;
  return serialized(dest, async () => {
    const {fs} = storage;
    if (await fs.exists(dest)) {
      const digest = await hashOf(fs, dest, file.name);
      if (digest === file.sha256) return dest;
      log(`[circuits] ${file.name}: copy digest ${digest} is not the pinned ${file.sha256}; copying again`);
      await fs.unlink(dest);
    }
    await copyFromPackage(storage, file, dest, log);
    return dest;
  });
}

async function usable(storage: CircuitStorage, file: CircuitFile, inPlace: boolean, log: (m: string) => void): Promise<string> {
  const root = storage.packaged.root;
  if (inPlace && root !== null) return packagedInPlace(storage, root, file);
  return copied(storage, file, log);
}

export async function ensureCircuitFiles(storage: CircuitStorage, circuit: CircuitId, log: (m: string) => void): Promise<CircuitPaths> {
  const artifacts = artifactsFor(circuit);
  checkStorageLayout(storage);
  if (!(await storage.fs.exists(storage.copyDir))) await storage.fs.mkdir(storage.copyDir);
  return {
    json: await usable(storage, artifacts.json, true, log),
    // Always a copy: the prover writes bn254-crs/ beside it.
    srs: await usable(storage, artifacts.srs, false, log),
    vk: await usable(storage, artifacts.vk, true, log),
  };
}

/**
 * Deletes what earlier versions downloaded (`Documents/circuits/`, with the
 * prover's `bn254-crs/` inside it). Returns the directories it removed; on
 * every launch after the first there is nothing left and it removes nothing.
 */
export async function removeLegacyDownloads(storage: CircuitStorage, log: (m: string) => void): Promise<string[]> {
  checkStorageLayout(storage);
  const removed: string[] = [];
  for (const dir of storage.legacyDirs) {
    if (!(await storage.fs.exists(dir))) continue;
    await storage.fs.unlink(dir);
    log(`[circuits] removed old downloaded circuit files in ${dir}`);
    removed.push(dir);
  }
  return removed;
}
