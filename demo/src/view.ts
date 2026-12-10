/**
 * Turns relay statuses and SDK verification outcomes into the words the page
 * shows. Every string from the server is placed with textContent, never
 * innerHTML: an `error` field is whatever the app or relay wrote, and must not
 * become markup.
 */
import type { RequestStatus } from '@kproof/sdk';
import { appError, checkLabel } from './messages';
import type { Verification } from './verification';

export const STATUS_TEXT: Readonly<Record<RequestStatus['status'], string>> = {
  pending: '앱이 요청을 열기를 기다리는 중입니다.',
  generating: '앱에서 증명을 만들고 있습니다.',
  completed: '증명이 도착했습니다.',
  error: '앱에서 증명을 만들지 못했습니다.',
  cancelled: '사용자가 요청을 취소했습니다.',
  expired: '요청 시간이 지나 만료되었습니다.',
};

export function statusText(s: RequestStatus): string {
  const text = STATUS_TEXT[s.status];
  if (text === undefined) throw new Error(`Unknown status '${String(s.status)}'`);
  // An unmet condition is its own outcome, not a failed app or a decline.
  if (s.status === 'error') return appError(s.errorCode)?.status ?? text;
  return text;
}

function rows(doc: Document, entries: Array<[string, string, string?]>, className = 'meta'): HTMLElement {
  const dl = doc.createElement('dl');
  dl.className = className;
  for (const [k, v, tone] of entries) {
    const dt = doc.createElement('dt');
    dt.textContent = k;
    const dd = doc.createElement('dd');
    dd.textContent = v;
    if (tone) dd.className = tone;
    dl.append(dt, dd);
  }
  return dl;
}

/** Seconds the way the app's done screen writes them. */
export function seconds(ms: number): string {
  if (ms < 10) return '0.01초 미만';
  return ms < 1000 ? `${(ms / 1000).toFixed(2)}초` : `${(ms / 1000).toFixed(1)}초`;
}

const CHECKING = '확인 중…';

function offChainLine(step: Verification['offChain']): [string, string] {
  if (step.state === 'checking') return [CHECKING, 'checking'];
  if (step.state === 'failed') return [`실패 · ${step.reason}`, 'fail'];
  return step.value.valid ? [`통과 · ${seconds(step.value.ms)}`, 'pass'] : ['실패 · 검증 키로 확인되지 않는 증명입니다', 'fail'];
}

function onChainLine(step: Verification['answer']): [string, string] {
  if (step.state === 'checking') return [CHECKING, 'checking'];
  if (step.state === 'failed') return [`실패 · ${step.reason}`, 'fail'];
  const onChain = step.value.checks.find((c) => c.name === 'on_chain');
  if (!onChain) return ['실패 · 앞선 확인에서 거절되어 검증 컨트랙트에 묻지 않았습니다', 'fail'];
  return onChain.ok ? ['통과', 'pass'] : [`실패 · ${onChain.detail}`, 'fail'];
}

/** What the verifier contract said: verified only when its on-chain check passed. */
export function contractVerdict(step: Verification['answer']): 'checking' | 'verified' | 'not_verified' {
  if (step.state === 'checking') return 'checking';
  if (step.state === 'failed') return 'not_verified';
  return step.value.checks.some((c) => c.name === 'on_chain' && c.ok) ? 'verified' : 'not_verified';
}

const CONTRACT_HEADLINE = {
  checking: (chain: string) => `${chain} 컨트랙트에서 검증하는 중…`,
  verified: (chain: string) => `${chain} 컨트랙트에서 검증됨`,
  not_verified: (chain: string) => `${chain} 컨트랙트에서 검증되지 않음`,
} as const;

/** Which contract verified the proof, its address, and a link to it on the chain's explorer. */
export function renderContract(doc: Document, v: Verification): HTMLElement {
  const verdict = contractVerdict(v.answer);
  const { chainName, address, url } = v.contract;
  const box = doc.createElement('div');
  box.className = `chain-proof chain-proof-${verdict}`;
  const headline = doc.createElement('p');
  headline.className = 'chain-proof-title';
  headline.textContent = CONTRACT_HEADLINE[verdict](chainName);
  const label = doc.createElement('span');
  label.className = 'chain-proof-label';
  label.textContent = `${chainName} 검증 컨트랙트`;
  const link = doc.createElement('a');
  link.className = 'chain-proof-address';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = address;
  box.append(headline, label, link);
  return box;
}

/** checking while either verification runs; verified only when both pass. */
export function verdictOf(v: Verification): 'checking' | 'verified' | 'refused' {
  const { offChain, answer } = v;
  if (offChain.state === 'failed' || answer.state === 'failed') return 'refused';
  if (offChain.state === 'done' && !offChain.value.valid) return 'refused';
  if (answer.state === 'done' && !answer.value.valid) return 'refused';
  if (offChain.state === 'checking' || answer.state === 'checking') return 'checking';
  return 'verified';
}

const TITLE = {
  checking: '증명이 도착했습니다. 검증하는 중입니다.',
  verified: '증명을 검증했습니다.',
  refused: '증명을 받아들일 수 없습니다.',
} as const;

/** Builds the result block for a terminal status, with both verifications when it is a completed answer. */
export function renderResult(doc: Document, s: RequestStatus, v?: Verification): HTMLElement {
  const box = doc.createElement('div');
  const verdict = s.status === 'completed' ? (v ? verdictOf(v) : 'checking') : s.status;
  box.className = `result result-${verdict}`;
  const title = doc.createElement('p');
  title.className = 'result-title';
  title.textContent = s.status === 'completed' ? TITLE[verdict as keyof typeof TITLE] : statusText(s);
  box.append(title);
  if (s.status === 'completed' && v) box.append(renderContract(doc, v));

  if (s.status === 'completed') {
    // The proof's numbers and every check sit behind one toggle; the verdict above is what a viewer reads.
    const details = doc.createElement('details');
    details.className = 'result-details';
    const summary = doc.createElement('summary');
    summary.textContent = '검증 세부 정보';
    details.append(summary);
    box.append(details);
    details.append(rows(doc, [
      ['회로', s.circuit ?? '(응답에 없음)'],
      ['증명 크기', s.proof ? `${Math.floor(s.proof.replace(/^0x/, '').length / 2).toLocaleString('ko-KR')}바이트` : '(응답에 없음)'],
      ['공개 입력', s.publicInputs ? `${s.publicInputs.length}개` : '(응답에 없음)'],
    ]));
    if (v) {
      const heading = doc.createElement('h3');
      heading.className = 'verify-title';
      heading.textContent = '검증';
      const [offText, offTone] = offChainLine(v.offChain);
      const [onText, onTone] = onChainLine(v.answer);
      details.append(heading, rows(doc, [
        ['오프체인 검증 (이 브라우저)', offText, offTone],
        ['온체인 검증', onText, onTone],
        ['체인', `${v.contract.chainName} (${v.contract.chainId})`],
      ], 'meta verify'));
      if (v.answer.state === 'done') {
        const outcome = v.answer.value;
        const entries: Array<[string, string, string?]> = outcome.checks
          .filter((c) => c.name !== 'on_chain')
          .map((c) => [checkLabel(c.name), c.ok ? `통과 · ${c.detail}` : `실패 · ${c.detail}`, c.ok ? 'pass' : 'fail']);
        if (outcome.nullifier) entries.push(['중복 확인 값 (이름·생년월일)', outcome.nullifier]);
        if (outcome.nullifierHolder) entries.push(['중복 확인 값 (신분증 소지자)', outcome.nullifierHolder]);
        details.append(rows(doc, entries, 'meta checks'));
      }
    }
  } else if (s.error || s.errorCode) {
    const known = s.status === 'error' ? appError(s.errorCode) : undefined;
    box.append(rows(doc, [['사유', known ? `${s.errorCode} · ${known.label}` : [s.errorCode, s.error].filter(Boolean).join(' ')]]));
  }
  return box;
}
