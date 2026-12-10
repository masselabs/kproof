/**
 * The app's circuit inputs against the circuits' own reference
 * (circuits/mdl/scripts/gen.mjs, see referenceInputs.ts), and every way a
 * kept card can fail before proving.
 */
import * as fs from 'fs';
import * as path from 'path';
import {buildCircuitInputs, FLAT_LENGTH, publicParts} from '../mdlInputs';
import {proofMaterial} from '../../services/proofMaterial';
import {AppError} from '../../errors';
import {toHex} from '../bytes';
import {ENTRY_MAX, HOLDER_MAX, VALUE_MAX, VC_ID_MAX, readSignedEntry, SignedEntryError} from '../signedEntry';
import {ISSUER_TREE_DEPTH} from '../issuerTree';
import {
  abiCounts,
  CIRCUIT_ID,
  edited,
  flatten,
  readToml,
  REF_NOW_MS,
  REF_VC_ID,
  referenceCard,
  referenceRequest,
  referenceTree,
  signClaim,
  sortedJson,
  type RefCircuit,
} from './referenceInputs';
import type {StoredCard} from '../../services/importCard';

const CIRCUITS: RefCircuit[] = ['age', 'ownership', 'region'];
const DAY_MS = 86_400_000;

/**
 * The reference's inputs as this app must write them. Two private values
 * differ by construction and are set to the app's here:
 * - ownership `telno`: the app answers anonymously and passes zeros (no entry
 *   carries a phone number; with disclose_flags 0 the circuit reads none);
 * - region `address_status.signature`: the identity and address entries
 *   share one credential id, so the app passes the one statement twice; the
 *   reference signed the same message twice (ECDSA signatures differ per
 *   signing, both verify).
 */
function expected(circuit: RefCircuit): string[] {
  const toml = readToml(circuit);
  if (circuit === 'ownership') toml.telno = new Array(16).fill(0);
  if (circuit === 'region') (toml.address_status as Record<string, unknown>).signature = (toml.status as Record<string, unknown>).signature;
  return flatten(circuit, toml);
}

function material(card: StoredCard, circuit: RefCircuit = 'region', tree = referenceTree(), now = REF_NOW_MS) {
  return proofMaterial(card, CIRCUIT_ID[circuit], tree, now);
}

function code(f: () => unknown): string {
  try {
    f();
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  throw new Error('did not throw');
}

describe('the circuit inputs equal the circuits reference', () => {
  test.each(CIRCUITS)('%s: every input, in ABI order', (circuit) => {
    const card = referenceCard(circuit);
    const flat = buildCircuitInputs(material(card, circuit), referenceRequest(circuit));
    expect(flat).toHaveLength(FLAT_LENGTH[CIRCUIT_ID[circuit]]);
    expect(flat).toEqual(expected(circuit));
    // For the native prover test (mopro/src/noir.rs mdl_tests): the app's own inputs.
    const out = process.env.KPROOF_WRITE_PROVER_INPUTS;
    if (out) fs.writeFileSync(path.join(out, `${CIRCUIT_ID[circuit]}_inputs.json`), JSON.stringify(flat));
  });

  test('the flat lengths are the ABI lengths: age 2917, ownership 2743, region 4731', () => {
    for (const c of CIRCUITS) expect(abiCounts(c).all).toBe(FLAT_LENGTH[CIRCUIT_ID[c]]);
    expect(FLAT_LENGTH).toEqual({mdl_kr_ownership: 2743, mdl_kr_age: 2917, mdl_kr_region: 4731});
    expect({age: abiCounts('age').public, ownership: abiCounts('ownership').public, region: abiCounts('region').public}).toEqual({age: 131, ownership: 132, region: 131});
  });

  test("the buffer sizes are the library's", () => {
    const lib = fs.readFileSync(path.resolve(__dirname, '../../../../circuits/mdl/kr-issuer-sig/src/lib.nr'), 'utf8');
    const global = (name: string) => {
      const m = new RegExp(`pub global ${name}: u32 = (\\d+);`).exec(lib);
      if (m === null) throw new Error(`lib.nr has no ${name}`);
      return Number(m[1]);
    };
    expect(ENTRY_MAX).toEqual({name: global('NAME_ENTRY_MAX'), birth: global('BIRTH_ENTRY_MAX'), address: global('ADDRESS_ENTRY_MAX')});
    expect(VALUE_MAX).toEqual({name: global('NAME_MAX'), birth: global('BIRTH_LEN'), address: global('ADDRESS_MAX')});
    expect(HOLDER_MAX).toBe(global('HOLDER_MAX'));
    expect(VC_ID_MAX).toBe(global('VC_ID_MAX'));
    expect(ISSUER_TREE_DEPTH).toBe(global('ISSUER_TREE_DEPTH'));
  });

  test('the nullifiers depend on the scope; the holder nullifier on the DID only', () => {
    const m = material(referenceCard('region'));
    const a = publicParts(m, 'a');
    const b = publicParts(m, 'b');
    expect(toHex(a.nullifierNameBirth)).not.toBe(toHex(b.nullifierNameBirth));
    expect(toHex(a.nullifierHolder)).not.toBe(toHex(b.nullifierHolder));
    expect(toHex(a.nullifierNameBirth)).not.toBe(toHex(a.nullifierHolder));
  });

  test('a region request picks level and flags from its first region', () => {
    const m = material(referenceCard('region'));
    const flat = buildCircuitInputs(m, {circuitId: 'mdl_kr_region', scope: 's', regions: [{area: '경기도 성남시 분당구', dong: '가상동', complex: '가상마을', building: '101동'}]});
    // After the public head (131) and the three entries come level and the three flags.
    const at = 131 + 2 * (ENTRY_MAX.name + 144) + (ENTRY_MAX.address + 144);
    expect(flat.slice(at, at + 4)).toEqual(['3', '1', '1', '1']);
  });
});

describe('a card the circuit would refuse is refused before proving', () => {
  const card = referenceCard('region');
  const claims = card.signedClaims!;

  test('the material is valid on the KST day: 2026-12-10 00:30 KST is still 20261210, 2026-12-09 23:30 KST is not', () => {
    expect(material(card, 'region', referenceTree(), Date.parse('2026-12-09T15:30:00Z')).validOn).toBe(20261210);
    // The statement window is 20261210 only, so the KST day before is outside it.
    expect(code(() => material(card, 'region', referenceTree(), Date.parse('2026-12-09T14:30:00Z')))).toBe('E2007');
  });

  test('an old card without kept entries: import again (E2005)', () => {
    const {signedClaims: _drop, ...old} = card;
    expect(code(() => material(old as StoredCard))).toBe('E2005');
  });

  test('no status statement, or none for the credential: E2008 / E2005', () => {
    const {statusStatement: _s, ...none} = card;
    expect(code(() => material(none as StoredCard))).toBe('E2008');
    expect(code(() => material({...card, vcIds: ['another-credential']}))).toBe('E2005');
  });

  test('a statement whose window does not hold today (expired or not yet valid): E2007', () => {
    expect(code(() => material(card, 'region', referenceTree(), REF_NOW_MS + DAY_MS))).toBe('E2007');
    expect(code(() => material(card, 'region', referenceTree(), REF_NOW_MS - DAY_MS))).toBe('E2007');
  });

  test('an issuer key that is not in the accepted tree: E2010', () => {
    expect(code(() => material(card, 'region', referenceTree(false)))).toBe('E2010');
  });

  test('a kept text altered after signing, or a field that no longer matches it: E2005', () => {
    const forged = {...claims.name, text: claims.name.text.replace('홍길동', '홍길순')};
    expect(code(() => material({...card, signedClaims: {...claims, name: forged}}))).toBe('E2005');
    expect(code(() => material({...card, fields: {...card.fields, name: '홍길순'}}))).toBe('E2005');
    expect(code(() => material({...card, fields: {...card.fields, birth: '19850616'}}))).toBe('E2005');
  });

  test('an entry that expired before today: E2011', () => {
    const old = edited(claims.birth, (e) => void (e.expirationDate = '2026-12-09T23:59:59'));
    expect(code(() => material({...card, signedClaims: {...claims, birth: old}}))).toBe('E2011');
    // Expiring today is still valid today.
    const today = edited(claims.birth, (e) => void (e.expirationDate = '2026-12-10T00:00:00'));
    expect(material({...card, signedClaims: {...claims, birth: today}}).birth.entry.expiry).toBe(20261210);
  });

  test('a text longer than its buffer is refused, never truncated (E2010)', () => {
    const fill = (claim: typeof claims.name, total: number) => {
      const base = edited(claim, (e) => void (e.issuer.desc = ''));
      const extra = total - Buffer.byteLength(base.text);
      return edited(claim, (e) => void (e.issuer.desc = 'x'.repeat(extra)));
    };
    const exact = fill(claims.name, ENTRY_MAX.name);
    expect(Buffer.byteLength(exact.text)).toBe(ENTRY_MAX.name);
    const m = material({...card, signedClaims: {...claims, name: exact}});
    expect(m.name.entry.len).toBe(ENTRY_MAX.name);
    const over = fill(claims.name, ENTRY_MAX.name + 1);
    expect(code(() => material({...card, signedClaims: {...claims, name: over}}))).toBe('E2010');
    expect(() => readSignedEntry(over, 'name')).toThrow(SignedEntryError);
    const addressExact = fill(claims.address!, ENTRY_MAX.address);
    expect(material({...card, signedClaims: {...claims, address: addressExact}}).address!.entry.len).toBe(ENTRY_MAX.address);
    const addressOver = fill(claims.address!, ENTRY_MAX.address + 1);
    expect(code(() => material({...card, signedClaims: {...claims, address: addressOver}}))).toBe('E2010');
  });

  test('a high-s signature is accepted and given to the circuit in low form', () => {
    const high = signClaim(claims.name.text, true);
    expect(high.signature).not.toBe(claims.name.signature);
    const low = material({...card, signedClaims: {...claims, name: signClaim(claims.name.text)}});
    const fromHigh = material({...card, signedClaims: {...claims, name: high}});
    expect(toHex(fromHigh.name.entry.signature)).toBe(toHex(low.name.entry.signature));
    const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
    expect(BigInt(`0x${toHex(fromHigh.name.entry.signature.subarray(32))}`) <= n / 2n).toBe(true);
  });

  test('hostile text: an "id" or a subject inside a value or the issuer name moves no offset', () => {
    // Inside a value, quotes need JSON escaping: the circuit reads raw bytes, so such a value is refused.
    const quoted = edited(claims.address!, (e) => void (e.credentialSubject.privacy[0].value = 'x","id":"evil","issuanceDate":"'));
    expect(() => readSignedEntry(quoted, 'address')).toThrow(expect.objectContaining({kind: 'needs_escaping'}));
    // Inside the issuer's own fields (escaped there), the offsets are still the real ones.
    const hostile = edited(claims.name, (e) => {
      e.issuer.name = ',"id":"evil","issuanceDate":"';
      e.assertion.name = ',"credentialSubject":{"id":"did:evil","privacy":[{"type":"name","value":"evil"}]}';
    });
    const plain = readSignedEntry(claims.name, 'name');
    const read = readSignedEntry(hostile, 'name');
    expect(read.vcId).toBe(REF_VC_ID);
    expect(Buffer.from(read.value).toString()).toBe('홍길동');
    expect(Buffer.from(read.holder).toString()).toBe(Buffer.from(plain.holder).toString());
    expect(read.subjectAt).toBeGreaterThan(plain.subjectAt);
  });

  test('the reference texts are the sorted serialization these tests re-sign', () => {
    for (const c of [claims.name, claims.birth, claims.address!]) expect(sortedJson(JSON.parse(c.text))).toBe(c.text);
  });

  test('name and birth from two credentials, or entries naming two holders: E2010', () => {
    const other = edited(claims.birth, (e) => void (e.id = 'a1b2c3d4-0000-4000-8000-0000000000ff'));
    expect(code(() => material({...card, vcIds: [REF_VC_ID, 'a1b2c3d4-0000-4000-8000-0000000000ff'], signedClaims: {...claims, birth: other}}))).toBe('E2010');
    const holder = edited(claims.address!, (e) => void (e.credentialSubject.id = 'did:kr:mobileid:AnotherHolder'));
    expect(code(() => material({...card, signedClaims: {...claims, address: holder}}))).toBe('E2010');
  });

  test('an address from another credential takes that credential\'s statement', () => {
    const id = 'a1b2c3d4-0000-4000-8000-0000000000b2';
    const moved = edited(claims.address!, (e) => void (e.id = id));
    const st = card.statusStatement!;
    const twoIds = {...card, vcIds: [REF_VC_ID, id], statusStatement: {...st, signatures: [st.signatures[0], st.signatures[0]]}, signedClaims: {...claims, address: moved}};
    expect(material(twoIds).address!.entry.vcId).toBe(id);
    // A statement that does not cover the address credential: E2005.
    expect(code(() => material({...twoIds, vcIds: [REF_VC_ID]}))).toBe('E2005');
  });

  test('region: an address without its signed entry cannot prove (E2010); no address at all is left to the circuit', () => {
    const {address: _a, ...noAddressClaim} = claims;
    expect(code(() => material({...card, signedClaims: noAddressClaim}))).toBe('E2010');
    const {address: _f, ...fields} = card.fields;
    const m = material({...card, fields, signedClaims: noAddressClaim});
    expect(m.address).toBeUndefined();
    expect(() => buildCircuitInputs(m, referenceRequest('region'))).toThrow(/address/);
    // Age and ownership never read the address entry.
    expect(material({...card, signedClaims: noAddressClaim}, 'age').address).toBeUndefined();
  });
});
