/**
 * The `status_key` public input for a published status public key:
 * Poseidon2([2, x_hi, x_lo, y_hi, y_lo]) over BN254, where x and y are the
 * P-256 coordinates split into 16-byte big-endian halves and 2 is the tag that
 * keeps the value apart from the issuer-tree leaves (0) and nodes (1)
 * (circuits/mdl/kr-issuer-sig, `status_key_hash`).
 *
 * Not part of the package index: the hashes the SDK compares with are
 * constants in `NETWORKS`; this computes them (scripts/status-key-hash.mjs)
 * and lets the tests hold the constants to the published keys. It loads
 * `@aztec-foundation/bb.js` on first use, in-process WebAssembly (the native
 * backend can deadlock, see circuits/mdl/scripts/signed-entries.mjs).
 */

const PUBLIC_KEY_RE = /^04[0-9a-fA-F]{128}$/;

type Poseidon = (inputs: Uint8Array[]) => Uint8Array;
let poseidonPromise: Promise<Poseidon> | undefined;

async function poseidon2(): Promise<Poseidon> {
  poseidonPromise ??= (async () => {
    const { BarretenbergSync, BackendType } = await import('@aztec-foundation/bb.js');
    const api = await BarretenbergSync.new({ backend: BackendType.Wasm });
    return (inputs: Uint8Array[]) => api.poseidon2Hash({ inputs }).hash;
  })();
  return poseidonPromise;
}

const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));

/** A 16-byte half as a 32-byte big-endian field element. */
function field(half: Uint8Array): Uint8Array {
  const out = new Uint8Array(32);
  out.set(half, 16);
  return out;
}

/**
 * The status key hash, 0x + 64 lowercase hex, of an uncompressed P-256 public
 * key `04 ‖ x ‖ y` in hex (with or without 0x). Throws on anything else.
 */
export async function statusKeyHash(publicKeyHex: string): Promise<string> {
  const hex = publicKeyHex.startsWith('0x') ? publicKeyHex.slice(2) : publicKeyHex;
  if (!PUBLIC_KEY_RE.test(hex)) throw new Error(`a status public key is 04 ‖ x ‖ y, 65 bytes of hex; got '${publicKeyHex}'`);
  const raw = hexToBytes(hex);
  const x = raw.subarray(1, 33);
  const y = raw.subarray(33, 65);
  const tag = new Uint8Array(32);
  tag[31] = 2;
  const hash = (await poseidon2())([tag, field(x.subarray(0, 16)), field(x.subarray(16)), field(y.subarray(0, 16)), field(y.subarray(16))]);
  return '0x' + Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
