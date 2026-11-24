import {checkStorageLayout, ensureCircuitFiles, isWithin, proverCrsDir} from '../circuitFiles';
import {createCircuitStorage, type RnfsLike} from '../circuitStorage';
import {PACKAGED_CIRCUIT_FILES} from '../../config/circuits';

/** react-native-fs's paths as the two platforms report them, with every call recorded. */
function rnfs(platform: 'ios' | 'android') {
  const calls: string[] = [];
  const files = new Map<string, string>();
  const ios = platform === 'ios';
  const bundle = '/private/var/containers/Bundle/Application/0C1D/KProof.app';
  if (ios) for (const f of PACKAGED_CIRCUIT_FILES) files.set(`${bundle}/circuits/${f.name}`, f.sha256.toUpperCase());
  const assets = new Map(PACKAGED_CIRCUIT_FILES.map((f) => [`circuits/${f.name}`, f.sha256]));
  const api: RnfsLike = {
    MainBundlePath: ios ? bundle : undefined,
    CachesDirectoryPath: ios ? '/private/var/mobile/Containers/Data/Application/9F2E/Library/Caches' : '/data/user/0/com.masselabs.kproof/cache',
    DocumentDirectoryPath: ios ? '/private/var/mobile/Containers/Data/Application/9F2E/Documents' : '/data/user/0/com.masselabs.kproof/files',
    exists: async (p) => files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
    mkdir: async (p) => void calls.push(`mkdir ${p}`),
    unlink: async (p) => {
      calls.push(`unlink ${p}`);
      files.delete(p);
    },
    moveFile: async (a, b) => {
      calls.push(`move ${a} ${b}`);
      files.set(b, files.get(a)!);
      files.delete(a);
    },
    copyFile: async (a, b) => {
      calls.push(`copyFile ${a} ${b}`);
      files.set(b, files.get(a)!);
    },
    hash: async (p, algorithm) => {
      expect(algorithm).toBe('sha256');
      return files.get(p)!;
    },
    existsAssets: async (p) => {
      if (ios) throw new Error('existsAssets is not available on this platform');
      return assets.has(p);
    },
    copyFileAssets: async (p, dest) => {
      if (ios) throw new Error('copyFileAssets is not available on this platform');
      calls.push(`copyFileAssets ${p} ${dest}`);
      files.set(dest, assets.get(p)!);
    },
  };
  return {api, calls, bundle};
}

describe('platform storage for circuit files', () => {
  test('iOS: reads the bundle, copies the srs to Library/Caches, and the prover folder is outside the bundle', async () => {
    const {api, calls, bundle} = rnfs('ios');
    const storage = createCircuitStorage('ios', api);
    expect(storage.packaged.root).toBe(`${bundle}/circuits`);
    expect(storage.copyDir).toBe(`${api.CachesDirectoryPath}/circuit-files`);
    expect(storage.legacyDirs).toEqual([`${api.DocumentDirectoryPath}/circuits`]);
    expect(() => checkStorageLayout(storage)).not.toThrow();

    const paths = await ensureCircuitFiles(storage, 'mdl_kr_region', () => undefined);
    expect(paths.json).toBe(`${bundle}/circuits/mdl_kr_region.json`);
    expect(paths.vk).toBe(`${bundle}/circuits/mdl_kr_region.vk`);
    expect(paths.srs).toBe(`${storage.copyDir}/mdl_kr_region.srs`);
    expect(calls).toContain(`copyFile ${bundle}/circuits/mdl_kr_region.srs ${storage.copyDir}/mdl_kr_region.srs.partial`);
    const crs = proverCrsDir(paths.srs);
    expect(isWithin(crs, bundle)).toBe(false);
    expect(isWithin(crs, api.CachesDirectoryPath)).toBe(true);
  });

  test('Android: copies assets under circuits/ into internal storage, never under the old download folder', async () => {
    const {api, calls} = rnfs('android');
    const storage = createCircuitStorage('android', api);
    expect(storage.packaged.root).toBeNull();
    expect(storage.copyDir).toBe('/data/user/0/com.masselabs.kproof/files/circuit-files');
    expect(storage.legacyDirs).toEqual(['/data/user/0/com.masselabs.kproof/files/circuits']);
    const paths = await ensureCircuitFiles(storage, 'mdl_kr_age', () => undefined);
    expect(calls).toContain(`copyFileAssets circuits/mdl_kr_age.json ${storage.copyDir}/mdl_kr_age.json.partial`);
    expect(calls).toContain(`move ${storage.copyDir}/mdl_kr_age.json.partial ${storage.copyDir}/mdl_kr_age.json`);
    for (const p of [paths.json, paths.srs, paths.vk, proverCrsDir(paths.srs)]) {
      expect(isWithin(p, storage.copyDir)).toBe(true);
      expect(isWithin(p, storage.legacyDirs[0])).toBe(false);
    }
  });

  test('another platform, or an iOS without a bundle path, throws', () => {
    expect(() => createCircuitStorage('web', rnfs('android').api)).toThrow("KProof runs on iOS and Android, not 'web'. Known: ios, android.");
    expect(() => createCircuitStorage('ios', rnfs('android').api)).toThrow(/MainBundlePath/);
  });
});
