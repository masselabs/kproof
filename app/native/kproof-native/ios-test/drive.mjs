// Drives the compiled SessionKeyCore test binary: encrypts to the Swift key
// with node's RSA-OAEP (SHA-256 digest and MGF1, the parameters the verifier
// library's encryptor was shown to use by the vectors test) and checks Swift opens it.
import { spawn } from 'node:child_process';
import { constants, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const child = spawn(process.argv[2], [], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function ask(cmd) {
  child.stdin.write(`${cmd}\n`);
  return (await lines.next()).value;
}

let passed = 0;
const gen = (await ask('generate')).split(' ');
assert.equal(gen[0], 'ok');
const [, handle, spkiB64] = gen;
const pub = createPublicKey({ key: Buffer.from(spkiB64, 'base64'), format: 'der', type: 'spki' });
assert.equal(pub.asymmetricKeyDetails.modulusLength, 2048);
assert.equal(pub.asymmetricKeyDetails.publicExponent, 65537n);
passed++;

for (let i = 0; i < 20; i++) {
  const seed = randomBytes(32);
  const block = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, seed);
  const r = (await ask(`unwrap ${handle} ${block.toString('base64')}`)).split(' ');
  assert.equal(r[0], 'ok');
  assert.deepEqual(Buffer.from(r[1], 'base64'), seed);
}
passed++;

// SHA-1 OAEP (the other common default) must NOT open: the parameters really are SHA-256.
const sha1 = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, randomBytes(32));
assert.match(await ask(`unwrap ${handle} ${sha1.toString('base64')}`), /^err /);
passed++;
// A flipped bit, a short block, an unknown handle.
const good = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, randomBytes(32));
good[100] ^= 1;
assert.match(await ask(`unwrap ${handle} ${good.toString('base64')}`), /^err /);
assert.match(await ask(`unwrap ${handle} ${randomBytes(255).toString('base64')}`), /^err .*255 bytes/);
assert.match(await ask(`unwrap 00000000-0000-0000-0000-000000000000 ${good.toString('base64')}`), /^err no key/);
passed++;
// Two keys are independent; discard removes the key.
const other = (await ask('generate')).split(' ');
const toOther = publicEncrypt({ key: createPublicKey({ key: Buffer.from(other[2], 'base64'), format: 'der', type: 'spki' }), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, randomBytes(32));
assert.match(await ask(`unwrap ${handle} ${toOther.toString('base64')}`), /^err /);
assert.equal(await ask(`discard ${handle}`), 'ok 1');
assert.match(await ask(`unwrap ${handle} ${good.toString('base64')}`), /^err no key/);
passed++;

child.stdin.end();
console.log(`[OK] SessionKeyCore: ${passed} checks passed (20 round trips with node RSA-OAEP-SHA256)`);
