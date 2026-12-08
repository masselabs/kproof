# @kproof/sdk

[English](README.md) | **한국어**

KProof 사용자에게 모바일 신분증 증명을 요청하고, 응답을 기다리고, 검증합니다. 이 저장소의
데모와 앱이 씁니다.

```ts
import { RelayClient, NETWORKS, buildInputs, birthRangeForAge, verifyAnswer } from '@kproof/sdk';

const relay = new RelayClient({ apiUrl: NETWORKS.staging.relayUrl });
const inputs = buildInputs('mdl_kr_age', { scope: 'my-service:signup', ...birthRangeForAge({ minAge: 19 }, new Date()) });
const { requestId, deepLink } = await relay.createRequest('mdl_kr_age', inputs, 'My service');
// deepLink를 QR 코드나 KProof 앱을 여는 링크로 보여 줍니다.
relay.watch(requestId, async (status) => {
  if (status.status !== 'completed') return;
  const outcome = await verifyAnswer({ circuitId: 'mdl_kr_age', inputs }, status, { environment: 'staging' });
  // outcome.valid, outcome.checks(통과 여부와 상관없이 모든 검사), outcome.nullifier
}, console.error);
```

## `verifyAnswer`가 검사하는 것

통과 여부와 상관없이 모든 검사를 돌려주고, 전부 통과해야 `valid`가 true입니다.

| 검사 | 거절하는 경우 |
|---|---|
| status | `completed`가 아닌 응답(그 뒤 검사는 하지 않음) |
| circuit | 요청과 다른 회로의 응답 |
| public_input_count | 회로에 맞지 않는 공개 입력 수(97 / 66 / 96) |
| public_input_format | 32바이트 hex가 아닌 값, hex가 아닌 증명 |
| scope | 다른 scope로 만든 증명(UTF-8 scope의 keccak256) |
| birth_range | 요청과 다른 생년월일 범위로 만든 증명 |
| region | 다른 지역 목록으로 만든 증명(`regionSetHash`: 지역 항목을 정렬해 16개로 채운 keccak256) |
| on_chain | GIWA Sepolia의 회로별 검증 컨트랙트가 정확히 `true`를 돌려주지 않은 경우 |

### 나이 요청

나이 회로는 생년월일이 날짜 범위(`birthFrom`~`birthTo`, `YYYYMMDD`, 양 끝 포함, 한쪽은
비워 둘 수 있음) 안에 있음을 증명합니다. 흔한 질문은 도우미가 한국 날짜 기준으로 범위로 바꿉니다.

```ts
birthRangeForAge({ minAge: 19 }, new Date());              // 만 19세 이상
birthRangeForAge({ minAge: 40, maxAge: 49 }, new Date());  // 만 40~49세
birthRangeForYear(1985);                                   // 1985년생
checkBirthRange({ birthFrom: '19850301', birthTo: '19860228' });  // 임의의 날짜
```

만 나이는 생일이 지난 햇수입니다. 2월 29일생은 평년에는 3월 1일에 한 살을 더 먹습니다.
범위는 요청에 들어가므로 오늘 만든 증명은 오늘의 범위에 대한 답입니다. 1900년 이후의
실제 날짜가 아니거나, 범위가 비었거나, 시작이 끝보다 늦으면 field `birthRange`의
`InputError`입니다.

### 지역 요청

`buildInputs('mdl_kr_region', { scope, regions })`는 지역 1~16곳을 받습니다. 증명은
주소가 그중 한 곳에 있다는 것만 보여 주고, 어느 곳인지는 보여 주지 않습니다.

```ts
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도' }] });                       // 시·도
buildInputs('mdl_kr_region', { scope, regions: [{ area: '서울특별시 강남구' }, { area: '경기도 성남시' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동', complex: '정자마을 아파트', building: '101동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 양평군 양평읍', complex: '양평마을아파트' }] }); // 읍·면: 동 없음
```

지역은 도로명주소 순서대로 주소 앞부분의 단어입니다(시·도, 시·군·구, 행정구, 읍·면). 1~4단어이고
첫 단어는 현재 시·도 이름입니다. `dong`은 주소 끝 `(동, 단지)` 참고항목에서 읽는 법정동이고,
`area`에 시·군·구까지 있어야 합니다. `complex`는 그 참고항목의 마지막 항목(공동주택 이름)이고
공백을 지운 뒤 비교합니다. 동이 함께 있어야 하며, 읍·면으로 끝나는 지역만 동 없이 적습니다(읍·면
주소의 괄호에는 단지 이름만 있습니다). `building`은 주소 상세의 첫 단어("101동")이고 단지가 함께
있어야 합니다. 호수는 비교하지 않습니다. 한 목록의 지역은 단어 수가 같고 같은 항목을 적어야
합니다. 이름은 NFC 정규화 뒤 바이트로 비교하며, 어긋나면 `regions` 필드의 `InputError`입니다.

`complexFromAddress(found)`는 도로명주소 검색 결과 한 건(시·도, 시·군·구, 읍·면·동, 괄호 속
참고항목, 동 목록)을 그 단지의 지역 항목과 고를 수 있는 동 목록으로 바꿉니다. 이름을 손으로
적지 않고 주소 자료에서 가져오게 하는 용도입니다.

모르는 회로 id와 환경 이름은 이름을 밝혀 오류를 냅니다.

`checkAnswer(request, answer, { environment })`는 위 검사 중 `on_chain`만 빼고
모두 하며, 동기로 돌고 네트워크를 쓰지 않습니다. 응답이 이 요청에 대한 것인지만
확인합니다. 증명을 다른 방법(예: 오프체인)으로 검증하기 전에, 다른 요청의 응답을
먼저 거절할 때 씁니다.

## 오프체인 검증

```ts
import { verifyOffChain } from '@kproof/sdk/offchain';

const { valid, ms } = await verifyOffChain('mdl_kr_age', status.proof, status.publicInputs);
```

체인 없이, 호출한 곳에서 증명을 회로의 검증 키로 확인합니다. 내려받는 것은 없습니다.
회로의 검증 키는 이 패키지에 들어 있고, SHA-256이 `CIRCUITS`에 고정한 값과 다르면
거절합니다. 검증기(약 3MB)는 처음 호출할 때만 불러오므로 패키지 기본
경로를 가져오는 것만으로는 내려받지 않습니다. 모르는 회로, 형식이 맞지 않는 증명이나
공개 입력, 고정한 값과 다른 검증 키처럼 확인할 수 없을 때는 이유를 밝혀
거절합니다.

## 테스트

```bash
npm test            # 단위 테스트(RPC는 흉내), 모든 검사의 통과·실패, 실제 증명의 오프체인 검증
npm run test:e2e    # 실제 증명(fixtures/)을 배포된 검증 컨트랙트에 확인
```

`fixtures/mdl_*`는 zkproofport/circuits가 회로마다 만드는 증명이며, 온체인 검증을
통과합니다(`circuits/scripts/verify-onchain.sh`, 2026-10-27).
