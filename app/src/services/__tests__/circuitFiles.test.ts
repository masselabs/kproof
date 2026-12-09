import {AppError} from '../../errors';
import {CIRCUIT_IDS, PACKAGED_CIRCUIT_FILES, artifactsFor} from '../../config/circuits';
import {
  checkStorageLayout,
  ensureCircuitFiles,
  isWithin,
  proverCrsDir,
  removeLegacyDownloads,
  type CircuitStorage,
} from '../circuitFiles';

const BUNDLE = '/var/containers/Bundle/Application/A1/KProof.app/circuits';
const IOS_COPY = '/var/mobile/Containers/Data/Application/B2/Library/Caches/circuit-files';
const IOS_LEGACY = '/var/mobile/Containers/Data/Application/B2/Documents/circuits';
const ANDROID_COPY = '/data/user/0/com.masselabs.kproof/files/circuit-files';
const ANDROID_LEGACY = '/data/user/0/com.masselabs.kproof/files/circuits';

const pinned = (name: string) => PACKAGED_CIRCUIT_FILES.find((f) => f.name === name)!.sha256;

interface Fake {
  storage: CircuitStorage;
  /** path -> content digest (what sha256 answers). */
  files: Map<string, string>;
  dirs: Set<string>;
  /** package file name -> content digest. */
  pkg: Map<string, string>;
  copies: string[];
  hashes: string[];
  unlinked: string[];
  /** When set, the next copy of this name writes half a file and then fails (app killed, disk full). */
  breakCopyOf: {name?: string};
}

function fake(platform: 'ios' | 'android'): Fake {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const pkg = new Map(PACKAGED_CIRCUIT_FILES.map((f) => [f.name, f.sha256]));
  const copies: string[] = [];
  const hashes: string[] = [];
  const unlinked: string[] = [];
  const breakCopyOf: {name?: string} = {};
  const root = platform === 'ios' ? BUNDLE : null;
  if (root) for (const [name, sha] of pkg) files.set(`${root}/${name}`, sha);
  const storage: CircuitStorage = {
    fs: {
      exists: async (p) => files.has(p) || dirs.has(p) || [...files.keys()].some((f) => f.startsWith(`${p}/`)),
      mkdir: async (p) => void dirs.add(p),
      unlink: async (p) => {
        unlinked.push(p);
        if (!files.has(p) && !dirs.has(p) && ![...files.keys()].some((f) => f.startsWith(`${p}/`))) throw new Error(`no such file ${p}`);
        files.delete(p);
        dirs.delete(p);
        for (const f of [...files.keys()]) if (f.startsWith(`${p}/`)) files.delete(f);
      },
      move: async (from, to) => {
        if (!files.has(from)) throw new Error(`no such file ${from}`);
        if (files.has(to)) throw new Error(`${to} exists`);
        files.set(to, files.get(from)!);
        files.delete(from);
      },
      sha256: async (p) => {
        hashes.push(p);
        if (!files.has(p)) throw new Error(`no such file ${p}`);
        return files.get(p)!;
      },
    },
    packaged: {
      root,
      exists: async (name) => pkg.has(name),
      copyTo: async (name, dest) => {
        if (!pkg.has(name)) throw new Error(`Asset '${name}' could not be opened`);
        copies.push(name);
        if (breakCopyOf.name === name) {
          breakCopyOf.name = undefined;
          files.set(dest, 'half-written');
          throw new Error('ENOSPC: no space left on device');
        }
        files.set(dest, pkg.get(name)!);
      },
    },
    copyDir: platform === 'ios' ? IOS_COPY : ANDROID_COPY,
    legacyDirs: [platform === 'ios' ? IOS_LEGACY : ANDROID_LEGACY],
  };
  return {storage, files, dirs, pkg, copies, hashes, unlinked, breakCopyOf};
}

async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err;
    throw err;
  }
  throw new Error('expected failure');
}

const quiet = () => undefined;

describe('circuit files from the app package', () => {
  test('iOS: json and vk are read in the bundle, the srs is copied outside it, and every file is hashed', async () => {
    const f = fake('ios');
    const paths = await ensureCircuitFiles(f.storage, 'mdl_kr_age', quiet);
    expect(paths).toEqual({
      json: `${BUNDLE}/mdl_kr_age.json`,
      srs: `${IOS_COPY}/mdl_kr_age.srs`,
      vk: `${BUNDLE}/mdl_kr_age.vk`,
    });
    expect(f.copies).toEqual(['mdl_kr_age.srs']);
    expect(f.files.get(paths.srs)).toBe(pinned('mdl_kr_age.srs'));
    expect(f.hashes).toEqual(expect.arrayContaining([paths.json, paths.vk, `${paths.srs}.partial`]));
  });

  test('Android: every file is copied out of the assets, under the copy directory', async () => {
    const f = fake('android');
    const paths = await ensureCircuitFiles(f.storage, 'mdl_kr_region', quiet);
    expect(paths).toEqual({
      json: `${ANDROID_COPY}/mdl_kr_region.json`,
      srs: `${ANDROID_COPY}/mdl_kr_region.srs`,
      vk: `${ANDROID_COPY}/mdl_kr_region.vk`,
    });
    expect(f.copies).toEqual(['mdl_kr_region.json', 'mdl_kr_region.srs', 'mdl_kr_region.vk']);
    expect([...f.files.keys()].filter((p) => p.endsWith('.partial'))).toEqual([]);
  });

  test.each(['ios', 'android'] as const)('%s: the second use copies nothing and hashes every file again', async (platform) => {
    const f = fake(platform);
    const first = await ensureCircuitFiles(f.storage, 'mdl_kr_ownership', quiet);
    f.copies.length = 0;
    f.hashes.length = 0;
    const second = await ensureCircuitFiles(f.storage, 'mdl_kr_ownership', quiet);
    expect(second).toEqual(first);
    expect(f.copies).toEqual([]);
    expect(f.hashes.sort()).toEqual([first.json, first.srs, first.vk].sort());
  });

  test('iOS: a file missing from the bundle is E2003 naming the file', async () => {
    const f = fake('ios');
    f.files.delete(`${BUNDLE}/mdl_kr_region.json`);
    const err = await failure(ensureCircuitFiles(f.storage, 'mdl_kr_region', quiet));
    expect(err.code).toBe('E2003');
    expect(err.detail).toBe('circuit file mdl_kr_region.json is not in the app package');
  });

  test.each(['ios', 'android'] as const)('%s: a reference string missing from the package is E2003 naming the file', async (platform) => {
    const f = fake(platform);
    f.pkg.delete('mdl_kr_age.srs');
    f.files.delete(`${BUNDLE}/mdl_kr_age.srs`);
    const err = await failure(ensureCircuitFiles(f.storage, 'mdl_kr_age', quiet));
    expect(err.code).toBe('E2003');
    expect(err.detail).toBe('circuit file mdl_kr_age.srs is not in the app package');
    // Nothing is left under the reference string's name; files checked before it may stay (they are correct copies).
    expect([...f.files.keys()].filter((p) => p.includes('mdl_kr_age.srs'))).toEqual([]);
  });

  test('Android: an asset that exists but cannot be opened is E2003 naming the file, and leaves nothing behind', async () => {
    const f = fake('android');
    f.storage.packaged.exists = async () => true;
    f.pkg.delete('mdl_kr_age.vk');
    const err = await failure(ensureCircuitFiles(f.storage, 'mdl_kr_age', quiet));
    expect(err.code).toBe('E2003');
    expect(err.detail).toMatch(/^mdl_kr_age\.vk: copy into app storage failed: Asset 'mdl_kr_age\.vk' could not be opened$/);
    expect(f.files.has(`${ANDROID_COPY}/mdl_kr_age.vk.partial`)).toBe(false);
  });

  test('iOS: a bundled file whose digest differs is refused and never returned', async () => {
    const f = fake('ios');
    f.files.set(`${BUNDLE}/mdl_kr_age.vk`, 'f'.repeat(64));
    const err = await failure(ensureCircuitFiles(f.storage, 'mdl_kr_age', quiet));
    expect(err.code).toBe('E2003');
    expect(err.detail).toBe(`mdl_kr_age.vk: packaged digest ${'f'.repeat(64)} is not the pinned ${pinned('mdl_kr_age.vk')}`);
  });

  test.each(['ios', 'android'] as const)('%s: a packaged file whose copy has the wrong digest is refused and the copy deleted', async (platform) => {
    const f = fake(platform);
    f.pkg.set('mdl_kr_region.srs', '0'.repeat(64));
    const err = await failure(ensureCircuitFiles(f.storage, 'mdl_kr_region', quiet));
    expect(err.code).toBe('E2003');
    expect(err.detail).toBe(`mdl_kr_region.srs: copied digest ${'0'.repeat(64)} is not the pinned ${pinned('mdl_kr_region.srs')}`);
    expect(f.files.has(`${f.storage.copyDir}/mdl_kr_region.srs`)).toBe(false);
    expect(f.files.has(`${f.storage.copyDir}/mdl_kr_region.srs.partial`)).toBe(false);
  });

  test('Android: a copy cut short fails this proof, leaves no file under the final name, and is redone next time', async () => {
    const f = fake('android');
    f.breakCopyOf.name = 'mdl_kr_region.srs';
    const err = await failure(ensureCircuitFiles(f.storage, 'mdl_kr_region', quiet));
    expect(err.code).toBe('E2003');
    expect(err.detail).toMatch(/^mdl_kr_region\.srs: copy into app storage failed: ENOSPC/);
    expect(f.files.has(`${ANDROID_COPY}/mdl_kr_region.srs`)).toBe(false);
    expect(f.files.has(`${ANDROID_COPY}/mdl_kr_region.srs.partial`)).toBe(false);
    f.copies.length = 0;
    const paths = await ensureCircuitFiles(f.storage, 'mdl_kr_region', quiet);
    // The json copied before the failure is kept; the srs is redone and the vk, never reached, is copied now.
    expect(f.copies).toEqual(['mdl_kr_region.srs', 'mdl_kr_region.vk']);
    expect(f.files.get(paths.srs)).toBe(pinned('mdl_kr_region.srs'));
  });

  test('Android: a partial copy left by a killed app is thrown away and copied again', async () => {
    const f = fake('android');
    f.files.set(`${ANDROID_COPY}/mdl_kr_region.json.partial`, 'half-written');
    const paths = await ensureCircuitFiles(f.storage, 'mdl_kr_region', quiet);
    expect(f.copies).toContain('mdl_kr_region.json');
    expect(f.files.get(paths.json)).toBe(pinned('mdl_kr_region.json'));
    expect(f.files.has(`${paths.json}.partial`)).toBe(false);
  });

  test.each(['ios', 'android'] as const)('%s: a copy whose digest changed since (truncated) is copied again before use', async (platform) => {
    const f = fake(platform);
    const paths = await ensureCircuitFiles(f.storage, 'mdl_kr_ownership', quiet);
    f.files.set(paths.srs, 'truncated');
    f.copies.length = 0;
    const logs: string[] = [];
    await ensureCircuitFiles(f.storage, 'mdl_kr_ownership', (m) => logs.push(m));
    expect(f.copies).toEqual(['mdl_kr_ownership.srs']);
    expect(f.files.get(paths.srs)).toBe(pinned('mdl_kr_ownership.srs'));
    expect(logs.join('\n')).toMatch(/copy digest truncated is not the pinned/);
  });

  // Since age v7 (2^17 against ownership's 2^16) every circuit has its own
  // reference string; two circuits asking at once each copy their own, once.
  test.each(['ios', 'android'] as const)('%s: each circuit has its own reference string, copied once even when two ask at once', async (platform) => {
    const f = fake(platform);
    const [own, age, again] = await Promise.all([
      ensureCircuitFiles(f.storage, 'mdl_kr_ownership', quiet),
      ensureCircuitFiles(f.storage, 'mdl_kr_age', quiet),
      ensureCircuitFiles(f.storage, 'mdl_kr_age', quiet),
    ]);
    expect(own.srs).not.toBe(age.srs);
    expect(again.srs).toBe(age.srs);
    expect(f.copies.filter((n) => n === 'mdl_kr_age.srs')).toHaveLength(1);
    expect(f.copies.filter((n) => n === 'mdl_kr_ownership.srs')).toHaveLength(1);
    const srs = CIRCUIT_IDS.map((id) => artifactsFor(id).srs.name);
    expect(new Set(srs).size).toBe(CIRCUIT_IDS.length);
  });

  test('unknown circuit ids throw naming the known ones', async () => {
    const known = 'Known: mdl_kr_ownership, mdl_kr_age, mdl_kr_region.';
    for (const bad of ['toString', '__proto__', 'constructor', '', 'mdl-kr-age', 'MDL_KR_AGE', undefined, null, 7]) {
      expect(() => artifactsFor(bad as never)).toThrow(known);
      await expect(ensureCircuitFiles(fake('ios').storage, bad as never, quiet)).rejects.toThrow(known);
    }
  });

  test('every circuit resolves to files the package holds', () => {
    const names = new Set(PACKAGED_CIRCUIT_FILES.map((f) => f.name));
    for (const id of CIRCUIT_IDS) {
      const a = artifactsFor(id);
      for (const file of [a.json, a.srs, a.vk]) expect(names.has(file.name)).toBe(true);
    }
    // Three circuits, three files each: nine files.
    expect(PACKAGED_CIRCUIT_FILES).toHaveLength(9);
  });
});

describe("the prover's reference-string folder", () => {
  test('is mopro default_crs_dir: bn254-crs beside the first .srs', () => {
    expect(proverCrsDir('/data/app/files/circuits/mdl_kr_age.srs')).toBe('/data/app/files/circuits/bn254-crs');
    expect(proverCrsDir('x.srs')).toBe('bn254-crs');
  });

  test.each(['ios', 'android'] as const)('%s: lands in the writable copy directory, outside the package and the old download folder', async (platform) => {
    const f = fake(platform);
    for (const id of CIRCUIT_IDS) {
      const crs = proverCrsDir((await ensureCircuitFiles(f.storage, id, quiet)).srs);
      expect(crs).toBe(`${f.storage.copyDir}/bn254-crs`);
      if (f.storage.packaged.root) expect(isWithin(crs, f.storage.packaged.root)).toBe(false);
      for (const legacy of f.storage.legacyDirs) expect(isWithin(crs, legacy)).toBe(false);
    }
  });

  test('a copy directory inside the package or the old download folder is refused before any file is touched', async () => {
    const inBundle = fake('ios');
    inBundle.storage.copyDir = `${BUNDLE}/copies`;
    await expect(ensureCircuitFiles(inBundle.storage, 'mdl_kr_age', quiet)).rejects.toThrow(/overlaps the app package/);
    const inLegacy = fake('android');
    inLegacy.storage.copyDir = `${ANDROID_LEGACY}/new`;
    await expect(ensureCircuitFiles(inLegacy.storage, 'mdl_kr_age', quiet)).rejects.toThrow(/overlaps the old download directory/);
    await expect(removeLegacyDownloads(inLegacy.storage, quiet)).rejects.toThrow(/overlaps the old download directory/);
    expect(inLegacy.unlinked).toEqual([]);
    expect(inLegacy.copies).toEqual([]);
    const relative = fake('android');
    relative.storage.copyDir = 'circuit-files';
    expect(() => checkStorageLayout(relative.storage)).toThrow(/absolute/);
  });

  test('isWithin compares whole path segments', () => {
    expect(isWithin('/a/circuits/x', '/a/circuits')).toBe(true);
    expect(isWithin('/a/circuits', '/a/circuits/')).toBe(true);
    expect(isWithin('/a/circuit-files/x', '/a/circuits')).toBe(false);
    expect(isWithin('/a/circuitsX', '/a/circuits')).toBe(false);
  });
});

describe('old downloaded circuit files', () => {
  test.each(['ios', 'android'] as const)('%s: are deleted on the first launch and nothing is deleted afterwards', async (platform) => {
    const f = fake(platform);
    const legacy = f.storage.legacyDirs[0];
    f.files.set(`${legacy}/masselabs__kproof/362c34cc3ae62381e3f90aa1a31cae4527f02da7/mdl_kr_region.srs`, 'old');
    f.files.set(`${legacy}/masselabs__kproof/362c34cc3ae62381e3f90aa1a31cae4527f02da7/bn254-crs/bn254_g1.dat`, 'old');
    f.files.set(`${legacy}/zkproofport__circuits/35a8df4/mdl_kr_age.json`, 'old');
    const paths = await ensureCircuitFiles(f.storage, 'mdl_kr_ownership', quiet);
    f.files.set(`${f.storage.copyDir}/bn254-crs/bn254_g1.dat`, 'points');

    expect(await removeLegacyDownloads(f.storage, quiet)).toEqual([legacy]);
    expect([...f.files.keys()].filter((p) => isWithin(p, legacy))).toEqual([]);
    expect(f.unlinked).toEqual([legacy]);

    f.unlinked.length = 0;
    expect(await removeLegacyDownloads(f.storage, quiet)).toEqual([]);
    expect(f.unlinked).toEqual([]);

    // The new location is untouched by the cleanup.
    expect(f.files.get(paths.srs)).toBe(pinned('mdl_kr_ownership.srs'));
    expect(f.files.get(`${f.storage.copyDir}/bn254-crs/bn254_g1.dat`)).toBe('points');
    f.copies.length = 0;
    await ensureCircuitFiles(f.storage, 'mdl_kr_ownership', quiet);
    expect(f.copies).toEqual([]);
  });

  test('a phone that never had downloads deletes nothing', async () => {
    const f = fake('android');
    expect(await removeLegacyDownloads(f.storage, quiet)).toEqual([]);
    expect(f.unlinked).toEqual([]);
  });
});
