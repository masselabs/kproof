import { describe, expect, it } from 'vitest';
import type { RequestStatus, VerifyOutcome } from '@kproof/sdk';
import { CIRCUITS, InputError, NETWORKS, RelayError, type CircuitId } from '@kproof/sdk';
import { STATUS_TEXT, contractVerdict, renderResult, seconds, statusText, verdictOf } from '../view';
import { createVerifier, type Step, type Verification } from '../verification';
import { verifierContract } from '../contract';
import { APP_ERROR, CHECK_LABEL, checkLabel, describeError } from '../messages';
import { CHOICES, lookupChoice } from '../choices';

const RID = '30924642-c99c-4349-b0bb-09e5641fe281';
const completed: RequestStatus = {
  requestId: RID, status: 'completed', circuit: 'mdl_kr_age',
  proof: '0x' + 'ab'.repeat(9920), publicInputs: Array.from({ length: 131 }, () => '0x' + '0'.repeat(64)),
};
const outcome = (valid: boolean, onChain = true): VerifyOutcome => ({
  valid,
  checks: [
    { name: 'scope', ok: true, detail: 'matches the request' },
    ...(onChain ? [{ name: 'on_chain' as const, ok: valid, detail: valid ? 'verifier returned true' : 'verifier returned 0x0' }] : []),
  ],
  nullifier: '0x' + '12'.repeat(32),
  nullifierHolder: '0x' + '34'.repeat(32),
  issuerVerified: valid,
  network: { chainId: 91342, verifier: '0x9432c87835c23d0a1dd88d1ba9f2b1996805b794' },
});
const CONTRACT = verifierContract('staging', 'mdl_kr_age');
const checking = { state: 'checking' } as const;
const v = (offChain: Step<{ valid: boolean; ms: number }>, answer: Step<VerifyOutcome>): Verification => ({ contract: CONTRACT, offChain, answer });
const passed = v({ state: 'done', value: { valid: true, ms: 123 } }, { state: 'done', value: outcome(true) });

/** The text of the dd beside the dt with this label. */
function line(box: HTMLElement, label: string): { text: string; tone: string } {
  const dt = Array.from(box.querySelectorAll('dt')).find((d) => d.textContent === label);
  if (!dt) throw new Error(`no row '${label}' in: ${box.textContent}`);
  const dd = dt.nextElementSibling as HTMLElement;
  return { text: dd.textContent ?? '', tone: dd.className };
}

describe('renderResult', () => {
  it('never turns server text into markup', () => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>';
    const box = renderResult(document, { requestId: RID, status: 'error', error: hostile, errorCode: 'E2007' });
    expect(box.querySelector('img, script')).toBeNull();
    expect(box.textContent).toContain(hostile);
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it('a completed answer shows its size and says it is being checked until the SDK answers', () => {
    const box = renderResult(document, completed);
    expect(box.className).toBe('result result-checking');
    expect(box.textContent).toContain('9,920바이트');
    expect(box.textContent).toContain('131개');
    expect(box.textContent).toContain('검증하는 중');
  });

  it('a verified answer shows both verifications, the chain and the contract, then the other checks', () => {
    const box = renderResult(document, completed, passed);
    expect(box.className).toBe('result result-verified');
    expect(box.textContent).toContain('증명을 검증했습니다.');
    expect(box.querySelector('h3')?.textContent).toBe('검증');
    expect(line(box, '오프체인 검증 (이 브라우저)')).toEqual({ text: '통과 · 0.12초', tone: 'pass' });
    expect(line(box, '온체인 검증')).toEqual({ text: '통과', tone: 'pass' });
    expect(line(box, '체인').text).toBe('GIWA Sepolia (91342)');
    expect(line(box, '서비스 범위')).toEqual({ text: '통과 · matches the request', tone: 'pass' });
    expect(line(box, '중복 확인 값 (이름·생년월일)').text).toBe('0x' + '12'.repeat(32));
    expect(line(box, '중복 확인 값 (신분증 소지자)').text).toBe('0x' + '34'.repeat(32));
    // The on-chain check is the headline line, not repeated among the others.
    expect(Array.from(box.querySelectorAll('dt')).filter((d) => d.textContent === '온체인 검증')).toHaveLength(1);
    expect(box.textContent).not.toContain('정부 서명');
  });

  it('shows each nullifier the SDK read, and no row for one it could not read', () => {
    const only = v({ state: 'done', value: { valid: true, ms: 1 } }, { state: 'done', value: { ...outcome(true), nullifierHolder: undefined } });
    const box = renderResult(document, completed, only);
    expect(line(box, '중복 확인 값 (이름·생년월일)').text).toBe('0x' + '12'.repeat(32));
    expect(box.textContent).not.toContain('중복 확인 값 (신분증 소지자)');
    const { nullifier: _n, nullifierHolder: _h, ...none } = outcome(true);
    const neither = renderResult(document, completed, v({ state: 'done', value: { valid: true, ms: 1 } }, { state: 'done', value: none }));
    expect(neither.textContent).not.toContain('중복 확인 값');
  });

  it('labels the issuer root, status key and proof date checks', () => {
    const value: VerifyOutcome = {
      ...outcome(true),
      checks: [
        { name: 'issuer_root', ok: true, detail: '0x' + '25'.repeat(32) },
        { name: 'status_key', ok: false, detail: 'status key 0x00 is not the one' },
        { name: 'valid_on', ok: true, detail: '20261210 (today in Korea)' },
      ],
    };
    const box = renderResult(document, completed, v({ state: 'done', value: { valid: true, ms: 1 } }, { state: 'done', value }));
    expect(line(box, '발급 기관 키')).toEqual({ text: '통과 · 0x' + '25'.repeat(32), tone: 'pass' });
    expect(line(box, '상태 확인 키')).toEqual({ text: '실패 · status key 0x00 is not the one', tone: 'fail' });
    expect(line(box, '증명 날짜').text).toBe('통과 · 20261210 (today in Korea)');
  });

  it('both lines say they are checking until each settles', () => {
    const box = renderResult(document, completed, v(checking, checking));
    expect(box.className).toBe('result result-checking');
    expect(line(box, '오프체인 검증 (이 브라우저)')).toEqual({ text: '확인 중…', tone: 'checking' });
    expect(line(box, '온체인 검증')).toEqual({ text: '확인 중…', tone: 'checking' });
    expect(box.querySelector('.checks')).toBeNull();
  });

  it('the off-chain line settles on its own while the on-chain one is still checking', () => {
    const box = renderResult(document, completed, v({ state: 'done', value: { valid: true, ms: 5 } }, checking));
    expect(box.className).toBe('result result-checking');
    expect(line(box, '오프체인 검증 (이 브라우저)').text).toBe('통과 · 0.01초 미만');
    expect(line(box, '온체인 검증').text).toBe('확인 중…');
  });

  it('a proof the verifier rejects off-chain refuses the answer even when on-chain passed', () => {
    const box = renderResult(document, completed, v({ state: 'done', value: { valid: false, ms: 80 } }, { state: 'done', value: outcome(true) }));
    expect(box.className).toBe('result result-refused');
    expect(line(box, '오프체인 검증 (이 브라우저)')).toEqual({ text: '실패 · 검증 키로 확인되지 않는 증명입니다', tone: 'fail' });
  });

  it('a refused on-chain answer says so and shows why', () => {
    const box = renderResult(document, completed, v({ state: 'done', value: { valid: true, ms: 80 } }, { state: 'done', value: outcome(false) }));
    expect(box.className).toBe('result result-refused');
    expect(box.textContent).toContain('받아들일 수 없습니다');
    expect(line(box, '온체인 검증')).toEqual({ text: '실패 · verifier returned 0x0', tone: 'fail' });
  });

  it('an RPC failure reads as a failed on-chain line with its reason, without breaking the rest', () => {
    const rpcDown: VerifyOutcome = { ...outcome(false), checks: [{ name: 'on_chain', ok: false, detail: 'could not ask the verifier: RPC https://sepolia-rpc.giwa.io answered HTTP 503' }] };
    const box = renderResult(document, completed, v({ state: 'done', value: { valid: true, ms: 80 } }, { state: 'done', value: rpcDown }));
    expect(line(box, '온체인 검증').text).toBe('실패 · could not ask the verifier: RPC https://sepolia-rpc.giwa.io answered HTTP 503');
    expect(line(box, '오프체인 검증 (이 브라우저)').text).toBe('통과 · 0.08초');
  });

  it('an answer refused before the chain was asked says the contract was not asked', () => {
    const box = renderResult(document, completed, v(checking, { state: 'done', value: outcome(false, false) }));
    expect(line(box, '온체인 검증').text).toBe('실패 · 앞선 확인에서 거절되어 검증 컨트랙트에 묻지 않았습니다');
  });

  it.each([
    ['off-chain', v({ state: 'failed', reason: 'could not load the proof verifier: chunk failed' }, { state: 'done', value: outcome(true) }), '오프체인 검증 (이 브라우저)'],
    ['on-chain', v({ state: 'done', value: { valid: true, ms: 1 } }, { state: 'failed', reason: 'Unknown KProof environment' }), '온체인 검증'],
  ] as const)('a %s check that could not run is a failure with its reason', (_name, verification, label) => {
    const box = renderResult(document, completed, verification);
    expect(box.className).toBe('result result-refused');
    expect(line(box, label).tone).toBe('fail');
    expect(line(box, label).text).toMatch(/^실패 · /);
  });

  it('a hostile failure reason stays text', () => {
    const hostile = '<img src=x onerror="window.pwned=3">';
    const box = renderResult(document, completed, v({ state: 'failed', reason: hostile }, { state: 'failed', reason: hostile }));
    expect(box.querySelector('img')).toBeNull();
    expect(line(box, '온체인 검증').text).toBe(`실패 · ${hostile}`);
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it('says what is missing from a completed answer instead of inventing it', () => {
    const box = renderResult(document, { requestId: RID, status: 'completed' });
    expect(box.textContent?.match(/\(응답에 없음\)/g)).toHaveLength(3);
  });

  it.each(['expired', 'cancelled'] as const)('renders %s without a reason row when none was sent', (status) => {
    const box = renderResult(document, { requestId: RID, status });
    expect(box.querySelector('dl')).toBeNull();
    expect(box.className).toBe(`result result-${status}`);
  });
});

/** The block naming the contract that verified the proof. */
function contractBlock(box: HTMLElement) {
  const block = box.querySelector<HTMLElement>('.chain-proof');
  if (!block) throw new Error(`no contract block in: ${box.textContent}`);
  const link = block.querySelector<HTMLAnchorElement>('a');
  if (!link) throw new Error(`no contract link in: ${block.textContent}`);
  return {
    className: block.className,
    headline: block.querySelector('.chain-proof-title')?.textContent,
    label: block.querySelector('.chain-proof-label')?.textContent,
    address: link.textContent,
    href: link.href,
    target: link.target,
    rel: link.rel,
  };
}

describe('the GIWA verifier contract beside the result', () => {
  const EXPLORER = 'https://sepolia-explorer.giwa.io';
  const circuits = Object.keys(CIRCUITS) as CircuitId[];

  it('covers every circuit the SDK knows', () => {
    expect(circuits).toEqual(['mdl_kr_ownership', 'mdl_kr_age', 'mdl_kr_region']);
  });

  it.each(circuits)('%s: a verified answer says the GIWA Sepolia contract verified it, with the address linked to the explorer', async (circuitId) => {
    // Built the way the page builds it, so the address is the SDK's row for this circuit.
    const draws: Array<Verification | undefined> = [];
    createVerifier('staging', { verifyAnswer: () => Promise.resolve(outcome(true)), verifyOffChain: () => Promise.resolve({ valid: true, ms: 40 }) }, (_s, drawn) => draws.push(drawn))
      .show(circuitId, {}, { ...completed, circuit: circuitId });
    await new Promise((r) => setTimeout(r, 0));
    const drawn = draws.at(-1)!;
    const address = NETWORKS.staging.verifiers[circuitId];
    const box = renderResult(document, { ...completed, circuit: circuitId }, drawn);
    expect(box.className).toBe('result result-verified');
    expect(contractBlock(box)).toEqual({
      className: 'chain-proof chain-proof-verified',
      headline: 'GIWA Sepolia 컨트랙트에서 검증됨',
      label: 'GIWA Sepolia 검증 컨트랙트',
      address,
      href: `${EXPLORER}/address/${address}?tab=contract`,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    // Directly under the verdict, before the answer's size and the per-check rows.
    expect(box.children[0]!.className).toBe('result-title');
    expect(box.children[1]!.className).toBe('chain-proof chain-proof-verified');
  });

  it('the three circuits name three different contracts', () => {
    const addresses = circuits.map((id) => verifierContract('staging', id).address);
    expect(new Set(addresses).size).toBe(3);
  });

  it('says it is still checking until the contract answers', () => {
    const block = contractBlock(renderResult(document, completed, v(checking, checking)));
    expect(block.headline).toBe('GIWA Sepolia 컨트랙트에서 검증하는 중…');
    expect(block.className).toBe('chain-proof chain-proof-checking');
    expect(block.address).toBe(CONTRACT.address);
  });

  it.each([
    ['the contract returned false', { state: 'done', value: outcome(false) }],
    ['the contract was never asked', { state: 'done', value: outcome(false, false) }],
    ['the call could not run', { state: 'failed', reason: 'RPC down' }],
  ] as const)('never claims GIWA verified it when %s', (_why, answer) => {
    const box = renderResult(document, completed, v({ state: 'done', value: { valid: true, ms: 1 } }, answer as Step<VerifyOutcome>));
    const block = contractBlock(box);
    expect(block.headline).toBe('GIWA Sepolia 컨트랙트에서 검증되지 않음');
    expect(block.className).toBe('chain-proof chain-proof-not_verified');
    expect(box.textContent).not.toContain('컨트랙트에서 검증됨');
  });

  it('a passing check list without an on-chain row is not a contract verdict', () => {
    expect(contractVerdict({ state: 'done', value: { ...outcome(true), checks: [{ name: 'scope', ok: true, detail: 'x' }] } })).toBe('not_verified');
  });

  it('is absent until there is an answer to verify, and on terminal failures', () => {
    expect(renderResult(document, completed).querySelector('.chain-proof')).toBeNull();
    expect(renderResult(document, { requestId: RID, status: 'expired' }).querySelector('.chain-proof')).toBeNull();
  });
});

describe('verdictOf and seconds', () => {
  it('is verified only when both verifications passed', () => {
    expect(verdictOf(passed)).toBe('verified');
    expect(verdictOf(v(checking, checking))).toBe('checking');
    expect(verdictOf(v({ state: 'done', value: { valid: true, ms: 1 } }, checking))).toBe('checking');
    expect(verdictOf(v({ state: 'done', value: { valid: false, ms: 1 } }, checking))).toBe('refused');
    expect(verdictOf(v(checking, { state: 'done', value: outcome(false) }))).toBe('refused');
    expect(verdictOf(v(checking, { state: 'failed', reason: 'x' }))).toBe('refused');
  });

  it.each([[0, '0.01초 미만'], [9, '0.01초 미만'], [10, '0.01초'], [999, '1.00초'], [1000, '1.0초'], [12_345, '12.3초']])('%i ms reads %s', (ms, text) => {
    expect(seconds(ms)).toBe(text);
  });
});

describe('words', () => {
  it('has words for every status the relay sends', () => {
    for (const s of ['pending', 'generating', 'completed', 'error', 'cancelled', 'expired'] as const) {
      expect(statusText({ requestId: RID, status: s })).toBe(STATUS_TEXT[s]);
    }
    expect(() => statusText({ requestId: RID, status: 'hacked' } as unknown as RequestStatus)).toThrow(/Unknown status 'hacked'/);
  });

  it('has a label for every SDK check and refuses an unknown one', () => {
    for (const name of Object.keys(CHECK_LABEL)) expect(checkLabel(name as never)).toBeTruthy();
    expect(() => checkLabel('nope' as never)).toThrow(/No label for check 'nope'/);
  });

  it.each([
    [new InputError('scope', 'empty', 'x'), '서비스 범위(scope)를 입력하세요.'],
    [new InputError('regions', 'empty', 'x'), '확인할 곳을 검색해 추가하세요.'],
    [new InputError('scope', 'too_long', 'x'), '서비스 범위(scope)는 256자 이하여야 합니다.'],
    [new InputError('scope', 'control_characters', 'x'), '서비스 범위(scope)에 탭, 줄바꿈이나 제어 문자를 넣을 수 없습니다.'],
    [new InputError('label', 'empty', 'x'), '앱에 보일 요청 문구를 적으세요.'],
    [new InputError('label', 'too_long', 'x'), '요청 문구는 80자 이하여야 합니다.'],
    [new InputError('label', 'control_characters', 'x'), '요청 문구에 탭, 줄바꿈이나 제어 문자를 넣을 수 없습니다.'],
    [new InputError('conditions', 'empty', 'x'), '생년월일 조건을 하나 이상 추가하세요.'],
    [new InputError('conditions', 'out_of_range', 'x'), '조건은 모두 16개, 묶음은 16개까지이고, 허용할 숫자는 0~9입니다.'],
    [new InputError('conditions', 'malformed', 'x'), '조건의 숫자 자리 수가 맞지 않습니다. 생년월일은 YYYYMMDD 8자리, 연도는 4자리, 월·일은 MMDD 4자리, 월과 일은 각각 2자리로 적으세요.'],
    [new InputError('conditions', 'duplicate', 'x'), '허용할 숫자에 같은 숫자가 두 번 있습니다.'],
    [new InputError('regions', 'unknown_region', 'x'), '지역은 현재 시·도 이름(예: 경기도, 서울특별시, 전북특별자치도)으로 시작해야 합니다.'],
    [new InputError('regions', 'out_of_range', 'x'), '지역은 최대 16곳, 한 곳은 1~4단어로 적으세요.'],
    [new InputError('regions', 'too_long', 'x'), '지역·동·단지 이름은 각각 64바이트(한글 21자), 아파트 동은 32바이트 이하여야 합니다.'],
    [new InputError('regions', 'malformed', 'x'), '지역·동 이름에 괄호나 쉼표를 넣을 수 없습니다. 동과 단지는 시·군·구까지 적은 줄에만, 아파트 동은 단지를 적은 줄에만 붙일 수 있습니다.'],
    [new InputError('regions', 'duplicate', 'x'), '같은 지역이 두 번 적혀 있습니다.'],
    [new InputError('regions', 'mixed', 'x'), '모든 줄의 단어 수가 같아야 하고, 동·단지·아파트 동은 모든 줄에 적거나 모두 빼야 합니다.'],
    [new RelayError(0, 'network', 'x'), '서버에 연결할 수 없습니다. 잠시 후 다시 시도하세요.'],
    [new RelayError(429, 'rate_limited', 'x'), '요청이 너무 많습니다. 잠시 후 다시 시도하세요.'],
    [new RelayError(400, 'refused', "The relay refused the call (HTTP 400): Unknown circuit 'x'"), "서버가 요청을 거절했습니다 (HTTP 400): Unknown circuit 'x'"],
  ])('translates %s', (err, text) => {
    expect(describeError(err)).toBe(text);
  });

  it('has a choice for each SDK circuit and refuses others by name', () => {
    expect(Object.keys(CHOICES)).toEqual(['mdl_kr_ownership', 'mdl_kr_age', 'mdl_kr_region']);
    for (const id of ['coinbase_attestation', 'toString', '__proto__']) expect(() => lookupChoice(id)).toThrow(/Unknown circuit/);
  });
});

/**
 * An app answer of E2002 is "the condition is not met", distinct from a
 * decline and from a failed app.
 *
 * EDGE-CASE MATRIX → coverage
 *   integrity → E2002 on 'error' reads 조건 불충족, title and reason row
 *   contract  → 'cancelled' still reads as the person's decline, even carrying E2002
 *   boundary  → error with no code / another code / an inherited key name → the generic failure
 *   hostile   → the app's error text is placed as text (renderResult uses textContent), and an E2002 row does not echo it
 */
describe('a request whose condition the ID does not meet', () => {
  const unmet: RequestStatus = { requestId: RID, status: 'error', errorCode: 'E2002', error: 'The ID does not meet the condition the service asked for, so no proof was made.' };

  it('reads 조건 불충족, not the generic failure or a decline', () => {
    expect(statusText(unmet)).toBe(APP_ERROR.E2002.status);
    expect(statusText(unmet)).toMatch(/^조건 불충족: /);
    expect(statusText(unmet)).not.toBe(STATUS_TEXT.error);
    expect(statusText(unmet)).not.toBe(STATUS_TEXT.cancelled);
  });

  it('shows it in the result block with the code and its label', () => {
    const box = renderResult(document, unmet);
    expect(box.querySelector('.result-title')!.textContent).toBe(APP_ERROR.E2002.status);
    expect(box.textContent).toContain('E2002 · 조건 불충족');
  });

  it.each([
    ['no code', { requestId: RID, status: 'error' as const }],
    ['another code', { requestId: RID, status: 'error' as const, errorCode: 'E2004', error: 'NoirError' }],
    ['an inherited key', { requestId: RID, status: 'error' as const, errorCode: 'toString' }],
    ['__proto__', { requestId: RID, status: 'error' as const, errorCode: '__proto__' }],
  ])('%s stays the generic failure', (_n, s) => {
    expect(statusText(s)).toBe(STATUS_TEXT.error);
  });

  it('a decline stays a decline', () => {
    expect(statusText({ requestId: RID, status: 'cancelled', errorCode: 'E2002' } as RequestStatus)).toBe(STATUS_TEXT.cancelled);
  });

  it('another code keeps the app text, placed as text', () => {
    const box = renderResult(document, { requestId: RID, status: 'error', errorCode: 'E2004', error: '<img src=x onerror=alert(1)>' });
    expect(box.querySelector('img')).toBeNull();
    expect(box.textContent).toContain('E2004 <img src=x onerror=alert(1)>');
  });
});
