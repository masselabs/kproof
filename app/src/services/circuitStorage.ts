/**
 * Where the circuit files live on each platform, built from react-native-fs's
 * paths and calls (passed in, so this is testable under node).
 *
 * iOS: the files are in the app bundle under `circuits/` (copied there by the
 * "Bundle circuit files" build phase); json and vk are read in place. Copies
 * (the .srs, and the prover's bn254-crs/ beside it) go to
 * `Library/Caches/circuit-files`: writable, app-private, outside the
 * read-only bundle, and a place for files the app can recreate from its own
 * package.
 *
 * Android: the files are assets under `circuits/` (the Gradle
 * `stageCircuitFiles` task), which are not file paths, so each is copied to
 * `files/circuit-files` (the app's internal storage; the manifest sets
 * allowBackup="false", so it is not backed up).
 *
 * Both: earlier versions downloaded into `<documents>/circuits/`; that
 * directory is the legacy one to delete.
 */
import {PACKAGED_CIRCUITS_DIR} from '../config/circuits';
import type {CircuitStorage} from './circuitFiles';

/** The subset of react-native-fs this needs. */
export interface RnfsLike {
  MainBundlePath?: string;
  CachesDirectoryPath: string;
  DocumentDirectoryPath: string;
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
  moveFile(from: string, to: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  hash(path: string, algorithm: string): Promise<string>;
  existsAssets(path: string): Promise<boolean>;
  copyFileAssets(path: string, dest: string): Promise<void>;
}

export const COPY_DIR_NAME = 'circuit-files';
export const LEGACY_DIR_NAME = 'circuits';

export function createCircuitStorage(os: string, rnfs: RnfsLike): CircuitStorage {
  const fs = {
    exists: (p: string) => rnfs.exists(p),
    mkdir: (p: string) => rnfs.mkdir(p),
    unlink: (p: string) => rnfs.unlink(p),
    move: (from: string, to: string) => rnfs.moveFile(from, to),
    sha256: async (p: string) => (await rnfs.hash(p, 'sha256')).toLowerCase(),
  };
  const legacyDirs = [`${rnfs.DocumentDirectoryPath}/${LEGACY_DIR_NAME}`];
  switch (os) {
    case 'ios': {
      if (!rnfs.MainBundlePath) throw new Error('react-native-fs reports no MainBundlePath on iOS');
      const root = `${rnfs.MainBundlePath}/${PACKAGED_CIRCUITS_DIR}`;
      return {
        fs,
        packaged: {
          root,
          exists: (name) => rnfs.exists(`${root}/${name}`),
          copyTo: (name, dest) => rnfs.copyFile(`${root}/${name}`, dest),
        },
        copyDir: `${rnfs.CachesDirectoryPath}/${COPY_DIR_NAME}`,
        legacyDirs,
      };
    }
    case 'android':
      return {
        fs,
        packaged: {
          root: null,
          exists: (name) => rnfs.existsAssets(`${PACKAGED_CIRCUITS_DIR}/${name}`),
          copyTo: (name, dest) => rnfs.copyFileAssets(`${PACKAGED_CIRCUITS_DIR}/${name}`, dest),
        },
        copyDir: `${rnfs.DocumentDirectoryPath}/${COPY_DIR_NAME}`,
        legacyDirs,
      };
    default:
      throw new Error(`KProof runs on iOS and Android, not '${os}'. Known: ios, android.`);
  }
}
