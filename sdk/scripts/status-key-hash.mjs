#!/usr/bin/env node
// The status key hash (the circuits' `status_key` public input) of a status
// public key, and a check of the constants in src/circuits.ts against what
// each environment publishes.
//
//   node sdk/scripts/status-key-hash.mjs <04-x-y hex>   # print its hash
//   node sdk/scripts/status-key-hash.mjs --check        # fetch every environment's
//        GET <relayUrl>/sp/v1/status-key; exit 1 unless publicKey and hash in
//        NETWORKS are what it publishes and what it hashes to
//
// Node 24 (type stripping) imports the TypeScript sources directly.
import { createPublicKey } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sdk = join(dirname(fileURLToPath(import.meta.url)), '..');
const { NETWORKS } = await import(join(sdk, 'src', 'circuits.ts'));
const { statusKeyHash } = await import(join(sdk, 'src', 'statusKeyHash.ts'));

/** Throws unless `hex` is an uncompressed point on P-256. */
function assertOnCurve(hex) {
  const raw = Buffer.from(hex.replace(/^0x/, ''), 'hex');
  createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
}

const args = process.argv.slice(2);
if (args.length !== 1) {
  console.error('usage: status-key-hash.mjs <04-x-y hex> | --check');
  process.exit(2);
}

if (args[0] !== '--check') {
  const hash = await statusKeyHash(args[0]);
  assertOnCurve(args[0]);
  console.log(hash);
  process.exit(0);
}

let failed = 0;
for (const [env, network] of Object.entries(NETWORKS)) {
  const url = `${network.relayUrl}/sp/v1/status-key`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}`);
  const { publicKey } = await res.json();
  if (typeof publicKey !== 'string') throw new Error(`${url} has no publicKey`);
  assertOnCurve(publicKey);
  const hash = await statusKeyHash(publicKey);
  const keyOk = publicKey.toLowerCase() === network.statusKey.publicKey;
  const hashOk = hash === network.statusKey.hash;
  if (!keyOk || !hashOk) failed++;
  console.log(`${env}: ${url}\n  published key ${keyOk ? 'matches' : `DIFFERS: ${publicKey}`}\n  hash ${hash} ${hashOk ? 'matches' : `DIFFERS from ${network.statusKey.hash}`}`);
}
process.exit(failed ? 1 : 0);
