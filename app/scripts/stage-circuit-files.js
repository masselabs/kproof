#!/usr/bin/env node
/**
 * Copies the circuit files the app ships from this repository's `circuits/`
 * into the app package, and refuses when any of them is wrong.
 *
 *   node scripts/stage-circuit-files.js stage  <out-dir>   # build step
 *   node scripts/stage-circuit-files.js verify <dir>       # check a built package
 *
 * Run from anywhere inside the kproof repository (the iOS build phase runs it
 * from app/, the Android Gradle task from app/). The repository root comes
 * from `git rev-parse --show-toplevel`; the list of files and their sha256 is
 * app/src/config/circuitFiles.json, the same table the app checks at run time
 * (src/config/circuits.ts), so the build and the app cannot disagree.
 *
 * `stage` checks every source first and writes nothing unless all of them are
 * present and match their pinned digest (and every `sameAs` copy equals its
 * file). It then writes each file under its package name into <out-dir>
 * (skipping one already there with the right digest), deletes anything else
 * in <out-dir>, and checks the result. <out-dir> must be named `circuits`, the
 * directory the app reads (PACKAGED_CIRCUITS_DIR), which also keeps a wrong
 * argument from emptying some other directory.
 *
 * Callers: app/ios/KProof.xcodeproj "Bundle circuit files" phase
 * (<app>/circuits inside the .app), app/android/app/build.gradle
 * `stageCircuitFiles` (generated assets), app/scripts/build-simulator.sh and
 * build-device.sh (`verify` on the built .app).
 *
 * Needs only Node (the build already needs it for the JS bundle) and git.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {execFileSync} = require('child_process');

const PACKAGED_DIR = 'circuits';
const NAME = /^[a-z0-9_]+\.(json|srs|vk)$/;
const SHA = /^[0-9a-f]{64}$/;

class StageError extends Error {}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function checkRelative(rel, where) {
  if (typeof rel !== 'string' || rel === '' || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) {
    throw new StageError(`${where}: source must be a path inside circuits/, got '${String(rel)}'`);
  }
}

function readManifest(manifestPath) {
  const table = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!table || typeof table.files !== 'object' || table.files === null) {
    throw new StageError(`${manifestPath}: no "files" table`);
  }
  const files = [];
  for (const [name, row] of Object.entries(table.files)) {
    if (!NAME.test(name)) throw new StageError(`${manifestPath}: bad file name '${name}'`);
    if (!row || !SHA.test(row.sha256)) throw new StageError(`${manifestPath}: ${name} has no lowercase sha256`);
    checkRelative(row.source, `${manifestPath}: ${name}`);
    const sameAs = row.sameAs === undefined ? [] : row.sameAs;
    if (!Array.isArray(sameAs)) throw new StageError(`${manifestPath}: ${name}.sameAs must be a list`);
    for (const s of sameAs) checkRelative(s, `${manifestPath}: ${name}.sameAs`);
    files.push({name, source: row.source, sameAs, sha256: row.sha256});
  }
  if (files.length === 0) throw new StageError(`${manifestPath}: "files" is empty`);
  return files;
}

/** Every problem with the sources, as lines; empty when all are right. */
function checkSources(files, circuitsRoot) {
  const problems = [];
  for (const f of files) {
    for (const rel of [f.source, ...f.sameAs]) {
      const src = path.join(circuitsRoot, rel);
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
        problems.push(`${f.name}: source circuits/${rel} is missing`);
        continue;
      }
      const digest = sha256(src);
      if (digest !== f.sha256) problems.push(`${f.name}: circuits/${rel} has sha256 ${digest}, pinned ${f.sha256}`);
    }
  }
  return problems;
}

function checkOutDirName(outDir) {
  if (path.basename(path.resolve(outDir)) !== PACKAGED_DIR) {
    throw new StageError(`output directory must be named '${PACKAGED_DIR}', got '${outDir}'`);
  }
}

/** Every problem with a staged directory, as lines; empty when it holds exactly the files. */
function checkStaged(files, dir) {
  if (!fs.existsSync(dir)) return [`${dir} does not exist`];
  const problems = [];
  const wanted = new Set(files.map((f) => f.name));
  for (const entry of fs.readdirSync(dir)) {
    if (!wanted.has(entry)) problems.push(`${dir}/${entry} is not a packaged circuit file`);
  }
  for (const f of files) {
    const p = path.join(dir, f.name);
    if (!fs.existsSync(p)) {
      problems.push(`${f.name} is missing from ${dir}`);
      continue;
    }
    const digest = sha256(p);
    if (digest !== f.sha256) problems.push(`${dir}/${f.name} has sha256 ${digest}, pinned ${f.sha256}`);
  }
  return problems;
}

function stage({manifestPath, circuitsRoot, outDir, log = () => undefined}) {
  checkOutDirName(outDir);
  const files = readManifest(manifestPath);
  const problems = checkSources(files, circuitsRoot);
  if (problems.length) throw new StageError(`refusing to package circuit files:\n  ${problems.join('\n  ')}`);
  fs.mkdirSync(outDir, {recursive: true});
  for (const f of files) {
    const dest = path.join(outDir, f.name);
    if (fs.existsSync(dest) && sha256(dest) === f.sha256) continue;
    const tmp = `${dest}.partial`;
    fs.rmSync(tmp, {force: true});
    fs.copyFileSync(path.join(circuitsRoot, f.source), tmp);
    fs.renameSync(tmp, dest);
    log(`staged ${f.name} (${fs.statSync(dest).size} bytes) from circuits/${f.source}`);
  }
  const wanted = new Set(files.map((f) => f.name));
  for (const entry of fs.readdirSync(outDir)) {
    if (!wanted.has(entry)) {
      fs.rmSync(path.join(outDir, entry), {recursive: true, force: true});
      log(`removed ${entry}: not a packaged circuit file`);
    }
  }
  const after = checkStaged(files, outDir);
  if (after.length) throw new StageError(`staged circuit files are wrong:\n  ${after.join('\n  ')}`);
  return files;
}

function verify({manifestPath, dir}) {
  const files = readManifest(manifestPath);
  const problems = checkStaged(files, dir);
  if (problems.length) throw new StageError(`packaged circuit files are wrong:\n  ${problems.join('\n  ')}`);
  return files;
}

function repoPaths() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], {encoding: 'utf8'}).trim();
  const manifestPath = path.join(repo, 'app', 'src', 'config', 'circuitFiles.json');
  if (!fs.existsSync(manifestPath)) throw new StageError(`${repo} is not the kproof repository: no app/src/config/circuitFiles.json`);
  // KPROOF_CIRCUITS_ROOT: package from another copy of circuits/ (e.g. a `git archive` of HEAD while
  // the working tree's circuits are being rebuilt). Every file is still checked against its pin.
  const override = process.env.KPROOF_CIRCUITS_ROOT;
  if (override !== undefined && !fs.existsSync(path.join(override, 'mdl'))) throw new StageError(`KPROOF_CIRCUITS_ROOT=${override} has no mdl/ folder`);
  return {manifestPath, circuitsRoot: override ?? path.join(repo, 'circuits')};
}

function main(argv) {
  const [command, dir, ...rest] = argv;
  if (!dir || rest.length || (command !== 'stage' && command !== 'verify')) {
    console.error('usage: stage-circuit-files.js stage <out-dir> | verify <dir>');
    return 2;
  }
  try {
    const {manifestPath, circuitsRoot} = repoPaths();
    if (command === 'stage') {
      const files = stage({manifestPath, circuitsRoot, outDir: dir, log: (m) => console.log(m)});
      console.log(`circuit files: ${files.length} staged in ${dir}`);
    } else {
      const files = verify({manifestPath, dir});
      console.log(`circuit files: ${files.length} verified in ${dir}`);
    }
    return 0;
  } catch (err) {
    // "error:" makes Xcode list the line as a build error.
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

module.exports = {stage, verify, readManifest, checkSources, checkStaged, StageError, PACKAGED_DIR};

if (require.main === module) process.exit(main(process.argv.slice(2)));
