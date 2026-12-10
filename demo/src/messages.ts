/**
 * Korean words for the SDK's errors and checks. The SDK speaks English with
 * stable codes; the page translates the codes here, one table each, and a code
 * with no row is an error rather than a blank.
 */
import type { Check, InputField, InputProblem, RelayErrorKind } from '@kproof/sdk';
import { InputError, MAX_AGE, MAX_CONDITIONS, MAX_GROUP, MAX_LABEL_LENGTH, MAX_REGIONS, MAX_REGION_WORDS, MAX_TEXT_LENGTH, RelayError } from '@kproof/sdk';

/** Each field's name with the particle it takes, written out: the names are fixed, so no particle is guessed. */
interface FieldWords {
  object: string;
  topic: string;
  at: string;
}

const FIELD: Record<InputField, FieldWords> = {
  scope: { object: '서비스 범위(scope)를', topic: '서비스 범위(scope)는', at: '서비스 범위(scope)에' },
  label: { object: '요청 문구를', topic: '요청 문구는', at: '요청 문구에' },
  conditions: { object: '생년월일 조건을', topic: '생년월일 조건은', at: '생년월일 조건에' },
  regions: { object: '지역을', topic: '지역은', at: '지역에' },
};

const PROBLEM: Record<InputProblem, (f: FieldWords, field: InputField) => string> = {
  empty: (f, field) => EMPTY[field]?.() ?? `${f.object} 입력하세요.`,
  too_long: (f, field) => TOO_LONG[field]?.() ?? `${f.topic} ${MAX_TEXT_LENGTH}자 이하여야 합니다.`,
  control_characters: (f) => `${f.at} 탭, 줄바꿈이나 제어 문자를 넣을 수 없습니다.`,
  not_an_integer: () => `나이는 0~${MAX_AGE} 사이의 정수로 입력하세요.`,
  out_of_range: (_f, field) => OUT_OF_RANGE[field]?.() ?? `나이는 0~${MAX_AGE} 사이의 정수로 입력하세요.`,
  unknown_region: () => '지역은 현재 시·도 이름(예: 경기도, 서울특별시, 전북특별자치도)으로 시작해야 합니다.',
  malformed: (_f, field) => MALFORMED[field]?.() ?? '형식이 맞지 않습니다.',
  duplicate: (_f, field) => (field === 'conditions' ? '허용할 숫자에 같은 숫자가 두 번 있습니다.' : '같은 지역이 두 번 적혀 있습니다.'),
  mixed: () => '모든 줄의 단어 수가 같아야 하고, 동·단지·아파트 동은 모든 줄에 적거나 모두 빼야 합니다.',
};

/** Field-specific wording; a field with no row takes the general sentence. */
const EMPTY: Partial<Record<InputField, () => string>> = {
  regions: () => '확인할 곳을 검색해 추가하세요.',
  label: () => '앱에 보일 요청 문구를 적으세요.',
  conditions: () => '생년월일 조건을 하나 이상 추가하세요.',
};
const TOO_LONG: Partial<Record<InputField, () => string>> = {
  regions: () => '지역·동·단지 이름은 각각 64바이트(한글 21자), 아파트 동은 32바이트 이하여야 합니다.',
  label: () => `요청 문구는 ${MAX_LABEL_LENGTH}자 이하여야 합니다.`,
};
const OUT_OF_RANGE: Partial<Record<InputField, () => string>> = {
  regions: () => `지역은 최대 ${MAX_REGIONS}곳, 한 곳은 1~${MAX_REGION_WORDS}단어로 적으세요.`,
  conditions: () => `조건은 모두 ${MAX_CONDITIONS}개, 묶음은 ${MAX_GROUP + 1}개까지이고, 허용할 숫자는 0~9입니다.`,
};
const MALFORMED: Partial<Record<InputField, () => string>> = {
  regions: () => '지역·동 이름에 괄호나 쉼표를 넣을 수 없습니다. 동과 단지는 시·군·구까지 적은 줄에만, 아파트 동은 단지를 적은 줄에만 붙일 수 있습니다.',
  conditions: () => '조건의 숫자 자리 수가 맞지 않습니다. 생년월일은 YYYYMMDD 8자리, 연도는 4자리, 월·일은 MMDD 4자리, 월과 일은 각각 2자리로 적으세요.',
};

const RELAY: Record<RelayErrorKind, (e: RelayError) => string> = {
  network: () => '서버에 연결할 수 없습니다. 잠시 후 다시 시도하세요.',
  rate_limited: () => '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  refused: (e) => `서버가 요청을 거절했습니다 (HTTP ${e.status}): ${e.message.replace(/^The relay refused the call \(HTTP \d+\): /, '')}`,
  bad_response: () => '서버가 예상하지 못한 응답을 보냈습니다.',
  bad_request: (e) => `요청을 만들지 못했습니다: ${e.message}`,
};

export const CHECK_LABEL: Readonly<Record<Check['name'], string>> = {
  status: '응답 상태',
  circuit: '회로',
  public_input_count: '공개 입력 수',
  public_input_format: '형식',
  scope: '서비스 범위',
  anonymous: '익명 응답',
  birth_conditions: '생년월일 조건',
  region: '지역',
  issuer_root: '발급 기관 키',
  status_key: '상태 확인 키',
  valid_on: '증명 날짜',
  on_chain: '온체인 검증',
};

export function describeError(err: unknown): string {
  if (err instanceof InputError) return PROBLEM[err.problem](FIELD[err.field], err.field);
  if (err instanceof RelayError) return RELAY[err.kind](err);
  return `요청을 만들지 못했습니다: ${err instanceof Error ? err.message : String(err)}`;
}

export function checkLabel(name: Check['name']): string {
  const label = CHECK_LABEL[name];
  if (label === undefined) throw new Error(`No label for check '${String(name)}'`);
  return label;
}

/**
 * App answers that mean something other than "the app could not make a proof".
 * The app sends E2002 when the ID it proved with does not meet the request's
 * condition (birth-date conditions or area): the person approved, the circuit refused,
 * and nothing about the ID is in the answer. Any other code is the generic
 * failure; the code itself is shown beside it.
 */
interface AppErrorWords {
  label: string;
  status: string;
}

export const APP_ERROR = {
  E2002: { label: '조건 불충족', status: '조건 불충족: 서비스가 요청한 조건에 맞지 않아 증명이 만들어지지 않았습니다.' },
} as const satisfies Readonly<Record<string, AppErrorWords>>;

/** The row for an app error code, or undefined for a code with its own words nowhere (shown as the generic failure). */
export function appError(code: string | undefined): AppErrorWords | undefined {
  return code !== undefined && Object.hasOwn(APP_ERROR, code) ? (APP_ERROR as Readonly<Record<string, AppErrorWords>>)[code] : undefined;
}
