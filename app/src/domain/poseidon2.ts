/**
 * Poseidon2 over the BN254 scalar field, as the circuits hash with it:
 * noir-lang/poseidon v0.4.0 `Poseidon2::hash(inputs, n)` (vendored at
 * circuits/deps/poseidon), a sponge of rate 3 and capacity 1 whose initial
 * capacity word is n * 2^64, over the width-4 permutation of
 * poseidon2Constants.ts. bb.js `poseidon2Hash` computes the same function.
 *
 * Plain BigInt arithmetic: Hermes has BigInt and no WebAssembly. The issuer
 * tree needs a few dozen hashes per proof, so speed is not a concern here.
 */
import {INTERNAL_MATRIX_DIAGONAL, ROUND_CONSTANTS} from './poseidon2Constants';

/** The BN254 scalar field modulus (Noir's Field). */
export const FIELD_MODULUS = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;

const P = FIELD_MODULUS;
const DIAG = INTERNAL_MATRIX_DIAGONAL.map((h) => BigInt(`0x${h}`));
const RC = ROUND_CONSTANTS.map((round) => round.map((h) => BigInt(`0x${h}`)));
const ROUNDS_F = 8;
const ROUNDS_P = 56;
const RATE = 3;
const TWO_POW_64 = 1n << 64n;

if (DIAG.length !== 4 || RC.length !== ROUNDS_F + ROUNDS_P || RC.some((r) => r.length !== 4)) {
  throw new Error('poseidon2Constants.ts does not hold 4 diagonal values and 64 rounds of 4 constants');
}

function sbox(x: bigint): bigint {
  const s = (x * x) % P;
  return (((s * s) % P) * x) % P;
}

/** The external 4x4 matrix, in barretenberg's addition chain. */
function external(s: bigint[]): void {
  const t0 = s[0] + s[1];
  const t1 = s[2] + s[3];
  const t2 = s[1] + s[1] + t1;
  const t3 = s[3] + s[3] + t0;
  const t4 = 4n * t1 + t3;
  const t5 = 4n * t0 + t2;
  const t6 = t3 + t5;
  const t7 = t2 + t4;
  s[0] = t6 % P;
  s[1] = t5 % P;
  s[2] = t7 % P;
  s[3] = t4 % P;
}

function internal(s: bigint[]): void {
  const sum = s[0] + s[1] + s[2] + s[3];
  for (let i = 0; i < 4; i++) s[i] = (s[i] * DIAG[i] + sum) % P;
}

/** The width-4 permutation (Noir's `poseidon2_permutation`). Inputs must be field elements. */
export function poseidon2Permutation(input: readonly bigint[]): bigint[] {
  if (input.length !== 4) throw new Error(`the permutation takes 4 field elements, got ${input.length}`);
  const s = input.map((x) => {
    if (x < 0n || x >= P) throw new Error('a permutation input is not a field element');
    return x;
  });
  external(s);
  const half = ROUNDS_F / 2;
  for (let r = 0; r < half; r++) {
    for (let i = 0; i < 4; i++) s[i] = sbox((s[i] + RC[r][i]) % P);
    external(s);
  }
  for (let r = half; r < half + ROUNDS_P; r++) {
    s[0] = sbox((s[0] + RC[r][0]) % P);
    internal(s);
  }
  for (let r = half + ROUNDS_P; r < ROUNDS_F + ROUNDS_P; r++) {
    for (let i = 0; i < 4; i++) s[i] = sbox((s[i] + RC[r][i]) % P);
    external(s);
  }
  return s;
}

/** `Poseidon2::hash(inputs, inputs.length)`. Every input must be a field element (0 <= x < p). */
export function poseidon2Hash(inputs: readonly bigint[]): bigint {
  for (const x of inputs) {
    if (typeof x !== 'bigint' || x < 0n || x >= P) throw new Error('a Poseidon2 input is not a field element');
  }
  const n = inputs.length;
  let state: bigint[] = [0n, 0n, 0n, (BigInt(n) * TWO_POW_64) % P];
  const full = Math.floor(n / RATE);
  for (let c = 0; c < full; c++) {
    for (let i = 0; i < RATE; i++) state[i] = (state[i] + inputs[c * RATE + i]) % P;
    state = poseidon2Permutation(state);
  }
  const rest = n % RATE;
  for (let i = 0; i < rest; i++) state[i] = (state[i] + inputs[full * RATE + i]) % P;
  if (n === 0 || rest !== 0) state = poseidon2Permutation(state);
  return state[0];
}
