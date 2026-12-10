/**
 * The build step that puts the circuit files into the app
 * (scripts/stage-circuit-files.js, run by the iOS build phase and the Android
 * Gradle task). Each case runs the script itself on a temporary directory.
 */
import table from '../circuitFiles.json';
import {PACKAGED_CIRCUIT_FILES} from '../circuits';

// Node built-ins, typed locally so node's types do not leak into app code.
declare const __dirname: string;
interface NodeFs {
  mkdtempSync(prefix: string): string;
  mkdirSync(p: string, o: {recursive: true}): void;
  writeFileSync(p: string, data: string | Uint8Array): void;
  readFileSync(p: string): Uint8Array;
  readdirSync(p: string): string[];
  statSync(p: string): {size: number; mtimeMs: number};
  existsSync(p: string): boolean;
  rmSync(p: string, o: {recursive: true; force: true}): void;
  copyFileSync(a: string, b: string): void;
}
interface Staged {
  name: string;
}
interface StageModule {
  stage(o: {manifestPath: string; circuitsRoot: string; outDir: string}): Staged[];
  verify(o: {manifestPath: string; dir: string}): Staged[];
}
declare function require(id: 'fs'): NodeFs;
declare function require(id: 'os'): {tmpdir(): string};
declare function require(id: 'path'): {join(...p: string[]): string; dirname(p: string): string};
declare function require(id: 'crypto'): {createHash(a: 'sha256'): {update(d: string | Uint8Array): {digest(e: 'hex'): string}}};
declare function require(id: string): StageModule;

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const script = require(path.join(__dirname, '..', '..', '..', 'scripts', 'stage-circuit-files.js'));

const APP = path.join(__dirname, '..', '..', '..');
const REAL_MANIFEST = path.join(APP, 'src', 'config', 'circuitFiles.json');
const REAL_CIRCUITS = path.join(APP, '..', 'circuits');
const sha = (d: string | Uint8Array) => crypto.createHash('sha256').update(d).digest('hex');

const temps: string[] = [];
function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kproof-stage-'));
  temps.push(d);
  return d;
}
afterAll(() => temps.forEach((d) => fs.rmSync(d, {recursive: true, force: true})));

/** A small circuits/ tree and a manifest pinning it. */
function fixture() {
  const root = tempDir();
  const circuits = path.join(root, 'circuits');
  const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(circuits, rel)), {recursive: true});
    fs.writeFileSync(path.join(circuits, rel), body);
  };
  put('a/target/a.json', '{"a":1}');
  put('a/target/a.srs', 'points');
  put('a/target/vk/vk', 'key-a');
  put('b/target/b.srs', 'points');
  const manifest = {
    files: {
      'a.json': {source: 'a/target/a.json', sha256: sha('{"a":1}')},
      'a.vk': {source: 'a/target/vk/vk', sha256: sha('key-a')},
      'shared.srs': {source: 'a/target/a.srs', sameAs: ['b/target/b.srs'], sha256: sha('points')},
    },
  };
  const manifestPath = path.join(root, 'circuitFiles.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  return {root, circuits, put, manifestPath, out: path.join(root, 'out', 'circuits')};
}

describe('stage-circuit-files.js', () => {
  test('stages exactly the pinned files and verify accepts them', () => {
    const f = fixture();
    expect(script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out}).map((x) => x.name)).toEqual(['a.json', 'a.vk', 'shared.srs']);
    expect(fs.readdirSync(f.out).sort()).toEqual(['a.json', 'a.vk', 'shared.srs']);
    expect(() => script.verify({manifestPath: f.manifestPath, dir: f.out})).not.toThrow();
  });

  test('refuses a source with one byte changed, and writes nothing', () => {
    const f = fixture();
    f.put('a/target/a.json', '{"a":2}');
    expect(() => script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out})).toThrow(
      `a.json: circuits/a/target/a.json has sha256 ${sha('{"a":2}')}, pinned ${sha('{"a":1}')}`,
    );
    expect(fs.existsSync(f.out)).toBe(false);
  });

  test('refuses a missing source', () => {
    const f = fixture();
    fs.rmSync(path.join(f.circuits, 'a/target/vk/vk'), {recursive: true, force: true});
    expect(() => script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out})).toThrow('a.vk: source circuits/a/target/vk/vk is missing');
  });

  test('refuses when the shared reference string no longer equals the second circuit’s copy', () => {
    const f = fixture();
    f.put('b/target/b.srs', 'other points');
    expect(() => script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out})).toThrow(/shared\.srs: circuits\/b\/target\/b\.srs has sha256/);
  });

  test('replaces a wrong staged file, removes stray ones, and refuses an output directory not named circuits', () => {
    const f = fixture();
    script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out});
    fs.writeFileSync(path.join(f.out, 'a.vk'), 'tampered');
    fs.writeFileSync(path.join(f.out, 'old.srs'), 'stale');
    expect(() => script.verify({manifestPath: f.manifestPath, dir: f.out})).toThrow(/a\.vk has sha256/);
    expect(() => script.verify({manifestPath: f.manifestPath, dir: f.out})).toThrow(/old\.srs is not a packaged circuit file/);
    script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out});
    expect(fs.readdirSync(f.out).sort()).toEqual(['a.json', 'a.vk', 'shared.srs']);
    expect(sha(fs.readFileSync(path.join(f.out, 'a.vk')))).toBe(sha('key-a'));
    expect(() => script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: path.join(f.root, 'assets')})).toThrow(/must be named 'circuits'/);
  });

  test('refuses a source path that leaves circuits/', () => {
    const f = fixture();
    fs.writeFileSync(f.manifestPath, JSON.stringify({files: {'a.json': {source: '../a.json', sha256: sha('x')}}}));
    expect(() => script.stage({manifestPath: f.manifestPath, circuitsRoot: f.circuits, outDir: f.out})).toThrow(/source must be a path inside circuits/);
  });

  test("the app's real table matches the repository's circuit build: eight files, ownership and age share one reference string", () => {
    const out = path.join(tempDir(), 'circuits');
    const staged = script.stage({manifestPath: REAL_MANIFEST, circuitsRoot: REAL_CIRCUITS, outDir: out});
    expect(staged.map((x) => x.name).sort()).toEqual(PACKAGED_CIRCUIT_FILES.map((x) => x.name).sort());
    expect(fs.readdirSync(out)).toHaveLength(8);
    // Age v8 and ownership v5 build byte-identical reference strings (the build checks the age copy still equals it).
    expect(fs.readdirSync(out).filter((n) => n.endsWith('.srs')).sort()).toEqual(['mdl_kr_ownership_age.srs', 'mdl_kr_region.srs']);
    for (const [name, row] of Object.entries(table.files)) {
      expect(sha(fs.readFileSync(path.join(out, name)))).toBe(row.sha256);
    }
  });
});
