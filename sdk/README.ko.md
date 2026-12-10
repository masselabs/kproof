# @kproof/sdk

[English](README.md) | **한국어**

KProof 사용자에게 모바일 신분증 증명을 요청하고, 응답을 기다리고, 검증합니다. 이 저장소의
데모와 앱이 씁니다.

```ts
import { RelayClient, NETWORKS, buildInputs, ageAtLeast, verifyAnswer } from '@kproof/sdk';

const relay = new RelayClient({ apiUrl: NETWORKS.staging.relayUrl });
const inputs = buildInputs('mdl_kr_age', { scope: 'my-service:signup', label: '만 19세 이상', conditions: ageAtLeast(19, new Date()) });
const { requestId, deepLink } = await relay.createRequest('mdl_kr_age', inputs, 'My service');
// deepLink를 QR 코드나 KProof 앱을 여는 링크로 보여 줍니다.
relay.watch(requestId, async (status) => {
  if (status.status !== 'completed') return;
  const outcome = await verifyAnswer({ circuitId: 'mdl_kr_age', inputs }, status, { environment: 'staging' });
  // outcome.valid, outcome.checks(통과 여부와 상관없이 모든 검사), outcome.nullifier, outcome.nullifierHolder
}, console.error);
```

## 요청할 수 있는 것

| 회로 id | 사용자가 증명하는 것 | `buildInputs`가 받는 값 |
|---|---|---|
| `mdl_kr_ownership` | 유효한 모바일 신분증을 가지고 있다 | `scope` |
| `mdl_kr_age` | 생년월일이 서비스가 정한 조건에 맞는다(만 나이, 나이대, 출생 연도, 월, 생일 등) | `scope`, `label`, `conditions` |
| `mdl_kr_region` | 주소가 서비스가 정한 지역 중 한 곳이다(시·도부터 아파트 동까지) | `scope`, `regions` |

모든 응답에는 **중복 확인 값(nullifier)** 이 두 개 들어 있어, 누구인지 모른 채 중복만 알아볼
수 있습니다. 둘 다 `scope`에 묶여 있어 scope가 다르면 서로 관계없는 값이 나옵니다.

- `nullifier`는 신분증 발급 기관이 서명한 이름과 생년월일로 만듭니다. 같은 사람이 같은 scope로
  다시 증명하면 신분증을 재발급받은 뒤에도 같은 값이 나옵니다. 이름과 생년월일이 같은 두 사람은
  같은 값을 갖습니다.
- `nullifierHolder`는 신분증 소지자 식별자로 만듭니다. 이름과 생년월일이 같은 두 사람을
  구별하고, 신분증이 새 소지자 식별자로 발급되면 바뀝니다.

### 본인 확인 요청

```ts
const inputs = buildInputs('mdl_kr_ownership', { scope: 'my-service:signup' });
const { requestId, deepLink } = await relay.createRequest('mdl_kr_ownership', inputs, 'My service');
```

신분증 내용은 보내지 않습니다. 증명은 유효한 모바일 신분증을 가진 사람이라는 것과, 서비스
scope에 대한 중복 확인 값 두 개만 알려 줍니다.

### 나이 요청

나이 요청은 `label`(서비스가 쓰는 요청 문장, 1~80자, 사용자에게 보임)과 생년월일 8자리
`YYYYMMDD`에 대한 `conditions`(최대 16개)로 이루어집니다. 조건 하나는 고른 자리를 범위로
비교하거나(`from`이 `to`보다 크면 해를 넘기는 범위), 한 자리를 허용 숫자 목록으로 비교합니다.
같은 `group`의 조건은 모두 맞아야 하고, 묶음 중 하나라도 맞으면 요청 전체가 맞습니다.

```ts
type BirthCondition =
  | { kind: 'range'; digits: string; from: string; to: string; group: number }
  | { kind: 'set'; digits: string; allowed: number[]; group: number };
```

- `digits`는 비교할 자리입니다. `YYYYMMDD`, `YYYY`, `YYY_`(연대), `___Y`(연도 끝자리),
  `MMDD`, `MM`, `DD`, 또는 비교하지 않는 자리를 `_`로 둔 8글자 틀(`____MM__`)입니다.
- `range`: `from`과 `to`는 `digits`가 고른 자리 수만큼의 숫자 문자열입니다(`MMDD`면
  `'0130'`). `from`이 `to`보다 크면 해를 넘깁니다(`'1225'`~`'0105'`는 12월 25일~1월 5일).
- `set`: `digits`는 한 자리만 고릅니다. `allowed`는 0~9 숫자를 겹치지 않게, 하나 이상 넣습니다.
- `group`은 0~15입니다. 한 요청에 조건은 최대 16개입니다.

자주 쓰는 조건은 함수로 만듭니다.

```ts
ageAtLeast(19, new Date());                  // 만 19세 이상(만 나이, 한국 날짜 기준)
ageAtMost(18, new Date());                   // 만 18세 이하
ageBetween(40, 49, new Date());              // 만 40~49세
bornInYear(1985);                            // 1985년생
bornInMonth(1);                              // 1월생
birthdayOn('0130');                          // 생일이 1월 30일
monthDayBetween('1225', '0105');             // 12월 25일~1월 5일생(해를 넘김)
yearLastDigitIn([0, 2, 4, 6, 8]);            // 짝수 해 출생
allOf(ageBetween(20, 29, new Date()), bornInMonth(1));   // 20대이면서 1월생
anyOf(bornInMonth(1), bornInMonth(12));                  // 1월생 또는 12월생
// 직접 쓰기:
[{ kind: 'range', digits: 'MM', from: '01', to: '03', group: 0 }];          // 1~3월생
[{ kind: 'set', digits: '___Y', allowed: [0, 2, 4, 6, 8], group: 0 }];      // 짝수 해
```

만 나이는 태어난 뒤 지난 햇수입니다. 2월 29일생은 평년에는 3월 1일에 한 살을 더 먹습니다.
날짜가 요청에 들어가므로, 오늘 만든 증명은 오늘 날짜 기준으로 답합니다.

**사용자에게 보이는 것.** KProof 앱은 서비스의 `label`을 요청 화면 맨 위에 크게 보여 주고,
그 아래에 조건을 하나씩 풀어서 보여 줍니다. 그래서 문구가 실제로 묻는 것보다 적게 말할 수
없습니다. `describeConditions(conditions, lang)`이 같은 줄을 돌려줍니다(`lang`은 `'ko'`
또는 `'en'`). 묶음마다 배열 하나, 조건마다 한 줄입니다. `describeConditionsText`는 이를
그리고/and, 또는/or로 이어 한 문장으로 만듭니다.

```ts
describeConditions(anyOf(allOf(ageBetween(30, 39, new Date()), bornInMonth(1)), ageBetween(40, 49, new Date())), 'ko');
// 2026-12-09에 요청하면:
// [['생년월일 1986.12.10–1996.12.09', '월 01'], ['생년월일 1976.12.10–1986.12.09']]
```

잘못된 조건, 16개 초과, 문구 누락은 `InputError`(field `conditions` 또는 `label`)입니다.

### 지역 요청

`buildInputs('mdl_kr_region', { scope, regions })`는 지역을 1~16개 받습니다. 증명은 주소가
그중 한 곳이라는 것만 보여 주고, 어느 곳인지는 알려 주지 않습니다.

```ts
interface RegionArea {
  area: string;        // 주소 앞부분 1~4단어: "경기도", "경기도 성남시 분당구"
  dong?: string;       // 법정동
  complex?: string;    // 아파트 단지
  building?: string;   // 그 단지의 동("101동")
}
```

```ts
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도' }] });                       // 시·도
buildInputs('mdl_kr_region', { scope, regions: [{ area: '서울특별시 강남구' }, { area: '경기도 성남시' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동', complex: '정자마을 아파트', building: '101동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 양평군 양평읍', complex: '양평마을아파트' }] }); // 읍·면: 법정동 없음
```

`area`는 도로명주소 순서(시·도, 시·군·구, 행정구, 읍·면)의 앞 단어들로, 1~4단어이고 첫 단어는
현재 시·도 이름(`SI_DO`)입니다. `dong`은 주소 끝의 `(법정동, 단지)` 참고항목에서 읽는
법정동이며, `area`에 시·군·구가 있어야 합니다. `complex`는 참고항목의 마지막 항목으로, 띄어쓰기를
빼고 비교합니다. 법정동이 있어야 하며, 읍·면으로 끝나는 지역만 예외입니다(그곳의 참고항목에는
단지만 있습니다). `building`은 상세주소의 첫 단어("101동", 32바이트 이하)이고 `complex`가
있어야 합니다. 호수는 비교하지 않습니다. 한 목록의 지역은 단어 수와 고른 칸이 모두 같아야
합니다. 이름은 NFC 정규화 뒤 바이트 단위로 비교하며, 그 밖은 `InputError`(field `regions`)입니다.
`regionLabel(area)`는 지역을 사람이 읽는 문장으로 돌려줍니다.

`complexFromAddress(found)`는 주소 검색 결과 하나(시·도, 시·군·구, 읍·면·동, 괄호 안 참고항목,
동 목록)를 그 단지의 지역과 고를 수 있는 동 목록으로 바꿉니다. 이름을 사람이 치지 않고 주소
데이터에서 가져오게 하기 위해서입니다. 아래 주소 검색 도우미가 이것을 씁니다.

## API

### 요청

```ts
buildInputs(circuitId: CircuitId, values: RequestValues): Record<string, unknown>
// RequestValues: { scope: unknown; label?: unknown; conditions?: unknown; regions?: unknown }
```

회로에 맞는 값만 검사해서 돌려줍니다. 결과는 `{ scope }`, `{ scope, label, conditions }`,
`{ scope, regions }` 중 하나입니다. `scope`는 앞뒤 공백을 뺀 1~256자 문자열이며, 제어 문자는
쓸 수 없습니다. 모르는 회로 id는 그 이름을 밝히며 오류를 냅니다.

```ts
class InputError extends Error {
  field: 'scope' | 'label' | 'conditions' | 'regions';
  problem: 'empty' | 'too_long' | 'control_characters' | 'not_an_integer' | 'out_of_range'
         | 'unknown_region' | 'malformed' | 'duplicate' | 'mixed';
}
```

### 릴레이

```ts
new RelayClient({ apiUrl: string; fetchImpl?: typeof fetch; pollIntervalMs?: number })

relay.createRequest(circuitId: string, inputs: Record<string, unknown>, dappName: string,
                    options?: { returnScheme?: string }): Promise<{ requestId: string; deepLink: string }>
relay.getStatus(requestId: string): Promise<RequestStatus>
relay.watch(requestId: string, onUpdate: (s: RequestStatus) => void, onError: (e: Error) => void): () => void
```

- `apiUrl`은 환경의 릴레이 주소인 `NETWORKS[environment].relayUrl`입니다.
- `dappName`은 앱 요청 화면에 보이는 서비스 이름입니다.
- `watch`는 끝 상태가 될 때까지 상태가 바뀔 때마다 `onUpdate`를 부르고 멈춥니다. 소켓으로 듣는
  동시에 주기적으로 조회하므로(기본 3초) 소켓이 막혀도 페이지가 무한정 기다리지 않습니다.
  돌려받은 함수를 부르면 일찍 멈춥니다. 릴레이에 더 이상 없는 요청은 `expired`로 끝납니다.

```ts
interface RequestStatus {
  requestId: string;
  status: 'pending' | 'generating' | 'completed' | 'error' | 'cancelled' | 'expired';
  proof?: string;            // completed일 때
  publicInputs?: string[];   // completed일 때
  error?: string;            // error일 때
  errorCode?: string;        // error일 때. 예: 'E2002' 신분증이 요청 조건에 맞지 않음
  circuit?: string;
}
```

`completed`, `error`, `cancelled`(사용자가 거절), `expired`가 끝 상태입니다(`TERMINAL`,
`isTerminal`). 호출이 실패하면 `RelayError`이며, `status`(HTTP 상태, 응답이 없으면 0)와
`kind`(`network`, `rate_limited`, `refused`, `bad_response`, `bad_request`)를 가집니다.

**서비스 앱으로 돌아가기.** `returnScheme`은 KProof 앱이 답한 뒤 여는 앱입니다.
`'mydapp://'`처럼 사용자 지정 스킴만 쓸 수 있습니다(호스트·경로·쿼리 불가, `http`·`https`와
시스템 스킴은 거절, `checkReturnScheme` 참고). 지정하지 않으면, 아이폰·아이패드의 Chrome이나
Firefox에서 열린 페이지는 그 브라우저 스킴(`googlechrome://`, `firefox://`)을 보내서 사용자가
원래 탭으로 돌아옵니다. 그 밖에는 아무것도 보내지 않습니다(`detectReturnScheme`).
안드로이드에서는 KProof 앱이 뒤로 물러나 원래 화면이 다시 보이고, 아이폰 Safari에서는 왼쪽 위
돌아가기 링크를 누르라고 안내합니다.

### 검증

```ts
verifyAnswer(request: { circuitId: CircuitId; inputs: Record<string, unknown> },
             answer: RequestStatus, options: { environment: 'staging' | 'production'; fetchImpl?: typeof fetch }): Promise<VerifyOutcome>
checkAnswer(request, answer, options: { environment }): VerifyOutcome   // on_chain 빼고 모든 검사, 네트워크 없음
verifyOnChain(rpcUrl: string, verifier: string, proofHex: string, publicInputs: readonly string[],
              fetchImpl?: typeof fetch): Promise<{ ok: boolean; detail: string }>

interface VerifyOutcome {
  valid: boolean;                 // 모든 검사를 통과해야 true
  checks: { name: string; ok: boolean; detail: string }[];
  nullifier?: string;             // 이름·생년월일: 0x로 시작하는 32바이트, 공개 입력을 읽을 수 있을 때
  nullifierHolder?: string;       // 신분증 소지자: 0x로 시작하는 32바이트, 공개 입력을 읽을 수 있을 때
  issuerVerified: boolean;        // 증명이 검증되었고 환경이 받아들이는 발급 기관 키 루트를 담고 있음(checkAnswer에서는 항상 false)
  network: { chainId: number; verifier: string };
}
```

`request`는 서비스가 만든 그대로 넘깁니다. `verifyAnswer`는 증명에 들어 있어야 할 값을 응답이
아니라 서비스의 입력에서 다시 계산합니다.

| 검사 | 거절하는 경우 |
|---|---|
| status | `completed`가 아닌 응답(그 뒤 검사는 하지 않음) |
| circuit | 요청과 다른 회로의 응답 |
| public_input_count | 회로에 맞지 않는 공개 입력 수(본인 확인 132, 나이 131, 지역 131) |
| public_input_format | 32바이트 hex가 아닌 값, hex가 아닌 증명 |
| scope | 다른 scope로 만든 증명(UTF-8 scope의 keccak256) |
| anonymous | 신분증 주인의 항목을 대조하는 본인 확인 증명(`discloseFlags`가 0이 아니거나 `ownerCommit`이 0이 아님). 본인 확인 요청은 아무 항목도 묻지 않습니다 |
| birth_conditions | 요청과 다른 생년월일 조건으로 만든 증명(`conditionSetHash`: 조건 16칸의 keccak256), 또는 문구(label)가 없는 요청 |
| region | 다른 지역 목록으로 만든 증명(`regionSetHash`: 지역 항목을 정렬해 16개로 채운 keccak256) |
| issuer_root | 환경이 받아들이지 않는 발급 기관 키 트리로 신분증 항목을 확인한 증명(`NETWORKS[env].issuerRoots`) |
| status_key | 환경이 공개한 키가 아닌 다른 키가 서명한 신분증 상태 확인서로 만든 증명(`NETWORKS[env].statusKey.hash`) |
| valid_on | 한국 시간 오늘이 아닌 날짜로 만든 증명. 앞뒤 하루는 받아들입니다(`VALID_ON_SLACK_DAYS`): 자정 직전에 만들어 자정 직후에 확인한 증명이나 시계가 조금 빠른 휴대폰의 증명도 통과합니다 |
| on_chain | 회로별 검증 컨트랙트가 정확히 `true`를 돌려주지 않은 경우 |

`checkAnswer`는 다른 요청의 응답을 먼저 거르고, 증명은 다른 방법(예: 오프체인)으로 확인할 때
씁니다.

### 네트워크와 회로

`NETWORKS.staging`과 `NETWORKS.production`에는 각각 `chainId`, `name`, `rpcUrl`, `relayUrl`,
`verifiers`(회로별 주소), `statusKey`(환경이 `/sp/v1/status-key`에 공개한 상태 확인 공개 키와,
회로가 담는 그 해시), `issuerRoots`(환경이 받아들이는 발급 기관 키 트리 루트)가 있습니다.
`lookupNetwork(environment)`는 그 밖의 이름이면, `lookupIssuerRoot(environment, network, root)`는
환경이 받아들이지 않는 루트면, `checkStatusKey(environment, network, hash)`는 공개된 것과 다른
상태 확인 키면 오류를 냅니다. `CIRCUITS[circuitId]`에는 회로마다 공개 입력 배치와 검증 키의 SHA-256이 있고,
`lookupCircuit(id)`는 모르는 id면 오류를 냅니다.

## 요청 편집 화면 만들기

데모와 앱은 이 패키지의 폼 모델 하나로 나이 요청을 만듭니다. 서비스도 같은 편집 화면을 만들 수
있습니다. 순수한 데이터와 함수라서 어떤 화면에서든 그릴 수 있습니다.

- **구조.** `ConditionForm`은 `blocks`(묶음)와 그 안의 `rows`(조건 줄), 편집 중인 줄
  `active`, 직접 쓴 문구 `typedLabel`로 이루어집니다. 묶음 안의 줄은 그리고, 묶음끼리는
  또는입니다. 줄 하나는 `WHATS`(`date`, `year`, `month`, `day`, `monthDay`, `yearLast`) 중
  하나를 범위로 비교하고, `yearLast`만 허용 숫자 목록으로도 비교합니다.
- **버튼.** `PRESETS`에 버튼 목록이 있습니다(`adult`, `minor`, `twenties`, `thirties`,
  `forties`, `upTo20s`, `upTo30s`, `senior`, `born1985`, `january`, `birthday0130`,
  `yearEnd`, `evenYear`, `twentiesJanuary`). 이름은 `FORM_TEXT.ko` / `FORM_TEXT.en`에
  있습니다. `applyPreset(form, key, today)`는 편집 중인 줄만 채우고, 다른 줄과 묶음은 그대로
  둡니다.
- **편집.** `startForm(key, today)` / `emptyForm()`, `activate(form, block, row)`,
  `addRow(form, block)`(줄을 더하고 그 줄을 편집 중으로), `addBlock(form)`(편집 중인 줄 하나가
  든 새 묶음), `setRow`, `removeRow`, `removeBlock`, `clearAll`. 모두 새 폼을 돌려줍니다.
- **문구.** 문구는 항상 서비스가 직접 씁니다(`typeLabel(form, text)`). 요청 전체가 버튼
  하나일 때만 그 버튼 이름을 미리 채우고(`prefilledLabel`), 직접 쓴 문구는 조건을 바꿔도
  덮어쓰지 않습니다.
- **검사.** `rowProblem(row)` / `badRows(form)`이 줄의 문제를 알려 줍니다. 생년월일 전체를
  비교하는 줄은 `FIRST_BIRTH_DAY`(1900-01-01)부터입니다. `formPreview(form, lang)`는 모든
  줄이 채워지면 조건과 문구, 남은 문제를 함께 돌려줍니다. `formRequest(form, lang)`는
  `buildInputs`에 바로 넣을 `{ ok: true, conditions, label }`이나 문제 목록을 돌려줍니다.

## 주소 검색 도우미

지역을 직접 치지 않고 주소 데이터에서 고르도록, 이 도우미들은 KProof 서버의 주소 검색
`GET <relayUrl>/api/address/search?q=<검색어>&page=<번호>`를 부릅니다. 서버는
`{ total, items }`로 답하고, 한 페이지에 주소를 최대 `PER_PAGE`(100)개 담습니다. 항목마다
`roadAddress`, `sido`, `sigungu`, `eupmyeondong`, `reference`(주소 끝 괄호), `buildingList`
(쉼표로 이은 동 이름), `isApartment`가 있습니다. 서버는 호출자마다 1분에 30번까지 검색을
받습니다. 거절되면 `SearchError`이고, `refusal`은 `too_broad`, `too_many`, `keyword`,
`rate_limited`, `failed` 중 하나입니다(안내 문구는 `SEARCH_REFUSAL_TEXT`).

```ts
const fetchJson = (url: string) => fetch(url);
const first = await searchAtDepth(NETWORKS.staging.relayUrl, '정자동 아파트', 'complex', fetchJson);
let read = { items: first.items, total: first.total, loaded: 1 };
read = await readPlacesUntil(read, 'complex', PLACES_PER_VIEW, (page) =>
  searchAddresses(NETWORKS.staging.relayUrl, first.word, fetchJson, page));
const places = placeOptions(read.items, 'complex');   // [{ label, item, region, buildings }]
const regions = places.slice(0, 2).map((p) => p.region);
```

- `searchAddresses(apiUrl, q, fetch, page?)`는 한 페이지를 가져옵니다. `searchAtDepth(apiUrl,
  q, depth, fetch, page?)`는 시·군·구 이름만 넣어 거절되면 시·군·구청으로 다시 찾고("성남시" →
  "성남시청"), 실제로 쓴 검색어를 `word`로 돌려줍니다.
- `DEPTHS`는 `sido`, `sigungu`, `eupmyeondong`, `complex`, `building`입니다.
  `placeOptions(items, depth)`는 주소들을 그 깊이에서 서로 다른 곳으로 묶습니다. `building`
  깊이에서는 곳마다 단지의 동 목록이 함께 옵니다(`regionAtDepth(item, 'building', '101동')`이
  그 지역을 만듭니다).
- `readPlacesUntil(read, depth, want, fetchPage)`는 `want`보다 많은 곳이 모이거나, 주소가
  끝나거나, `PAGES_PER_TURN`(5)페이지를 읽을 때까지 다음 페이지를 읽습니다. 화면에는 한 번에
  `PLACES_PER_VIEW`(10)곳을 보여 줍니다.
- `complexesWithoutBuildings(items)`는 동 목록이 없는 단지를 알려 줍니다(그런 단지는
  `complex` 깊이에서 고릅니다). `roadSearches(items)`는 단지마다 도로명을 검색어로 만들어
  줍니다. 같은 단지가 동마다 다른 이름으로 등록된 경우에 씁니다.
- 장소 고르기 화면의 문구는 `PLACE_TEXT.ko` / `PLACE_TEXT.en`에 있습니다.

## 오프체인 검증

```ts
import { verifyOffChain } from '@kproof/sdk/offchain';

const { valid, ms } = await verifyOffChain('mdl_kr_age', status.proof, status.publicInputs);
```

호출하는 곳에서 회로의 검증 키로 증명을 확인합니다. 체인도 다운로드도 필요 없습니다. 회로별
검증 키는 이 패키지에 들어 있고, SHA-256이 `CIRCUITS`에 고정된 값과 다르면 거절합니다. 검증기
(약 3 MB)는 처음 부를 때만 불러오므로, 패키지 index를 가져오기만 해서는 함께 불러오지
않습니다. 확인 자체를 할 수 없으면 이유를 밝히며 거절합니다. 모르는 회로, 모양이 틀린 증명이나
공개 입력, 고정값과 다른 키가 그런 경우입니다.

## 테스트

```bash
npm test            # 단위(RPC는 목), 모든 검사의 통과와 실패; 실제 픽스처로 오프체인 검증
npm run test:e2e    # 실제 증명(fixtures/)을 배포된 검증 컨트랙트로
```

`fixtures/mdl_*`는 이 저장소 회로(`circuits/`)의 실제 증명으로,
`circuits/scripts/write-sdk-fixtures.sh`가 만듭니다. 온체인 검증을 통과합니다
(`circuits/scripts/verify-onchain.sh`).
