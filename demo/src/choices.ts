/**
 * What the page offers for each circuit: its title, the question a service is
 * asking, and the form fields it needs. Keyed by the SDK's circuit ids; the
 * input rules themselves live in the SDK (`buildInputs`).
 */
import type { CircuitId } from '@kproof/sdk';

export interface Choice {
  title: string;
  question: string;
  /** What the service never receives, in one line under the request. */
  withheld: string;
  fields: ReadonlyArray<'conditions' | 'regions'>;
}

export const CHOICES: Readonly<Record<CircuitId, Choice>> = {
  mdl_kr_ownership: { title: '본인 확인', question: '유효한 모바일 신분증을 가진 사람인가요?', withheld: '이름·생년월일·주소는 서비스에 가지 않습니다.', fields: [] },
  mdl_kr_age: { title: '나이·생일', question: '생년월일이 정한 조건에 맞나요?', withheld: '생년월일은 서비스에 가지 않습니다.', fields: ['conditions'] },
  mdl_kr_region: { title: '거주 지역', question: '고른 곳 중 한 곳에 사나요?', withheld: '주소도, 어느 곳인지도 서비스에 가지 않습니다.', fields: ['regions'] },
};

export function lookupChoice(id: string): Choice {
  if (!Object.prototype.hasOwnProperty.call(CHOICES, id)) {
    throw new Error(`Unknown circuit '${id}'. Known: ${Object.keys(CHOICES).join(', ')}.`);
  }
  return CHOICES[id as CircuitId];
}
