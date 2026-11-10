/// <reference types="node" />
/**
 * The submission decryptor against ciphertexts made by the mobile ID
 * verifier library's own encryptor (keyType 3, encryptType 2), with a
 * throwaway key. The committed fixture is regenerated, and a fresh set is
 * checked, by kproof-dev/scripts/check-submission-cipher.sh; set
 * KPROOF_SUBMISSION_VECTORS to a file to run against another set.
 *
 * The key block opener here stands in for the server: node's RSA-OAEP
 * (SHA-256 for the hash and MGF1) with the vectors' key, then SHA-512 of the
 * seed split into key and IV -- what the server's sidecar answers.
 */
import {constants, createHash, createPrivateKey, privateDecrypt} from 'crypto';
import {readFileSync} from 'fs';
import {join} from 'path';
import {KEY_BLOCK_BYTES, openSubmissionData, RSA_BLOCK_BYTES, type OpenKeyBlock} from '../submissionCipher';
import {AppError} from '../../errors';

interface Vector {
  name: string;
  keyType: number;
  encryptType: number;
  plaintextBase64?: string;
  plaintextSha256: string;
  dataHex: string;
}
interface Vectors {
  privateKeyPkcs8Base64: string;
  cases: Vector[];
}

const file = process.env.KPROOF_SUBMISSION_VECTORS ?? join(__dirname, 'fixtures', 'submission-vectors.json');
const vectors: Vectors = JSON.parse(readFileSync(file, 'utf8'));
const key = createPrivateKey({key: Buffer.from(vectors.privateKeyPkcs8Base64, 'base64'), format: 'der', type: 'pkcs8'});

let unwrapCalls = 0;
const sent: Uint8Array[] = [];
const unwrap: OpenKeyBlock = async (keyBlock) => {
  unwrapCalls++;
  sent.push(keyBlock);
  const b = Buffer.from(keyBlock);
  if (b.length !== KEY_BLOCK_BYTES || b.readUInt16BE(0) !== RSA_BLOCK_BYTES) throw new Error(`a key block of ${b.length} bytes`);
  const seed = privateDecrypt({key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, b.subarray(2));
  return new Uint8Array(createHash('sha512').update(seed).digest().subarray(0, 48));
};

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function refusal(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return e as AppError;
  }
  throw new Error('expected a refusal');
}

describe('submission vectors from the verifier library', () => {
  it('there are vectors, including empty, block-boundary, UTF-8 and photo-sized plaintexts', () => {
    const names = vectors.cases.map((c) => c.name);
    expect(vectors.cases.length).toBeGreaterThanOrEqual(8);
    expect(names).toEqual(expect.arrayContaining(['empty', '16 bytes (one full block)', 'synthetic submission']));
  });

  it.each(vectors.cases.map((c) => [c.name, c] as const))('%s opens byte for byte', async (_name, c) => {
    const plain = await openSubmissionData(c.dataHex, c.keyType, c.encryptType, unwrap);
    expect(sha256(plain)).toBe(c.plaintextSha256);
    if (c.plaintextBase64 !== undefined) expect(Buffer.from(plain).toString('base64')).toBe(c.plaintextBase64);
  });

  it('only the key block is handed out, never the encrypted body', async () => {
    for (const c of vectors.cases) {
      sent.length = 0;
      await openSubmissionData(c.dataHex, c.keyType, c.encryptType, unwrap);
      expect(sent).toHaveLength(1);
      expect(sent[0].length).toBe(KEY_BLOCK_BYTES);
      expect(Buffer.from(sent[0]).toString('hex')).toBe(c.dataHex.slice(0, KEY_BLOCK_BYTES * 2));
    }
  });

  it('upper-case hex opens too', async () => {
    const c = vectors.cases[1];
    expect(sha256(await openSubmissionData(c.dataHex.toUpperCase(), 3, 2, unwrap))).toBe(c.plaintextSha256);
  });
});

describe('what is refused, without asking the key module when the shape is already wrong', () => {
  const good = vectors.cases.find((c) => c.name === 'synthetic submission')!;

  it('other schemes are refused by name', async () => {
    unwrapCalls = 0;
    for (const [kt, et] of [[2, 2], [-1, 2], [0, 2], [3, 1], [3, 0], ['3', 2], [3, '2'], [undefined, 2], [3, null]] as const) {
      const e = await refusal(openSubmissionData(good.dataHex, kt, et, unwrap));
      expect(e.code).toBe('E6001');
      expect(e.detail).toMatch(/keyType|encryptType/);
    }
    expect(unwrapCalls).toBe(0);
  });

  it('malformed data', async () => {
    unwrapCalls = 0;
    const cases: unknown[] = [undefined, null, '', 5, 'zz', 'abc', `0x${good.dataHex}`, ` ${good.dataHex}`, `${good.dataHex}\n`,
      '0100', `0100${'00'.repeat(RSA_BLOCK_BYTES)}`, `0080${good.dataHex.slice(4)}`, `0200${good.dataHex.slice(4)}`,
      good.dataHex.slice(0, -2), 'a'.repeat(4 * 1024 * 1024 * 2 + 2)];
    for (const d of cases) {
      const e = await refusal(openSubmissionData(d, 3, 2, unwrap));
      expect(e.code).toBe('E6001');
    }
    expect(unwrapCalls).toBe(0);
  });

  it('a key block the server will not open, key material of the wrong size, or a flipped bit, does not open', async () => {
    const other: OpenKeyBlock = async () => {
      throw new Error('OAEP decoding error');
    };
    expect((await refusal(openSubmissionData(good.dataHex, 3, 2, other))).detail).toMatch(/key block did not open/);
    // A refusal the opener already phrased (the server's answer) passes through as it is.
    const refused: OpenKeyBlock = async () => {
      throw new AppError('E6001', 'key-blocks: HTTP 422 (key_block_rejected)');
    };
    expect((await refusal(openSubmissionData(good.dataHex, 3, 2, refused))).detail).toBe('key-blocks: HTTP 422 (key_block_rejected)');
    for (const n of [0, 32, 47, 49, 64]) {
      const wrongSize: OpenKeyBlock = async () => new Uint8Array(n);
      expect((await refusal(openSubmissionData(good.dataHex, 3, 2, wrongSize))).detail).toMatch(new RegExp(`${n} bytes, not 48`));
    }
    // Flip the last ciphertext byte: the padding check catches it (or the text is garbage, never silently the original).
    const last = good.dataHex.slice(-2);
    const flipped = good.dataHex.slice(0, -2) + (last === 'ff' ? '00' : 'ff');
    try {
      const out = await openSubmissionData(flipped, 3, 2, unwrap);
      expect(sha256(out)).not.toBe(good.plaintextSha256);
    } catch (e) {
      expect((e as AppError).detail).toMatch(/did not decrypt/);
    }
  });

  it('the key material the opener returns is wiped after use', async () => {
    let seen: Uint8Array | null = null;
    const keep: OpenKeyBlock = async (b) => {
      seen = await unwrap(b);
      return seen;
    };
    await openSubmissionData(good.dataHex, 3, 2, keep);
    expect(Array.from(seen!).every((x) => x === 0)).toBe(true);
  });
});
