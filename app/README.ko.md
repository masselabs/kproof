# KProof 앱

[English](README.md) | **한국어**

KProof 모바일 앱입니다(React Native 0.81.4, iOS 우선). 모바일 신분증을 한 번 가져와
휴대폰에 보관하고, 서비스의 증명 요청에 기기 안에서 만든 영지식 증명으로 답합니다.

- 지갑, 계정, 서버 쪽 증명 생성이 없습니다.
- 번들 ID `com.masselabs.kproof`, 표시 이름 `KProof`, URL 스킴 `kproof`.
- 회로: `mdl_kr_ownership`, `mdl_kr_age`, `mdl_kr_region`. 회로 파일은 앱 안에
  들어 있습니다(아래 "회로").

## 휴대폰 밖으로 나가는 것

| 데이터 | 가는 곳 | 언제 |
|---|---|---|
| 가져오기 한 번을 위해 만든 키 쌍의 공개키(RSA-2048. 개인키는 휴대폰의 네이티브 코드에만 있고 가져오기가 끝나면 버립니다) | KProof 서버. 모바일 신분증 앱이 보여 줄 요청에 서명합니다 | 신분증을 가져올 때만("신분증 추가") |
| 그 가져오기의 앱 출처 확인: iOS는 설치당 한 번 하드웨어 키의 증명서와 그 id, 가져오기마다 서버가 준 일회용 값·가져오기 공개키·서비스 코드에 대한 서명. Android는 가져오기마다 그때 만들고 바로 지우는 하드웨어 키의 인증서 사슬(신분증 정보와 기기 식별값 없음) | KProof 서버. 요청이 실제 기기의 KProof 앱에서 왔는지 확인합니다 | 신분증을 가져올 때, 요청에 서명받기 전 |
| 모바일 신분증 앱이 돌려준 credential의 id(신분증 정보 아님) | KProof 서버. 각각이 아직 유효한지 확인합니다 | 가져오기마다 한 번, 휴대폰이 답을 연 뒤 |
| 증명과 공개 입력(scope 해시, nullifier, 요청한 생년월일 조건 목록 해시나 지역 목록 해시) | 요청의 callback URL. 허용 목록에 있는 KProof relay여야 합니다 | 사용자가 요청을 승인할 때 |
| `generating`, `cancelled`, `error`와 오류 코드 | 같은 callback | 요청에 답하는 동안 |
| 저장한 신분증의 이름과 생년월일. 저장한 신분증이 모두 같은 사람일 때만(본인확인 화면에서 고칠 수 없게 채워집니다) | KProof 서버. 휴대폰 본인확인 세션을 엽니다 | 휴대폰 본인확인을 시작할 때 |
| 휴대폰 본인확인 화면에 사용자가 입력하는 것과 거기서 고른 인증 앱 | 그 화면(KProof 서버가 제공)과 인증 앱 | 휴대폰 본인확인 중 |

그 밖에는 아무것도 보내지 않습니다. 신분증 정보 자체(이름, 생년월일, 그리고 신분증에
있으면 주소, 주민등록번호, CI, 사진)는 모바일 신분증 앱이 가져오기용 키로 암호화해 돌려주고
휴대폰에서 엽니다. 어떤 서버도 거치지 않습니다. 이 정보는 Keychain 항목 하나(Android:
Keystore, AES-GCM)에 저장하고, 이 항목은 생체 인증(`BIOMETRY_CURRENT_SET`)이 있어야
열립니다. 생체 인증이 등록되지 않은 기기에서는 기기 암호로 엽니다. Face ID나 지문을
다시 등록하면 항목이 무효가 되고, 앱은 신분증을 다시 가져오라고 안내합니다. 기록은
휴대폰에만 남습니다(AsyncStorage, 평문: 무엇을 누구에게 언제 증명했고 결과가 어땠는지.
신분증 정보는 없음). 휴대폰 본인확인 결과(KProof 서버가 서명한 문장: 이름, 생년월일, 국적,
사람마다 하나인 값, 유효 기간)는 신분증과 같은 Keychain 항목에 저장합니다.

## 빌드

준비물: Node `>=20.19.4`(`.nvmrc`는 24), iOS 시뮬레이터가 있는 Xcode, `.ruby-version`의
Ruby와 Bundler(`Gemfile`이 CocoaPods 1.16.1 고정), 증명기 빌드 도구
(`../scripts/install-mopro-toolchain.sh`).

`native/kproof-native`에는 앱 자체의 네이티브 코드(가져오기용 키, 모바일 신분증 앱 열기,
앱 출처 확인)가 있고, `react-native.config.js`로 autolink됩니다. `cd android && ./gradlew
:kproof-native:testDebugUnitTest`와 `native/kproof-native/ios-test/run.sh`가 기기 없이 키
코드를 시험합니다. iOS 앱 출처 확인에는 entitlement가 필요 없습니다. 로컬에서 서명한 빌드는 개발 환경을,
TestFlight와 App Store 빌드는 운영 환경을 씁니다
(`com.apple.developer.devicecheck.appattest-environment` 문서). Android는 8.0(API 26) 이상이 필요합니다.

```bash
../scripts/mopro_build.sh         # ../mopro에서 증명기를 빌드해 app/mopro_bindings에 넣음
cd app
npm install                       # .npmrc: ignore-scripts (아래 참고)
(cd ios && bundle install && bundle exec pod install)
npm run typecheck && npm test
npx react-native run-ios          # 또는 ios/KProof.xcworkspace 열기
```

### 증명기 바인딩(`mopro_bindings/`)

`package.json`은 `"mopro-ffi": "file:./mopro_bindings"`에 의존합니다. 바인딩 패키지의
소스와 템플릿(podspec, `package.json`, `cpp/`, `ios/`, `src/`, `lib/`, Android 빌드 파일)은
git에 들어 있습니다. 네이티브 라이브러리는 빌드 결과물이라 커밋하지 않습니다:
`MoproFfiFramework.xcframework/**/*.a`(iOS 슬라이스마다 약 150 MB)와
`android/src/main/jniLibs/`. `../scripts/mopro_build.sh`가 `../mopro`(mopro-ffi 0.3.7,
Noir 1.0.0 기반으로 저장소에 포함한 noir_rs, barretenberg 6.0.0 — 회로 산출물을 만든 것과 같은
barretenberg)로 빌드하고 `../scripts/sync-mopro-bindings.sh`가 여기에 씁니다.

`.npmrc`는 `ignore-scripts=true`입니다. 의존성 중 설치 스크립트가 있는 것은 바인딩
패키지의 devDependencies로 들어오는 lefthook뿐인데, 첫 설치 때 저장소 루트에
`lefthook.yml`을, `.git/hooks`에 git hook을 만들었습니다.

### 회로

회로 파일(회로 JSON, SRS, 검증 키)은 앱 안에 들어 있고, 증명하려고 내려받는 것은
없습니다. `src/config/circuitFiles.json`이 앱에 넣는 파일마다 이 저장소 `circuits/`
아래의 원본 경로와 sha256(그 빌드의 `SHA256SUMS`와 같은 값)을 적어 두고,
`src/config/circuits.ts`가 이 표를 읽습니다. ownership과 age 회로의 SRS 파일은
바이트 단위로 같아서 앱에는 한 번만 넣습니다. 모두 여덟 파일, 약 38 MB입니다.

빌드가 `scripts/stage-circuit-files.js`로 `circuits/mdl/*/target/`에서 복사합니다.
원본 파일이 없거나 sha256이 표와 다르면(age의 SRS가 공유 SRS와 달라져도) 빌드를
거부합니다.

- iOS: "Bundle circuit files" 빌드 단계가 `.app` 안 `circuits/`에 씁니다.
  `scripts/build-simulator.sh`와 `scripts/build-device.sh`는 만든 `.app`을
  `node scripts/stage-circuit-files.js verify <app>/circuits`로 확인합니다.
- Android: Gradle 태스크 `stageCircuitFiles`가 모든 빌드 변형의 생성 에셋
  `circuits/` 아래에 씁니다.

실행 중에는(`src/services/circuitFiles.ts`, `src/services/circuitStorage.ts`) 증명할
때마다 모든 파일의 sha256을 표와 비교합니다. 다른 파일은 E2003으로 증명을 멈추고
prover에 넘기지 않습니다. iOS에서는 JSON과 검증 키를 번들에서 바로 읽고, SRS는
`Library/Caches/circuit-files/`에 한 번 복사합니다. prover가 처음 읽는 SRS 옆에
reference string 폴더(`bn254-crs/`)를 쓰는데 번들은 읽기 전용이기 때문입니다.
Android에서는 모든 파일을 에셋에서 `files/circuit-files/`로 한 번 복사합니다. 복사는
임시 이름으로 쓰고 sha256을 확인한 뒤에 이름을 바꾸므로, 중간에 끊긴 복사는 다시
하고 쓰지 않습니다. 이전 버전이 `Documents/circuits/`에 내려받은 파일은 앱을 시작할
때 지웁니다.

이 파일들은 이 저장소 CI의 빌드 결과물(nargo 1.0.0, bb 6.0.0)이고, SDK가 확인하는
GIWA Sepolia 검증 컨트랙트가 이 파일들로 배포되었습니다
(`circuits/deployments/giwa-sepolia/`). 각 검증 컨트랙트의 바이트코드에 고정된 키의
`vk_hash`가 들어 있습니다. 설정 화면에는 앱에 든 회로 파일 묶음의 지문이 나옵니다.

## 앱 아이콘과 시작 화면

`swift scripts/make-icons.swift`가 `assets/brand/app-icon.svg`(브랜드 키트 v1.0,
masselabs/kproof-website d6eb2c1)를 iOS 앱 아이콘, iOS 시작 화면 로고, Android 런처
아이콘으로 그립니다. 브랜드 키트 요청대로 마크를 고치지 않고 크기만 바꿉니다.

## 실제 iPhone

```bash
# 환경 변수에 ASC_KEY_ID, ASC_ISSUER_ID, ASC_API_KEY(base64로 인코딩한 .p8)
scripts/build-device.sh <기기-UDID> staging
```

빌드 스크립트가 부르는 `scripts/dev-profile.py`는 팀 R4G32CVY29에 앱 ID
`com.masselabs.kproof`를 등록하고, 그 기기용 "KProof Development" 프로필을 설치합니다.
이미 있는 것은 다시 씁니다. 기기는 팀에 미리 등록되어 있어야 합니다. 빌드는 Release(JS
번들 포함, Metro 불필요)이고, 서명과 번들을 확인한 뒤 `devicectl`로 설치합니다. 처음 실행:
2026-10-27, iPhone 16 Pro Max, 프로필 유효기간 2027-10-27.

## 실제 Android 휴대폰

```bash
scripts/build-android-device.sh <adb-serial> staging
```

release 빌드는 debug 키가 아니라 KProof 업로드 키로만 서명합니다.
`android/app/build.gradle`이 `KPROOF_UPLOAD_STORE_FILE`, `KPROOF_UPLOAD_STORE_PASSWORD`,
`KPROOF_UPLOAD_KEY_ALIAS`, `KPROOF_UPLOAD_KEY_PASSWORD`(Gradle 속성이나 환경 변수)를 읽고,
하나라도 없으면 release 작업은 빠진 이름을 알리고 멈춥니다. debug 빌드는 debug 키를 그대로
씁니다. 스크립트는 `$HOME/.kproof/android-signing`(`kproof-release.p12`, alias `kproof`,
`password.txt`. 사본은 팀의 비밀 저장소에 있습니다)에서 키를 읽고, `apksigner`로 APK를 확인해
업로드 인증서(SHA-256 `46490237dab89fa9e7247afc2bd2c29d3ed2637d2b9aeb5c7550d10f326f3613`)로
서명된 경우에만 설치합니다. 다른 키로 서명된 KProof가 깔린 휴대폰은 업데이트를 거부하는데,
그 앱을 지우면 데이터도 지워지므로 스크립트는 그 일을 사람에게 맡깁니다.

## TestFlight

```bash
# 환경 변수에 ASC_KEY_ID, ASC_ISSUER_ID, ASC_API_KEY(base64로 인코딩한 .p8)
scripts/testflight.sh staging      # 아카이브, 업로드, App Store Connect가 VALID로 표시할 때까지 대기
python3 scripts/testflight-group.py   # 내부 그룹 "Internal"에 ZKProofport 내부 테스터를 그대로 추가(여러 번 실행해도 같음)
```

`testflight.sh`가 부르는 `scripts/appstore-profile.py`가 "KProof App Store" 프로필을
설치하고 빌드 번호를 정합니다(App Store Connect에 있는 가장 높은 빌드 + 1). App Store
Connect 앱: KProof (6827592413).

## 환경

`src/config/env.ts`에 환경(`development`, `staging`)마다 한 행이 있습니다: relay
callback 허용 목록, 모바일 신분증 가져오기(KProof 서버 origin, 서비스 코드,
모바일 신분증 앱의 패키지와 URL scheme), 휴대폰 본인확인 origin(`identity`). 모르는
환경 이름이나 `identity`가 없는 행은 예외를 던집니다. 빌드의
환경은 `src/config/buildEnv.ts`에서 정합니다.

## 예외 상황

코드보다 먼저 정리한 예외 상황 표와 각 행을 지키는 테스트 이름은
[README.md의 "Edge cases"](README.md#edge-cases-written-before-the-code-each-row-names-its-test)에
있습니다. 테스트 이름이 영어라 한 곳에만 둡니다.

### 끝에서 끝까지(사람과 실제 휴대폰이 필요)

정부 모바일 신분증 앱은 실기기에서만 돌아가므로, 전체 경로는 모바일 신분증이 설치된
휴대폰에서 수동으로 확인합니다.

1. 신분증 종류(주민등록증, 운전면허증, 국가보훈등록증, 외국인등록증)마다 가져오고, 신분증
   화면에서 저장된 항목을 확인합니다.
2. https://stg-demo.koreanproof.com 에서 회로마다 요청을 하나씩 만들고, 휴대폰에서
   딥링크를 열어 승인한 뒤, 데모가 `completed`를 받고 SDK가 고정된 GIWA Sepolia 검증
   컨트랙트로 증명을 검증하는지 봅니다.
3. 하나는 거절(데모에 `cancelled`), 하나는 시간 초과(데모에 `expired`, 늦은 답에는 앱이
   E1003), 이미 답한 링크를 다시 열기(앱이 E1007, 아무것도 보내지 않음).

## 휴대폰 본인확인

증명을 만들기 전에 신분증 주인의 유효한 휴대폰 본인확인이 있어야 합니다. 설정의
"휴대폰 본인확인"이 없음 / 날짜·시각까지 / 만료됨을 보여 주고 본인확인을 엽니다. 유효한
본인확인 없이 요청을 승인하면 본인확인을 먼저 열고 끝나면 증명합니다.

1. 환경 행의 `identity.serverOrigin`(`src/config/env.ts`. 없으면 예외)에
   `POST /identity/v1/sessions`. 저장한 신분증이 모두 같은 사람이면 그 이름과
   생년월일을, 아니면 빈 본문을 보냅니다.
2. 돌아온 화면 주소는 그 origin의 이 세션 화면이어야 하고, WebView에서 엽니다
   (`src/screens/IdentityVerificationScreen.tsx`). 다른 앱으로 가는 링크(은행·인증서 앱,
   Android `intent://`)는 밖에서 열고 화면은 그대로 둡니다. 그 앱들에서 돌아오는
   `kproof://identity`는 KProof를 앞으로 가져오기만 합니다. 화면은 `identity:done`,
   `identity:closed`, `identity:error`를 알립니다.
3. done이면 `GET /identity/v1/keys`, 이어서 문장을 한 번
   (`GET /identity/v1/sessions/:id/statement`, `X-Identity-App-Token`) 받습니다. 문장의
   정규 JSON(키 정렬, 공백 없음)에 대한 ES256 서명이 문장이 가리키는 키로 검증되어야 하고,
   이 휴대폰 시계로 만료 전이어야 하며, 미리 채웠다면 같은 사람이어야 합니다. 그다음 신분증
   보관 항목에 저장합니다(`src/services/identityVerification.ts`,
   `src/domain/identityStatement.ts`).
4. 증명(`src/services/answerFlow.ts`)은 생체 인증으로 보관 항목을 다시 읽고, 유효한
   본인확인이 없으면(E7006) 또는 다른 사람의 것이면(E7005. 이름은 유니코드 NFC 뒤
   비교하고 공백은 그대로, 생년월일은 같아야 함) 증명하지 않습니다. 유효는 지금 <
   `expiresAt`입니다.

## 모바일 신분증 가져오기

사용자가 신분증 종류를 고르면 모바일 신분증 앱이 열립니다(Android: activity result,
iOS: `kproof://verify`로 돌아오는 URL scheme). 휴대폰이 네이티브 코드
(`native/kproof-native`)에서 가져오기용 RSA-2048 키 쌍을 만들고, KProof 서버가 그 공개키를
담은 요청에 서명하며, 모바일 신분증 앱은 그 키로 답을 암호화합니다. 휴대폰은 답을 열어 이
요청에 대한 답인지 확인하고, 안의 credential로 신분증을 만듭니다. credential 종류가 신분증
종류를 정합니다(`src/services/submission.ts`의 `CREDENTIAL_TYPES`). 고른 종류와 다르면
저장하지 않고, 고른 신분증을 대표 신분증으로 바꾼 뒤 다시 가져오라고 안내합니다(E6007).
이어서 서버가 credential마다 id로 상태를 확인합니다. 키 쌍은 결과와 상관없이 버립니다.

### 회로의 `ci` 입력

모든 회로는 비공개 88바이트 입력 `ci`로 사람마다 하나인 값을 만듭니다:
`nullifier = keccak(keccak(ci) ‖ keccak(scope))`. 신분증 주인의 유효한 휴대폰
본인확인이 있으면 그 사람마다 하나인 값이 들어가고(아래 `identity`) 신분증 자체의 재료는
읽지 않습니다(`src/domain/ciSlot.ts`의 `ciSlotForProof`). 없으면 가져올 때 정하고,
규칙은 환경과 상관없이 하나입니다.

1. 신분증에 주민등록번호가 있으면: 이름, 생년월일, 주민등록번호의 해시(`name_birth_rrn`).
2. 없고 CI가 있으면: CI 그대로(`ci`).
3. 둘 다 없으면: 저장하지 않습니다(E6006).

어떤 재료를 썼는지 신분증에 기록합니다(`ciSource`). CI는 그것이 재료일 때만 저장합니다.
나중에 항목이 다른 재료를 고르게 된 신분증은 다시 가져와야 증명할 수 있습니다(E2005).
배치:

| 재료 | 88바이트 |
|---|---|
| `identity` | `0x03` ‖ keccak256(`kproof:ci-slot:identity:v1` ‖ `0x00` ‖ 본인확인의 32바이트 값) ‖ 0 55바이트 |
| `ci` | CI의 ASCII 88바이트(base64 86자 뒤에 `==`) |
| `name_birth_rrn` | `0x01` ‖ keccak256(preimage) ‖ 0 55바이트; preimage = `kproof:ci-slot:name-birth-rrn:v1` ‖ `0x00` ‖ 이름 길이(1바이트) ‖ 이름(유니코드 NFC, UTF-8, 64바이트 이하) ‖ 생년월일(`YYYYMMDD`, ASCII 숫자 8자) ‖ 주민등록번호(ASCII 숫자 13자, 앞 6자리가 생년월일의 `YYMMDD`) |

첫 바이트가 재료를 가릅니다: CI의 바이트는 모두 `0x2B`-`0x7A` 안에 있습니다. CI는
보유자가 서명한 nonce에서 요청 nonce 뒤에 UTF-8 `<ci>[&<전화번호>]`의 hex로 옵니다.
전화번호는 버립니다.

나이 증명은 출생 연도와 올해를 비교합니다(연 나이). 화면에도 "출생 연도 기준"이라고 씁니다.

## 라이선스

코드: MIT([../LICENSE](../LICENSE)). Pretendard(`assets/fonts`, v1.3.9 릴리스의 정적 OTF를
수정 없이 사용)는 SIL Open Font License(`assets/fonts/OFL.txt`)를 따릅니다.
`assets/brand`의 KProof 마크는 브랜드 키트에서 왔으며 MIT 라이선스 대상이 아닙니다.
