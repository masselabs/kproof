/**
 * What the page offers for each circuit: its title, the question a service is
 * asking, and the form fields it needs. Keyed by the SDK's circuit ids; the
 * input rules themselves live in the SDK (`buildInputs`).
 */
import type { CircuitId } from '@kproof/sdk';

export interface Choice {
  title: string;
  question: string;
  fields: ReadonlyArray<'conditions' | 'regions'>;
}

export const CHOICES: Readonly<Record<CircuitId, Choice>> = {
  mdl_kr_ownership: { title: '본인 확인', question: '유효한 모바일 신분증을 가진 사람인가요?', fields: [] },
  mdl_kr_age: { title: '나이·생일', question: '생년월일이 정한 조건(만 나이, 나이대, 출생 연도, 태어난 달, 생일 등)에 맞나요? 생년월일은 알리지 않습니다.', fields: ['conditions'] },
  mdl_kr_region: { title: '거주 지역', question: '이 지역 중 한 곳에 사나요? 주소와 어느 곳인지는 알리지 않습니다.', fields: ['regions'] },
};

export function lookupChoice(id: string): Choice {
  if (!Object.prototype.hasOwnProperty.call(CHOICES, id)) {
    throw new Error(`Unknown circuit '${id}'. Known: ${Object.keys(CHOICES).join(', ')}.`);
  }
  return CHOICES[id as CircuitId];
}
