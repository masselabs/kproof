/// <reference types="node" />
/**
 * The whole import on the JS side, with node standing in for the native key,
 * the KProof server and the mobile ID app (idAppFake.ts). What the server is
 * sent, what is logged and when the key is discarded are asserted, not assumed.
 */
import {generateKeyPairSync} from 'crypto';
import {AppError} from '../../errors';
import {ciSlotForCheck, ciSlotOfCard} from '../../domain/ciSlot';
import {runIdImport, type IdImportDeps} from '../idImport';
import type {AttestationPort, SessionAttestation} from '../appAttestation';
import {CardMismatchError} from '../importCard';
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {fromHex, toHex, utf8Encode} from '../../domain/bytes';
import {encodeSigR1, parseSigR1} from '../../domain/sigR1';
import {fakeIdApp, fakeServer, FakeSessionKey, HOLDER, IDENTITY, ISSUER_DID, ISSUER_PUBLIC_HEX, ISSUER_SECRET, NONCE, signEntry, TRX, type IdAppScript, type ServerScript} from './idAppFake';
import type {IdImportRow} from '../../config/env';

const ROW: IdImportRow = {
  serverOrigin: 'https://server.test',
  // Two card types with distinct codes, so a request that ignores the chosen type is caught.
  services: {comrc_v1_5: 'kproof.1', comdl_v1_5: 'kproof.test-dl'},
  android: {idAppScheme: 'mobileid', idAppPackage: 'kr.go.mobileid.tbe', walletScheme: null, walletPackage: null},
  ios: {idAppScheme: 'tMobileID'},
  // A row for real users: no name + birth material (the test row is covered below).
  ciSlotPrecedence: ['name_birth_rrn', 'ci'],
};

/** An attestation port that answers from a list (null: none could be made) and records what it was asked. */
function fakeAttestation(answers: Array<SessionAttestation | null> = [null]) {
  const asked: Array<{spki: string; svcCode: string}> = [];
  let forgotten = 0;
  const port: AttestationPort = {
    async forSession({publicKeySpki, svcCode}) {
      asked.push({spki: Buffer.from(publicKeySpki).toString('base64'), svcCode});
      return answers.length > 1 ? (answers.shift() as SessionAttestation | null) : answers[0];
    },
    async forgetRegistration() {
      forgotten++;
    },
  };
  return {port, asked, forgotten: () => forgotten};
}

function setup(server: ServerScript = {}, app: IdAppScript = {}, attestation = fakeAttestation()) {
  const key = new FakeSessionKey();
  const srv = fakeServer(server);
  const idApp = fakeIdApp(app);
  const logs: string[] = [];
  const order: string[] = [];
  const sleeps: number[] = [];
  const deps: IdImportDeps = {
    row: ROW,
    fetch: async (url, init) => {
      order.push(`fetch ${String(url).replace('https://server.test', '')}`);
      return srv.fetch(url, init);
    },
    sessionKey: key,
    idApp,
    attestation: attestation.port,
    now: () => Date.parse('2026-11-06T04:30:00Z'),
    log: (m) => logs.push(m),
    whenActive: async () => {
      order.push('whenActive');
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  return {deps, key, srv, idApp, logs, order, sleeps, attestation};
}

const opts = (signal = new AbortController().signal, timeoutMs = 5_000) => ({expected: 'comrc_v1_5' as const, signal, timeoutMs});

async function refusal(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return e as AppError;
  }
  throw new Error('expected a refusal');
}

describe('a successful import', () => {
  it('sends only the public key and the credential ids, decrypts on the phone, stores the claims, discards the key', async () => {
    const {deps, key, srv, idApp, logs} = setup();
    const card = await runIdImport(deps, opts());
    expect(card.type).toBe('comrc_v1_5');
    expect(card.fields).toEqual({
      name: '홍길동',
      birth: '19900101',
      address: '서울특별시 종로구 세종대로 1',
      rrn: '9001011234567',
      ciSource: 'name_birth_rrn',
      photo: 'iVBORw0KGgo=',
      holderDid: HOLDER,
      issuerDid: ISSUER_DID,
      credentialType: 'identitycard',
      issuanceDate: '2026-01-01T00:00:00',
      expirationDate: '2036-01-01T00:00:00',
    });
    expect(card.fields.ci).toBeUndefined();
    expect(card.importedAt).toBe('2026-11-06T04:30:00.000Z');
    // The server it came through: a build for another environment refuses the card (answerFlow).
    expect(card.importedFrom).toBe(ROW.serverOrigin);
    // The credential ids are kept, so their status is asked again before every proof (answerFlow).
    expect(card.vcIds).toEqual([IDENTITY.id]);

    // The issuer's keys are asked for once, by the issuer's DID only.
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/sessions', '/sp/v1/key-blocks', '/sp/v1/revocation-checks', `/sp/v1/issuer-keys?did=${encodeURIComponent(ISSUER_DID)}`]);
    expect(card.issuerSignature?.outcome).toBe('verified');
    expect(Object.keys(srv.calls[0].body).sort()).toEqual(['publicKey', 'svcCode']);
    expect(srv.calls[0].body.svcCode).toBe('kproof.1');
    // Only the key block: the 2-byte length and one RSA block, 258 bytes. Never the encrypted body.
    expect(Object.keys(srv.calls[1].body).sort()).toEqual(['keyBlock', 'trxcode']);
    expect(srv.calls[1].body.trxcode).toBe(TRX);
    expect(Buffer.from(String(srv.calls[1].body.keyBlock), 'base64')).toHaveLength(258);
    expect(srv.calls[2].body).toEqual({trxcode: TRX, vcIds: [IDENTITY.id]});
    const sent = JSON.stringify(srv.calls);
    for (const personal of ['홍길동', '19900101', '9001011234567', '세종대로', 'iVBORw0KGgo=', HOLDER]) expect(sent).not.toContain(personal);

    expect(idApp.launched).toHaveLength(1);
    expect(key.generated).toBe(1);
    expect(key.discarded).toEqual(['h1']);
    const logged = logs.join('\n');
    for (const personal of ['홍길동', '19900101', '9001011234567', '세종대로', 'iVBORw0KGgo=', HOLDER, NONCE, TRX]) expect(logged).not.toContain(personal);
    // Which claims arrived, by name only, and whether a photo was kept: how
    // each ID's photo claim is found from a real submission.
    expect(logged).toMatch(/mobile ID import: received identitycard: [a-z+]*dlphotoimage[a-z+]*; photo kept \(starts iVBORw0K, 12 chars\)/);
  });

  it('accepts the answer as URL-safe base64 of the message too (the form some apps return)', async () => {
    const {deps} = setup({}, {base64: true});
    expect((await runIdImport(deps, opts())).fields.name).toBe('홍길동');
  });

  it('an address-update credential replaces the card\'s printed address, and every credential is checked', async () => {
    const update = {id: 'a1b2c3d4-0000-4000-8000-0000000000a2', code: 'idaddrstk', claims: {address: '부산광역시 해운대구 1'}};
    const {deps, srv} = setup({}, {credentials: [IDENTITY, update]});
    expect((await runIdImport(deps, opts())).fields.address).toBe('부산광역시 해운대구 1');
    expect(srv.calls[2].body.vcIds).toEqual([IDENTITY.id, update.id]);
  });

  it('keeps every credential id with the card, in the order they were checked', async () => {
    const update = {id: 'a1b2c3d4-0000-4000-8000-0000000000a2', code: 'idaddrstk', claims: {address: '부산광역시 해운대구 1'}};
    const {deps, srv} = setup({}, {credentials: [IDENTITY, update]});
    const card = await runIdImport(deps, opts());
    expect(card.vcIds).toEqual(srv.calls[2].body.vcIds);
  });

  it('a card with no address or photo is still a card', async () => {
    const {deps} = setup({}, {credentials: [{...IDENTITY, claims: {name: 'Kim 😀 김', birth: '20000229', ihidnum: '0002293000000'}}]});
    const card = await runIdImport(deps, opts());
    expect(card.fields).toMatchObject({name: 'Kim 😀 김', birth: '20000229', rrn: '0002293000000', ciSource: 'name_birth_rrn'});
    expect(card.fields.address).toBeUndefined();
    expect(card.fields.photo).toBeUndefined();
  });

  it('text that looks like markup or SQL is kept as data', async () => {
    const {deps} = setup({}, {credentials: [{...IDENTITY, claims: {name: "<b>홍</b>' OR 1=1 --", birth: '19900101', ihidnum: '9001011234567'}}]});
    expect((await runIdImport(deps, opts())).fields.name).toBe("<b>홍</b>' OR 1=1 --");
  });
});

describe('the server', () => {
  it('a signed request carrying another key is refused before the mobile ID app opens', async () => {
    const {deps, idApp, key} = setup({swapKey: true});
    expect((await refusal(runIdImport(deps, opts()))).detail).toMatch(/does not carry this phone's key/);
    expect(idApp.launched).toEqual([]);
    expect(key.discarded).toEqual(['h1']);
  });

  it('a signed request with another nonce is refused', async () => {
    const {deps, idApp} = setup({profileNonce: 'cd'.repeat(32)});
    expect((await refusal(runIdImport(deps, opts()))).detail).toMatch(/another nonce/);
    expect(idApp.launched).toEqual([]);
  });

  it.each([
    [{sessionStatus: 400, sessionBody: {reason: 'unknown_service'}}, 'E6008'],
    [{sessionStatus: 429, sessionBody: {reason: 'rate_limited'}}, 'E6008'],
    [{sessionStatus: 502, sessionBody: {reason: 'signing_unavailable'}}, 'E6001'],
    [{sessionStatus: 201, sessionBody: {trxcode: 'x', nonce: NONCE, m200: 'e30'}}, 'E6001'],
    [{sessionStatus: 201, sessionBody: {trxcode: TRX, nonce: 'short', m200: 'e30'}}, 'E6001'],
    [{sessionStatus: 201, sessionBody: {trxcode: TRX, nonce: NONCE, m200: '%%%'}}, 'E6001'],
    [{throwOn: 'sessions' as const}, 'E6001'],
  ])('session failure %j -> %s, key discarded', async (script, code) => {
    const {deps, key, idApp} = setup(script);
    expect((await refusal(runIdImport(deps, opts()))).code).toBe(code);
    expect(key.discarded).toEqual(['h1']);
    expect(idApp.launched).toEqual([]);
  });

  it('a revoked or paused credential is refused and nothing is returned', async () => {
    const {deps} = setup({revocation: {accepted: false, vcs: [{status: 'REMOVE', accepted: false}]}});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6009');
    expect(e.detail).toContain('REMOVE');
  });

  it.each([
    [{revocationStatus: 504, revocation: {reason: 'revocation_timeout'}}],
    [{revocationStatus: 409, revocation: {reason: 'already_checked'}}],
    [{revocationStatus: 200, revocation: {accepted: true, vcs: []}}],
    [{throwOn: 'revocation' as const}],
  ])('a status check that cannot be completed is E6010 %j', async (script) => {
    const {deps, key} = setup(script);
    expect((await refusal(runIdImport(deps, opts()))).code).toBe('E6010');
    expect(key.discarded).toEqual(['h1']);
  });
});

describe('app attestation on the session', () => {
  const IOS: SessionAttestation = {platform: 'ios', keyId: 'S0VZ', assertion: 'QVNTRVJU', challenge: 'Q0hBTEw='};
  const ANDROID: SessionAttestation = {platform: 'android', certificateChain: ['TEVBRg==', 'Uk9PVA=='], challenge: 'Q0hBTEw='};
  const refused = (reason: string) => ({status: 403, body: {error: 'x', reason}});

  it.each([[IOS], [ANDROID]])('an attestation is sent with the session exactly as produced, bound to this session\'s key and code (%j)', async (att) => {
    const a = fakeAttestation([att]);
    const {deps, srv, key} = setup({}, {}, a);
    await runIdImport(deps, opts());
    expect(srv.calls[0].body.attestation).toEqual(att);
    expect(Object.keys(srv.calls[0].body).sort()).toEqual(['attestation', 'publicKey', 'svcCode']);
    expect(a.asked).toEqual([{spki: srv.calls[0].body.publicKey, svcCode: 'kproof.1'}]);
    expect(key.discarded).toEqual(['h1']);
  });

  it('no attestation could be made: the session is sent without one and the import goes on', async () => {
    const {deps, srv} = setup({}, {}, fakeAttestation([null]));
    expect((await runIdImport(deps, opts())).type).toBe('comrc_v1_5');
    expect(srv.calls[0].body).not.toHaveProperty('attestation');
  });

  it('the server requires one and none was sent: E6011, no retry, the mobile ID app never opens, key discarded', async () => {
    const a = fakeAttestation([null]);
    const {deps, srv, idApp, key} = setup({sessionAnswers: [refused('attestation_required')]}, {}, a);
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6011');
    expect(e.detail).toBe('sessions: HTTP 403 (attestation_required, attestation not sent)');
    expect(srv.calls.filter((c) => c.path === '/sp/v1/sessions')).toHaveLength(1);
    expect(a.forgotten()).toBe(0);
    expect(idApp.launched).toEqual([]);
    expect(key.discarded).toEqual(['h1']);
  });

  it('a refused attestation is made afresh once (registration forgotten) and the import goes on when that is accepted', async () => {
    const a = fakeAttestation([IOS, {...IOS, keyId: 'TkVX'}]);
    const {deps, srv, logs} = setup({sessionAnswers: [refused('attestation_failed')]}, {}, a);
    expect((await runIdImport(deps, opts())).type).toBe('comrc_v1_5');
    const sessions = srv.calls.filter((c) => c.path === '/sp/v1/sessions');
    expect(sessions.map((c) => (c.body.attestation as {keyId: string}).keyId)).toEqual(['S0VZ', 'TkVX']);
    expect(sessions[0].body.publicKey).toBe(sessions[1].body.publicKey);
    expect(a.forgotten()).toBe(1);
    expect(logs).toContain('sessions: the app attestation was refused; attesting once more');
  });

  it('refused twice: E6011 after exactly two sessions (no loop)', async () => {
    const a = fakeAttestation([ANDROID]);
    const {deps, srv} = setup({sessionAnswers: [refused('attestation_failed'), refused('attestation_failed'), refused('attestation_failed')]}, {}, a);
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6011');
    expect(e.detail).toBe('sessions: HTTP 403 (attestation_failed, attestation sent)');
    expect(srv.calls.filter((c) => c.path === '/sp/v1/sessions')).toHaveLength(2);
    expect(a.forgotten()).toBe(1);
  });

  it('refused, and the second try could make none: E6011 (attestation_required)', async () => {
    const a = fakeAttestation([IOS, null]);
    const {deps} = setup({sessionAnswers: [refused('attestation_failed'), refused('attestation_required')]}, {}, a);
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6011');
    expect(e.detail).toContain('attestation_required, attestation not sent');
  });

  it.each([[{status: 403, body: {reason: 'forbidden'}}], [{status: 403, body: {}}], [{status: 403, body: {reason: '__proto__'}}], [{status: 403, body: {reason: 'toString'}}]])(
    'another 403 (%j) is not an attestation refusal: E6001, no retry',
    async (answer) => {
      const a = fakeAttestation([IOS]);
      const {deps, srv} = setup({sessionAnswers: [answer]}, {}, a);
      expect((await refusal(runIdImport(deps, opts()))).code).toBe('E6001');
      expect(srv.calls.filter((c) => c.path === '/sp/v1/sessions')).toHaveLength(1);
      expect(a.forgotten()).toBe(0);
    },
  );

  it('no attestation value reaches a log line', async () => {
    const a = fakeAttestation([IOS, ANDROID]);
    const {deps, logs} = setup({sessionAnswers: [refused('attestation_failed')]}, {}, a);
    await runIdImport(deps, opts());
    const logged = logs.join('\n');
    for (const v of ['S0VZ', 'QVNTRVJU', 'Q0hBTEw=', 'TEVBRg==', 'Uk9PVA==']) expect(logged).not.toContain(v);
  });
});

describe('the mobile ID app', () => {
  it.each([
    [{kind: 'cancelled' as const}, 'E6003'],
    [{kind: 'unavailable' as const, detail: 'no app'}, 'E6004'],
    [{kind: 'returned' as const, success: false, data: null}, 'E6001'],
    [{kind: 'returned' as const, success: true, data: null}, 'E6001'],
    [{kind: 'returned' as const, success: true, data: 'not a message'}, 'E6001'],
    [{kind: 'returned' as const, success: false, data: Buffer.from(JSON.stringify({type: 'mip', cmd: '900', trxcode: TRX, errcode: 20901, errmsg: 'cancel'})).toString('base64url')}, 'E6003'],
    [{kind: 'returned' as const, success: false, data: JSON.stringify({type: 'mip', cmd: '900', errcode: '90001'})}, 'E6003'],
    [{kind: 'returned' as const, success: false, data: JSON.stringify({type: 'mip', cmd: '900', errcode: 20301})}, 'E6009'],
    [{kind: 'returned' as const, success: false, data: JSON.stringify({type: 'mip', cmd: '900', errcode: 20306})}, 'E6001'],
    [{kind: 'returned' as const, success: true, data: JSON.stringify({type: 'mip', cmd: '310'})}, 'E6001'],
  ])('outcome %j -> %s, key discarded', async (outcome, code) => {
    const {deps, key, srv} = setup({}, {outcome});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe(code);
    expect(key.discarded).toEqual(['h1']);
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/sessions']);
  });

  it('an unknown failure code is named', async () => {
    const {deps} = setup({}, {outcome: {kind: 'returned', success: false, data: JSON.stringify({type: 'mip', cmd: '900', errcode: 20306})}});
    expect((await refusal(runIdImport(deps, opts()))).detail).toContain('20306');
  });

  it.each([
    // Refused from the message alone: the key block is not even sent.
    ['another transaction', (m: Record<string, unknown>) => ({...m, trxcode: '20261106133000123ABCDEF02'}), /another transaction/, false],
    ['another request nonce', (m: Record<string, unknown>) => ({...m, vp: {...(m.vp as object), nonce: 'cd'.repeat(32)}}), /another request/, false],
    ['keyType 2 (not the scheme asked for)', (m: Record<string, unknown>) => ({...m, vp: {...(m.vp as object), keyType: 2}}), /keyType 2/, false],
    ['encryptType 1', (m: Record<string, unknown>) => ({...m, vp: {...(m.vp as object), encryptType: 1}}), /encryptType 1/, false],
    ['a zero-knowledge answer', (m: Record<string, unknown>) => ({...m, vp: {...(m.vp as object), presentType: 2}}), /presentType 2/, false],
    ['no type', (m: Record<string, unknown>) => ({...m, type: undefined}), /not a mobile ID message/, false],
    // Refused once the body is open on the phone.
    ['damaged ciphertext', (m: Record<string, unknown>) => ({...m, vp: {...(m.vp as object), data: String((m.vp as {data: string}).data).slice(0, -32) + '00'.repeat(16)}}), /did not decrypt|not UTF-8|not a JSON object/, true],
    ['another holder DID', (m: Record<string, unknown>) => ({...m, vp: {...(m.vp as object), did: 'did:kr:mobileid:Other'}}), /another holder/, true],
  ])('an answer for %s is refused', async (_name, m400, detail, opened) => {
    const {deps, srv} = setup({}, {m400});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6001');
    expect(e.detail).toMatch(detail);
    expect(srv.calls.map((c) => c.path)).toEqual(opened ? ['/sp/v1/sessions', '/sp/v1/key-blocks'] : ['/sp/v1/sessions']);
  });

  it('waits until the app is in the foreground before sending the key block', async () => {
    const {deps, order} = setup();
    await runIdImport(deps, opts());
    expect(order).toEqual(['fetch /sp/v1/sessions', 'whenActive', 'fetch /sp/v1/key-blocks', 'fetch /sp/v1/revocation-checks', `fetch ${`/sp/v1/issuer-keys?did=${encodeURIComponent(ISSUER_DID)}`}`]);
  });

  it('a key block request dropped before reaching the server is sent again (twice at most) and the import completes', async () => {
    for (const drops of [1, 2]) {
      const {deps, srv, sleeps, logs} = setup({dropKeyBlocks: drops});
      expect((await runIdImport(deps, opts())).fields.name).toBe('홍길동');
      expect(srv.calls.filter((c) => c.path === '/sp/v1/key-blocks')).toHaveLength(drops + 1);
      expect(sleeps).toEqual([500, 1500].slice(0, drops));
      expect(logs.join('\n')).toContain('/sp/v1/key-blocks: network error (TypeError), trying again');
    }
  });

  it('three dropped key block requests: E6001 naming the tries, key discarded', async () => {
    const {deps, key, srv} = setup({dropKeyBlocks: 3});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6001');
    expect(e.detail).toBe('/sp/v1/key-blocks: network error (TypeError, 3 tries)');
    expect(key.discarded).toEqual(['h1']);
    expect(srv.calls.map((c) => c.path)).not.toContain('/sp/v1/revocation-checks');
  });

  it('a cancelled import stops between tries', async () => {
    const ctl = new AbortController();
    const {deps} = setup({dropKeyBlocks: 3});
    deps.sleep = async () => ctl.abort();
    expect((await refusal(runIdImport(deps, opts(ctl.signal)))).code).toBe('E6003');
  });

  it('the other requests are not sent again', async () => {
    const {deps, srv} = setup({throwOn: 'sessions'});
    await refusal(runIdImport(deps, opts()));
    expect(srv.calls).toHaveLength(1);
  });

  it.each([
    ['the server will not open it (an answer made for some other service)', {}, {encryptTo: 'other' as const}, /key-blocks: HTTP 422 \(key_block_rejected\)/],
    ['the session is already used', {keyBlockStatus: 409, keyBlockBody: {reason: 'already_opened'}}, {}, /key-blocks: HTTP 409 \(already_opened\)/],
    ['the server is down', {keyBlockStatus: 502, keyBlockBody: {reason: 'keyblock_unavailable'}}, {}, /key-blocks: HTTP 502/],
    ['the network fails', {throwOn: 'keyblocks' as const}, {}, /key-blocks: network error/],
    ['the answer is not one wrapped block', {keyBlockBody: {wrapped: 'AAAA'}}, {}, /key-blocks: malformed answer/],
    ['the answer has no wrapped block', {keyBlockBody: {}}, {}, /key-blocks: malformed answer/],
    ['the server wrapped to another key', {keyBlockWrongKey: true}, {}, /did not open with this import's key/],
  ])('opening the key block fails when %s: E6001, key discarded, nothing checked or stored', async (_name, server, app, detail) => {
    const other = new Uint8Array(generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}));
    const {deps, key, srv} = setup(server as ServerScript, (app as {encryptTo?: 'other'}).encryptTo ? {encryptTo: other} : {});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6001');
    expect(e.detail).toMatch(detail);
    expect(key.discarded).toEqual(['h1']);
    expect(srv.calls.map((c) => c.path)).not.toContain('/sp/v1/revocation-checks');
  });

  it('a holder signature over another nonce is refused', async () => {
    const {deps} = setup({}, {signedNonce: 'cd'.repeat(32)});
    expect((await refusal(runIdImport(deps, opts()))).detail).toMatch(/not over this request's nonce/);
  });

  it('no answer within the time limit is E6002; cancelling while waiting is E6003; the key goes either way', async () => {
    const slow = setup({}, {never: true});
    expect((await refusal(runIdImport(slow.deps, opts(new AbortController().signal, 50)))).code).toBe('E6002');
    expect(slow.key.discarded).toEqual(['h1']);
    const c = new AbortController();
    const waiting = setup({}, {never: true});
    const p = runIdImport(waiting.deps, opts(c.signal, 60_000));
    setTimeout(() => c.abort(), 20);
    expect((await refusal(p)).code).toBe('E6003');
    expect(waiting.key.discarded).toEqual(['h1']);
  });

  it('cancelled before it starts: nothing is generated or sent', async () => {
    const c = new AbortController();
    c.abort();
    const {deps, key, srv} = setup();
    expect((await refusal(runIdImport(deps, opts(c.signal)))).code).toBe('E6003');
    expect(key.generated).toBe(0);
    expect(srv.calls).toEqual([]);
  });

  it('a failed discard is logged, not shown, and does not hide the result', async () => {
    const {deps, key, logs} = setup();
    key.failDiscard = true;
    expect((await runIdImport(deps, opts())).fields.name).toBe('홍길동');
    expect(logs.join('\n')).toMatch(/discarding the session key failed/);
  });
});

describe('the service code follows the chosen card type', () => {
  it.each([
    ['comrc_v1_5', 'kproof.1'],
    ['comdl_v1_5', 'kproof.test-dl'],
  ] as const)('%s is requested with %s, and only that code is sent', async (expected, code) => {
    const {deps, srv} = setup({}, {credentials: [{...IDENTITY, code: expected === 'comdl_v1_5' ? 'mdriverlic' : 'identitycard'}]});
    const card = await runIdImport(deps, {...opts(), expected});
    expect(card.type).toBe(expected);
    expect(srv.calls[0].path).toBe('/sp/v1/sessions');
    expect(srv.calls[0].body.svcCode).toBe(code);
  });

  it('the two choices send different codes (a request that ignores the choice fails here)', async () => {
    const sent: unknown[] = [];
    for (const expected of ['comrc_v1_5', 'comdl_v1_5'] as const) {
      const {deps, srv} = setup({}, {credentials: [{...IDENTITY, code: expected === 'comdl_v1_5' ? 'mdriverlic' : 'identitycard'}]});
      await runIdImport(deps, {...opts(), expected});
      sent.push(srv.calls[0].body.svcCode);
    }
    expect(new Set(sent).size).toBe(2);
  });

  it.each(['comnh_v1_5', 'comdc_v1_5', 'coresidence_v1_5'] as const)('%s has no code in this row: throws naming it, nothing generated or sent', async (expected) => {
    const {deps, key, srv, idApp} = setup();
    await expect(runIdImport(deps, {...opts(), expected})).rejects.toThrow(`No service code for card type '${expected}'. Mapped: [comrc_v1_5, comdl_v1_5].`);
    expect(key.generated).toBe(0);
    expect(srv.calls).toHaveLength(0);
    expect(idApp.launched).toHaveLength(0);
  });

  it.each(['passport', '', '__proto__', 'constructor', 'COMRC_V1_5'])('unknown card type %j throws naming it, nothing sent', async (expected) => {
    const {deps, key, srv} = setup();
    await expect(runIdImport(deps, {...opts(), expected: expected as 'comrc_v1_5'})).rejects.toThrow(`Unknown card type '${expected}'`);
    expect(key.generated).toBe(0);
    expect(srv.calls).toHaveLength(0);
  });

  it('a signed request for another service code is refused before the mobile ID app opens', async () => {
    const {deps, key, idApp} = setup({profileSvcCode: 'kproof.test-dl'});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6001');
    expect(e.detail).toContain("'kproof.test-dl', not 'kproof.1'");
    expect(idApp.launched).toHaveLength(0);
    expect(key.discarded).toEqual(['h1']);
  });

  it('a signed request with no service code is refused', async () => {
    const {deps} = setup({profileSvcCode: ''});
    expect((await refusal(runIdImport(deps, opts()))).code).toBe('E6001');
  });

  it('the requested licence arriving as a resident card is E6007 naming both, and the status is not checked', async () => {
    const {deps, srv} = setup({}, {credentials: [{...IDENTITY, code: 'identitycard'}]});
    const e = await refusal(runIdImport(deps, {...opts(), expected: 'comdl_v1_5'}));
    expect(e).toBeInstanceOf(CardMismatchError);
    expect(e.code).toBe('E6007');
    expect((e as CardMismatchError).chose).toBe('comdl_v1_5');
    expect((e as CardMismatchError).received).toBe('comrc_v1_5');
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/sessions', '/sp/v1/key-blocks']);
  });
});

describe('the credentials inside', () => {
  const run = (credentials: IdAppScript['credentials'], expected: 'comrc_v1_5' | 'comdl_v1_5' = 'comrc_v1_5') => {
    const {deps, srv} = setup({}, {credentials});
    return {p: runIdImport(deps, {...opts(), expected}), srv};
  };

  it('another card than the one chosen is E6007 naming both, and the status is not checked', async () => {
    const {p, srv} = run([{...IDENTITY, code: 'mdriverlic'}]);
    const e = await refusal(p);
    expect(e).toBeInstanceOf(CardMismatchError);
    expect(e.detail).toContain('mdriverlic');
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/sessions', '/sp/v1/key-blocks']);
  });

  it('a driver\'s licence (and the test build\'s code for it) imports as one', async () => {
    for (const code of ['mdriverlic', 'devtestmdl2']) {
      const {p} = run([{...IDENTITY, code}], 'comdl_v1_5');
      expect((await p).type).toBe('comdl_v1_5');
    }
  });

  it.each(['passportcert', 'rsdcard', '', '__proto__', 'toString', 'constructor', 'IDENTITYCARD'])('credential type %j is refused by name (E6005)', async (code) => {
    const e = await refusal(run([{...IDENTITY, code}]).p);
    expect(e.code).toBe('E6005');
    expect(e.detail).toContain(`'${code}'`);
  });

  it.each([
    ['no name', {birth: '19900101'}, /'name' is missing/],
    ['empty name', {name: '  ', birth: '19900101'}, /'name' is missing/],
    ['no birth', {name: '홍길동'}, /'birth' is missing/],
    ['13th month', {name: '홍길동', birth: '19901301'}, /YYYYMMDD/],
    ['30 February', {name: '홍길동', birth: '20000230'}, /YYYYMMDD/],
    ['birth with dashes', {name: '홍길동', birth: '1990-01-01'}, /YYYYMMDD/],
    ['name over 64 bytes', {name: '가'.repeat(22), birth: '19900101'}, /'name' is longer/],
    ['address over 256 bytes', {name: '홍길동', birth: '19900101', address: '가'.repeat(86)}, /'address' is longer/],
    ['registration number not 13 digits', {name: '홍길동', birth: '19900101', ihidnum: '900101-1234567'}, /13 digits/],
  ])('%s is E6006', async (_name, claims, detail) => {
    const e = await refusal(run([{...IDENTITY, claims}]).p);
    expect(e.code).toBe('E6006');
    expect(e.detail).toMatch(detail);
  });

  it('one entry per claim (how the mobile ID app sends it) is put back together into one credential, checked once', async () => {
    const {deps, srv} = setup({}, {credentials: [IDENTITY]});
    const card = await runIdImport(deps, opts());
    expect(card.fields).toMatchObject({name: '홍길동', birth: '19900101', address: '서울특별시 종로구 세종대로 1', rrn: '9001011234567', photo: 'iVBORw0KGgo='});
    expect(srv.calls.find((c) => c.path === '/sp/v1/revocation-checks')?.body.vcIds).toEqual([IDENTITY.id]);
    // The same card sent whole (one entry) cannot prove: the circuits read one-claim entries, so it is refused.
    const whole = setup({}, {credentials: [IDENTITY], whole: true});
    const e = await refusal(runIdImport(whole.deps, opts()));
    expect(e.code).toBe('E6006');
    expect(e.detail).toMatch(/one-claim 'name' entry/);
  });

  it('keeps the name, birth and address entries exactly as signed, with r || low s and the issuer key, and nothing else', async () => {
    const {deps} = setup();
    const card = await runIdImport(deps, opts());
    const kept = card.signedClaims!;
    expect(Object.keys(kept).sort()).toEqual(['address', 'birth', 'name']);
    for (const [type, value] of [['name', '홍길동'], ['birth', '19900101'], ['address', '서울특별시 종로구 세종대로 1']] as const) {
      const claim = kept[type]!;
      expect(claim.publicKey).toBe(ISSUER_PUBLIC_HEX);
      expect(JSON.parse(claim.text).credentialSubject.privacy).toEqual([{type, value}]);
      const s = BigInt(`0x${claim.signature.slice(64)}`);
      expect(s <= p256.Point.CURVE().n / 2n).toBe(true);
      expect(p256.verify(fromHex(claim.signature), sha256(utf8Encode(claim.text)), fromHex(claim.publicKey), {prehash: false, format: 'compact'})).toBe(true);
    }
    // The registration number and the photo are never kept as signed entries.
    expect(JSON.stringify(kept)).not.toMatch(/9001011234567|iVBORw0KGgo=/);
  });

  it('a high-s issuer signature is kept in low form', async () => {
    const n = p256.Point.CURVE().n;
    // n - s is the same signature; the recovery id's parity flips with it.
    const highS = (e: Record<string, unknown>) => {
      const low = parseSigR1(signEntry(e));
      const s = n - BigInt(`0x${toHex(low.s)}`);
      return encodeSigR1({recoveryId: (low.recoveryId ^ 1) as 0 | 1 | 2 | 3, r: low.r, s: fromHex(s.toString(16).padStart(64, '0'))});
    };
    const {deps} = setup({}, {sign: highS});
    const kept = (await runIdImport(deps, opts())).signedClaims!;
    expect(BigInt(`0x${kept.name.signature.slice(64)}`) <= n / 2n).toBe(true);
  });

  it('the address entry is the one the card address came from: an address-update credential\'s, the newest', async () => {
    const update = {id: 'a1b2c3d4-0000-4000-8000-0000000000a2', code: 'idaddrstk', claims: {address: '부산광역시 해운대구 1'}};
    const {deps} = setup({}, {credentials: [IDENTITY, update]});
    const card = await runIdImport(deps, opts());
    const address = JSON.parse(card.signedClaims!.address!.text);
    expect(address.id).toBe(update.id);
    expect(address.credentialSubject.privacy).toEqual([{type: 'address', value: '부산광역시 해운대구 1'}]);
    expect(JSON.parse(card.signedClaims!.name.text).id).toBe(IDENTITY.id);
  });

  it('a card with no address keeps no address entry', async () => {
    const {deps} = setup({}, {credentials: [{...IDENTITY, claims: {name: '홍길동', birth: '19900101', ihidnum: '9001011234567'}}]});
    const card = await runIdImport(deps, opts());
    expect(card.signedClaims!.address).toBeUndefined();
    expect(Object.keys(card.signedClaims!).sort()).toEqual(['birth', 'name']);
  });

  it('entries under one id that disagree on anything but claims and signatures are refused, naming the field', async () => {
    const edit = (f: (vcs: Array<Record<string, unknown>>) => void) => (p: Record<string, unknown>) => {
      f(p.verifiableCredential as Array<Record<string, unknown>>);
      return p;
    };
    const cases: Array<[(p: Record<string, unknown>) => Record<string, unknown>, RegExp, string]> = [
      [edit((v) => { v[2].issuer = {id: 'did:kr:mobileid:OtherIssuer'}; }), /credential 2 repeats the id of credential 0 with other contents \(fields issuer; claims name \/ address\)/, 'E6006'],
      [edit((v) => { v[1].expirationDate = '2099-01-01T00:00:00'; }), /credential 1 repeats the id .*fields expirationDate/, 'E6006'],
      [edit((v) => { v[3].assertion = {code: 'mdriverlic'}; }), /credential 3 repeats the id .*fields assertion/, 'E6006'],
      // Another holder in one entry is caught by the holder check over the whole answer.
      [edit((v) => { (v[4].credentialSubject as Record<string, unknown>).id = 'did:kr:mobileid:Other'; }), /another holder|more than one holder|fields credentialSubject/, 'E6001|E6006'],
    ];
    for (const [editPresentation, detail, code] of cases) {
      const {deps, srv} = setup({}, {credentials: [IDENTITY], editPresentation});
      const e = await refusal(runIdImport(deps, opts()));
      expect(e.code).toMatch(new RegExp(`^(${code})$`));
      expect(e.detail).toMatch(detail);
      expect(srv.calls.map((c) => c.path)).not.toContain('/sp/v1/revocation-checks');
    }
  });

  it('entry limits: 64 entries are read, 65 are refused; more than 8 distinct credentials are refused', async () => {
    const many = (n: number) => (p: Record<string, unknown>) => {
      const v = p.verifiableCredential as unknown[];
      p.verifiableCredential = [...v, ...Array.from({length: n - v.length}, () => v[0])];
      return p;
    };
    expect((await runIdImport(setup({}, {editPresentation: many(64)}).deps, opts())).fields.name).toBe('홍길동');
    expect((await refusal(runIdImport(setup({}, {editPresentation: many(65)}).deps, opts()))).detail).toMatch(/more than 64 credential entries/);
  });

  it('the same credential sent twice (the same id and contents) is kept once and checked once', async () => {
    const {p, srv} = run([IDENTITY, IDENTITY]);
    expect((await p).fields.name).toBe('홍길동');
    expect(srv.calls.find((c) => c.path === '/sp/v1/revocation-checks')?.body.vcIds).toEqual([IDENTITY.id]);
  });

  it('a repeated id with other contents names fields and claim names, never a value', async () => {
    const e = await refusal(run([IDENTITY, {...IDENTITY, claims: {...IDENTITY.claims, address: '부산광역시 비밀주소'}}]).p);
    for (const value of ['홍길동', '19900101', '9001011234567', '세종대로', '부산광역시', 'iVBORw0KGgo=']) expect(e.detail).not.toContain(value);
  });

  it('boundaries: a 64-byte name and a 256-byte address are kept', async () => {
    const card = await run([{...IDENTITY, claims: {name: '가'.repeat(21) + 'a', birth: '19900101', address: '가'.repeat(85) + 'a', ihidnum: '9001011234567'}}]).p;
    expect(card.fields.name).toHaveLength(22);
  });

  it('structure: no identity credential, two of them, conflicting addresses, nine credentials, a repeated id, two holders', async () => {
    const addr = (id: string, address: string) => ({id, code: 'idaddrstk', claims: {address}});
    const cases: Array<[IdAppScript['credentials'], RegExp]> = [
      [[addr('x1', 'a')], /no identity credential/],
      [[IDENTITY, {...IDENTITY, id: 'x2'}], /two identity credentials/],
      [[IDENTITY, addr('x1', '서울'), addr('x2', '부산')], /address updates disagree/],
      [[IDENTITY, ...Array.from({length: 8}, (_, i) => addr(`x${i}`, '서울'))], /more than 8/],
      [[IDENTITY, {...addr('x1', '서울'), id: IDENTITY.id}], /credential 5 repeats the id of credential 0 with other contents \(fields assertion; claims name \/ address\)/],
      [[IDENTITY, {...IDENTITY, claims: {...IDENTITY.claims, address: '부산'}}], /repeats 'address' with another value/],
      [[IDENTITY, {...addr('x1', '서울'), holder: 'did:kr:mobileid:Other'}], /another holder|more than one holder/],
      [[{...IDENTITY, id: 'bad id with spaces'}], /no usable id/],
    ];
    for (const [creds, detail] of cases) {
      const e = await refusal(run(creds).p);
      expect(e.detail).toMatch(detail);
    }
  });
});

describe('the circuits\' ci input (registration number, then CI, else stored without one)', () => {
  const CI = `${'Ab0+/'.repeat(17)}x==`;
  const hex = (t: string) => Buffer.from(t, 'utf8').toString('hex');
  const noRrn = {name: '홍길동', birth: '19900101', address: '서울특별시 종로구 세종대로 1'};

  it('a registration number and no CI: name + birth + registration number, nothing else stored for it', async () => {
    const {deps} = setup();
    const card = await runIdImport(deps, opts());
    expect(card.fields.ciSource).toBe('name_birth_rrn');
    expect(card.fields.ci).toBeUndefined();
  });

  it('CI in the signed nonce and no registration number: the real CI, stored; a phone number after & is dropped; neither is logged', async () => {
    const {deps, logs, srv} = setup({}, {credentials: [{...IDENTITY, claims: noRrn}], signedNonce: NONCE + hex(`${CI}&01012345678`)});
    const card = await runIdImport(deps, opts());
    expect(card.fields.ciSource).toBe('ci');
    expect(card.fields.ci).toBe(CI);
    expect(JSON.stringify(card.fields)).not.toContain('01012345678');
    expect(logs.join('\n')).not.toContain(CI);
    expect(JSON.stringify(srv.calls)).not.toContain(CI);
  });

  it('a registration number AND CI: the registration number wins and the CI is not kept', async () => {
    const {deps} = setup({}, {signedNonce: NONCE + hex(CI)});
    const card = await runIdImport(deps, opts());
    expect(card.fields.ciSource).toBe('name_birth_rrn');
    expect(card.fields.ci).toBeUndefined();
  });

  it('neither a registration number nor CI: the card is stored without a ci source, and it cannot prove until imported again', async () => {
    const {deps, srv} = setup({}, {credentials: [{...IDENTITY, claims: noRrn}]});
    const card = await runIdImport(deps, opts());
    expect(card.fields).toMatchObject({name: '홍길동', birth: '19900101', address: '서울특별시 종로구 세종대로 1'});
    expect(card.fields.ciSource).toBeUndefined();
    expect(card.fields.rrn).toBeUndefined();
    expect(card.fields.ci).toBeUndefined();
    // Every credential is still checked against the chain.
    expect(srv.calls.map((c) => c.path)).toEqual(['/sp/v1/sessions', '/sp/v1/key-blocks', '/sp/v1/revocation-checks', `/sp/v1/issuer-keys?did=${encodeURIComponent(ISSUER_DID)}`]);
    // The proof screen's check says why it cannot answer; approving names E2005.
    expect(ciSlotForCheck(ROW.ciSlotPrecedence, card.fields)).toBeUndefined();
    expect(() => ciSlotOfCard(ROW.ciSlotPrecedence, card.fields)).toThrow(/ci source 'undefined'/);
  });

  describe('in a test environment, whose row accepts name + birth', () => {
    const TEST_ROW: IdImportRow = {...ROW, ciSlotPrecedence: ['name_birth_rrn', 'ci', 'name_birth_test']};

    it('neither a registration number nor CI: the card records name + birth and can prove there, not in a row for real users', async () => {
      const {deps} = setup({}, {credentials: [{...IDENTITY, claims: noRrn}]});
      const card = await runIdImport({...deps, row: TEST_ROW}, opts());
      expect(card.fields.ciSource).toBe('name_birth_test');
      expect(card.fields.rrn).toBeUndefined();
      expect(card.fields.ci).toBeUndefined();
      expect(ciSlotOfCard(TEST_ROW.ciSlotPrecedence, card.fields).bytes[0]).toBe(0x02);
      expect(ciSlotForCheck(ROW.ciSlotPrecedence, card.fields)).toBeUndefined();
    });

    it('a registration number still wins there', async () => {
      const {deps} = setup();
      const card = await runIdImport({...deps, row: TEST_ROW}, opts());
      expect(card.fields.ciSource).toBe('name_birth_rrn');
    });

    it('a registration number that is there but malformed is refused there too, never replaced by name + birth', async () => {
      const {deps} = setup({}, {credentials: [{...IDENTITY, claims: {...noRrn, ihidnum: '12345'}}]});
      const e = await refusal(runIdImport({...deps, row: TEST_ROW}, opts()));
      expect(e.code).toBe('E6006');
    });
  });

  it('a registration number that is there but malformed is still refused', async () => {
    const {deps} = setup({}, {credentials: [{...IDENTITY, claims: {...noRrn, ihidnum: '12345'}}]});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6006');
    expect(e.detail).toMatch(/not 13 digits/);
  });

  it.each([
    ['87 characters', `${'A'.repeat(85)}==`],
    ['89 characters', `${'A'.repeat(87)}==`],
    ['no padding', 'A'.repeat(88)],
    ['a character outside base64', `${'A'.repeat(85)}-==`],
    ['whitespace only', ' '.repeat(88)],
  ])('CI that is not 88 base64 characters (%s) is E6006, even when a registration number is present', async (_n, ci) => {
    for (const claims of [noRrn, IDENTITY.claims]) {
      const {deps} = setup({}, {credentials: [{...IDENTITY, claims}], signedNonce: NONCE + hex(ci)});
      const e = await refusal(runIdImport(deps, opts()));
      expect(e.code).toBe('E6006');
      expect(e.detail).toMatch(/CI is not 88/);
      expect(e.detail).not.toContain(ci.trim() === '' ? 'never' : ci);
    }
  });

  it.each([
    ['not hex', `${NONCE}zz`, /not hex/],
    ['odd hex', `${NONCE}abc`, /not hex/],
    ['not UTF-8', `${NONCE}00ff`, /not UTF-8/],
    ['the nonce not first', `00${NONCE}`, /not over this request's nonce/],
  ])('a signed nonce with %s after or around it is E6001', async (_n, signedNonce, detail) => {
    const {deps} = setup({}, {signedNonce});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6001');
    expect(e.detail).toMatch(detail);
  });

  it('an empty CI before & is treated as no CI', async () => {
    const {deps} = setup({}, {credentials: [{...IDENTITY, claims: noRrn}], signedNonce: NONCE + hex('&01012345678')});
    const card = await runIdImport(deps, opts());
    expect(card.fields.ci).toBeUndefined();
    expect(card.fields.ciSource).toBeUndefined();
  });

  it.each([
    ['a registration number for another birth date', {...noRrn, ihidnum: '9001021234567'}, /does not start with the birth date/],
    ['a name with a control character', {...noRrn, name: '홍\u0007길동', ihidnum: '9001011234567'}, /control character/],
    ['an empty registration number', {...noRrn, ihidnum: ''}, /13 digits/],
  ])('%s is E6006 and names no value', async (_n, claims, detail) => {
    const {deps} = setup({}, {credentials: [{...IDENTITY, claims}]});
    const e = await refusal(runIdImport(deps, opts()));
    expect(e.code).toBe('E6006');
    expect(e.detail).toMatch(detail);
    for (const v of ['홍', '9001', '19900101']) expect(e.detail).not.toContain(v);
  });
});

describe('the government signature on each entry (measure mode: REJECT_ON_SIGNATURE_FAILURE switched off)', () => {
  /** runIdImport with the flag off: the module reloaded with only the constant replaced. */
  function measuringImport(): typeof runIdImport {
    let fn: typeof runIdImport | undefined;
    jest.isolateModules(() => {
      jest.doMock('../issuerSignatureCheck', () => ({...jest.requireActual('../issuerSignatureCheck'), REJECT_ON_SIGNATURE_FAILURE: false}));
      fn = require('../idImport').runIdImport;
    });
    jest.dontMock('../issuerSignatureCheck');
    return fn!;
  }

  it('every entry verifies with the library\'s serialisation; the stored record names claim types, never a value', async () => {
    const {deps, logs} = setup();
    const card = await measuringImport()(deps, opts());
    const rec = card.issuerSignature!;
    expect(rec.outcome).toBe('verified');
    expect(rec.items.map((i) => i.item).sort()).toEqual(['address', 'birth', 'dlphotoimage', 'ihidnum', 'name']);
    for (const i of rec.items) {
      expect(i).toMatchObject({credential: 'identitycard', issuerDid: ISSUER_DID, candidate: 'sdk', keyMatches: true});
      expect(i.signedSha256).toMatch(/^[0-9a-f]{64}$/);
      // Lengths only: the signed text minus its claim values is the same envelope for every entry type.
      expect(i.signedBytes).toBeGreaterThan(i.envelopeBytes!);
      expect(i.envelopeBytes).toBeGreaterThan(0);
      expect(i.failure).toBeUndefined();
    }
    const stored = JSON.stringify(rec);
    for (const personal of ['홍길동', '19900101', '9001011234567', '세종대로', 'iVBORw0KGgo=', HOLDER, IDENTITY.id]) expect(stored).not.toContain(personal);
    const logged = logs.join('\n');
    expect(logged).toContain('issuer signatures verified: identitycard/');
    for (const personal of ['홍길동', '19900101', '9001011234567', '세종대로', 'iVBORw0KGgo=', HOLDER]) expect(logged).not.toContain(personal);
  });

  it('a signature that does not verify is recorded and shown, and the import still completes', async () => {
    const other = p256.utils.randomPrivateKey();
    const isAddress = (e: Record<string, unknown>) => (e.credentialSubject as {privacy: Array<{type: string}>}).privacy[0].type === 'address';
    const {deps} = setup({}, {sign: (e) => signEntry(e, isAddress(e) ? other : ISSUER_SECRET)});
    const card = await measuringImport()(deps, opts());
    expect(card.issuerSignature?.outcome).toBe('failed');
    const address = card.issuerSignature!.items.find((i) => i.item === 'address')!;
    expect(address).toMatchObject({candidate: 'none', keyMatches: false, failure: 'no_candidate'});
    expect(address.signedSha256).toBeUndefined();
  });

  it('no network for the issuer\'s keys: the import completes, recorded as unchecked (network), tried three times', async () => {
    const {deps, srv, sleeps} = setup({issuerKeys: 'throw'});
    const card = await measuringImport()(deps, opts());
    expect(card.issuerSignature?.outcome).toBe('unchecked');
    expect(card.issuerSignature!.items.every((i) => i.failure === 'network')).toBe(true);
    // One DID, asked once per try: the result is shared by every entry.
    expect(srv.calls.filter((c) => c.path.startsWith('/sp/v1/issuer-keys'))).toHaveLength(3);
    expect(sleeps.slice(-2)).toEqual([500, 1500]);
  });

  it('an issuer the chain does not know is a failure, not a pass', async () => {
    const {deps} = setup({issuerKeys: {status: 404, body: {reason: 'unknown_did'}}});
    const card = await measuringImport()(deps, opts());
    expect(card.issuerSignature?.outcome).toBe('failed');
    expect(card.issuerSignature!.items.every((i) => i.failure === 'unknown_issuer')).toBe(true);
  });
});

describe('the government signature in reject mode (REJECT_ON_SIGNATURE_FAILURE switched on)', () => {
  /** runIdImport with the flag on: the module reloaded with only the constant replaced. */
  function rejectingImport(): typeof runIdImport {
    let fn: typeof runIdImport | undefined;
    jest.isolateModules(() => {
      jest.doMock('../issuerSignatureCheck', () => ({...jest.requireActual('../issuerSignatureCheck'), REJECT_ON_SIGNATURE_FAILURE: true}));
      fn = require('../idImport').runIdImport;
    });
    jest.dontMock('../issuerSignatureCheck');
    return fn!;
  }

  /** The reloaded module has its own AppError class, so the refusal is matched by name and code. */
  async function refusedWith(p: Promise<unknown>): Promise<{code: string; detail: string}> {
    try {
      await p;
    } catch (e) {
      expect((e as Error).name).toBe('AppError');
      return e as {code: string; detail: string};
    }
    throw new Error('expected a refusal');
  }

  it('a verified ID is stored as usual', async () => {
    const {deps} = setup();
    const card = await rejectingImport()(deps, opts());
    expect(card.issuerSignature?.outcome).toBe('verified');
  });

  it('a signature that does not verify is E6012, nothing is returned, and the key is discarded', async () => {
    const other = p256.utils.randomPrivateKey();
    const {deps, key} = setup({}, {sign: (e) => signEntry(e, other)});
    const e = await refusedWith(rejectingImport()(deps, opts()));
    expect(e.code).toBe('E6012');
    expect(e.detail).toContain('no_candidate');
    expect(key.discarded).toEqual(['h1']);
  });

  it('no network for the issuer\'s keys is E6013 (try again), not an unverified card', async () => {
    const {deps} = setup({issuerKeys: 'throw'});
    const e = await refusedWith(rejectingImport()(deps, opts()));
    expect(e.code).toBe('E6013');
  });
});
