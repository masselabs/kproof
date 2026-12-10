# KProof app

**English** | [한국어](README.ko.md)

The KProof mobile app (React Native 0.81.4, iOS first). It imports a Korea
Mobile ID (모바일 신분증) once, keeps it on the phone, and answers proof requests
from services with a zero-knowledge proof generated on the device.

- No wallet, no account, no server-side proving.
- Bundle id `com.masselabs.kproof`, display name `KProof`, URL scheme `kproof`.
- Circuits: `mdl_kr_ownership`, `mdl_kr_age`, `mdl_kr_region`. Their files
  ship inside the app (see "Circuits" below).

## What leaves the phone

| Data | Where it goes | When |
|---|---|---|
| The public half of a key pair made for one import (RSA-2048; the private half stays in the phone's native code and is discarded after the import) | The KProof server, which signs the request the mobile ID app shows | Only while importing an ID ("신분증 추가") |
| App attestation for that import: on iOS, once per install, the hardware key's attestation and its id, and for each import a signature over a one-time server challenge, the import's public key and the service code; on Android, for each import, the certificate chain of a hardware key made for that import and deleted afterwards (no ID data, no device identifier) | The KProof server, which checks the request comes from the KProof app on a real device | While importing an ID, before the request is signed |
| The ids of the credentials the mobile ID app returned (no ID data) | The KProof server, which checks whether each one is still valid | Once per import, after the phone has opened the answer |
| A proof and its public inputs (scope hash, nullifier, the requested birth-date range or area-list hash) | The callback URL of the request, which must be a KProof relay on the allow-list | When the person approves a request |
| `generating`, `cancelled`, `error` + an error code | Same callback | While answering a request |
| The name and birth date of the stored IDs, only when every stored ID names the same person (they are then fixed on the verification page) | The KProof server, which opens a phone identity verification session | When the person starts phone identity verification |
| What the person enters on the phone identity verification page, and the certificate app they choose there | That page (served by the KProof server) and the certificate app | During phone identity verification |

Nothing else is sent. The ID data itself (name, birth date, and when the ID
carries them address, resident registration number, CI and photo) comes back from
the mobile ID app encrypted to the import's key and is opened on the phone; it
never passes through a server. It is stored in ONE Keychain item
(Android: Keystore, AES-GCM) whose access control requires biometrics
(`BIOMETRY_CURRENT_SET`), or the device passcode on a device with no biometrics
enrolled. Re-enrolling Face ID / fingerprints invalidates the item; the app then
asks the person to import the ID again. History is kept on the phone only
(AsyncStorage, plain text: what was proven, to whom, when, and the outcome; no
ID data). The phone identity verification result (a statement the KProof
server signs: name, birth date, nationality, a one-per-person value and its
validity period) is kept in the same Keychain item as the IDs.

## Build

Prerequisites: Node `>=20.19.4` (`.nvmrc` says 24), Xcode with an iOS
simulator, Ruby from `.ruby-version` with Bundler (`Gemfile` pins CocoaPods
1.16.1), and for the prover the toolchain `../scripts/install-mopro-toolchain.sh`
installs.

`native/kproof-native` holds the app's own native code (the per-import key and
the mobile ID app launch, app attestation), autolinked through `react-native.config.js`.
`cd android && ./gradlew :kproof-native:testDebugUnitTest` and
`native/kproof-native/ios-test/run.sh` test its key code without a device.
iOS app attestation needs no entitlement: a locally signed build uses the
development environment and a TestFlight or App Store build uses production
(documentation of `com.apple.developer.devicecheck.appattest-environment`).
Android needs 8.0 (API 26) or later.

```bash
../scripts/mopro_build.sh         # builds the prover from ../mopro into app/mopro_bindings
cd app
npm install                       # .npmrc: ignore-scripts (see below)
(cd ios && bundle install && bundle exec pod install)
npm run typecheck && npm test
npx react-native run-ios          # or open ios/KProof.xcworkspace
```

### The prover bindings (`mopro_bindings/`)

`package.json` depends on `"mopro-ffi": "file:./mopro_bindings"`. The binding
package's sources and templates (podspec, `package.json`, `cpp/`, `ios/`,
`src/`, `lib/`, Android build files) are tracked. The native libraries are build
output and are NOT committed: `MoproFfiFramework.xcframework/**/*.a` (~150 MB
per iOS slice) and `android/src/main/jniLibs/`. `../scripts/mopro_build.sh`
builds them from `../mopro` (mopro-ffi 0.3.7, the vendored noir_rs on Noir
1.0.0, barretenberg 6.0.0 -- the barretenberg the circuit artifacts were built
with) and `../scripts/sync-mopro-bindings.sh` writes them here.

`.npmrc` sets `ignore-scripts=true`. The only install script in the tree is
lefthook's postinstall, pulled in through the binding package's
devDependencies; it wrote a `lefthook.yml` at the repository root and a git
hook into `.git/hooks` on the first install.

### Circuits

The circuit files (circuit JSON, SRS, verification key) ship inside the app;
the app downloads nothing to prove. `src/config/circuitFiles.json` lists every
packaged file with its source under this repository's `circuits/` and its
sha256 (equal to that build's `SHA256SUMS`); `src/config/circuits.ts` reads it.
The ownership and age circuits use byte-identical SRS files, so the app carries
that file once: eight files, about 38 MB.

The build copies them from `circuits/mdl/*/target/` with
`scripts/stage-circuit-files.js`, which refuses to build when a source is
missing or its sha256 differs from the table (and when the age SRS no longer
equals the shared one):

- iOS: the "Bundle circuit files" build phase writes them to `circuits/` in the
  `.app`. `scripts/build-simulator.sh` and `scripts/build-device.sh` check the
  built `.app` with `node scripts/stage-circuit-files.js verify <app>/circuits`.
- Android: the Gradle task `stageCircuitFiles` writes them to generated assets
  under `circuits/` for every variant.

At run time (`src/services/circuitFiles.ts`, `src/services/circuitStorage.ts`)
every file is hashed against the table before each proof; a file that differs
stops the proof with E2003 and is never handed to the prover. On iOS the JSON
and key are read in the bundle; the SRS is copied once to
`Library/Caches/circuit-files/`, because the prover writes its reference-string
folder (`bn254-crs/`) next to the first SRS it loads and the bundle is
read-only. On Android every file is copied once from the assets to
`files/circuit-files/`. A copy is written under a temporary name, hashed and
then renamed, so a copy cut short is redone, never used. Files earlier versions
downloaded to `Documents/circuits/` are deleted at launch.

The files are this repository's CI build (nargo 1.0.0, bb 6.0.0); the Base
Sepolia verifiers the SDK checks against were deployed from them
(`circuits/deployments/giwa-sepolia/`), and each verifier's bytecode embeds the
`vk_hash` of the pinned key. Settings shows a fingerprint of the packaged file
set.

## App icon and launch screen

`swift scripts/make-icons.swift` renders `assets/brand/app-icon.svg` (brand kit
v1.0, masselabs/kproof-website d6eb2c1) into the iOS app icon set, the iOS
launch logo and the Android launcher icons. The mark is drawn as supplied and
only scaled, as the brand kit asks.

## Physical iPhone

```bash
# ASC_KEY_ID, ASC_ISSUER_ID, ASC_API_KEY (base64 .p8) in the environment
scripts/build-device.sh <device-udid> staging
```

`scripts/dev-profile.py` (called by the build script) registers the app id
`com.masselabs.kproof` on team R4G32CVY29 and installs the "KProof
Development" profile for that device, reusing what already exists. The device
must already be registered on the team. The build is Release (the JS bundle is
embedded, no Metro) and is checked for its signature and bundle before
`devicectl` installs it. First run 2026-10-27: iPhone 16 Pro Max, profile valid
to 2027-10-27.

## Physical Android phone

```bash
scripts/build-android-device.sh <adb-serial> staging
```

Release builds sign with the KProof upload key and never with the debug key:
`android/app/build.gradle` reads `KPROOF_UPLOAD_STORE_FILE`,
`KPROOF_UPLOAD_STORE_PASSWORD`, `KPROOF_UPLOAD_KEY_ALIAS` and
`KPROOF_UPLOAD_KEY_PASSWORD` (Gradle properties or environment variables), and
a release task without them stops naming what is missing. Debug builds keep the
debug key. The script reads the key from `$HOME/.kproof/android-signing`
(`kproof-release.p12`, alias `kproof`, and `password.txt`; a copy is in the
team's secret store), checks the APK with `apksigner` and installs only when it
is signed by the upload certificate, SHA-256
`46490237dab89fa9e7247afc2bd2c29d3ed2637d2b9aeb5c7550d10f326f3613`. A phone
holding a KProof signed with another key refuses the update; removing that app
deletes its data, so the script leaves that to a person.

## TestFlight

```bash
# ASC_KEY_ID, ASC_ISSUER_ID, ASC_API_KEY (base64 .p8) in the environment
scripts/testflight.sh staging      # archive, upload, wait until App Store Connect lists the build as VALID
python3 scripts/testflight-group.py   # internal group "Internal" with ZKProofport's internal testers (idempotent)
```

`scripts/appstore-profile.py` (called by `testflight.sh`) installs the
"KProof App Store" profile and picks the build number: one above the highest
build App Store Connect has. App Store Connect app: KProof (6827592413).

## Environments

`src/config/env.ts` holds one row per environment (`development`, `staging`):
the relay callback allow-list, the mobile ID import (the KProof server
origin, the service code, the mobile ID app's package and URL scheme) and the
phone identity verification origin (`identity`). An unknown environment name,
or a row without `identity`, throws. The build's environment is set in
`src/config/buildEnv.ts`.

## Edge cases (written before the code; each row names its test)

Deep link (`kproof://proof-request?data=<base64url JSON>`), parsed by
`src/domain/request.ts`:

| Case | Expected | Test |
|---|---|---|
| No `data` parameter; empty `data` | refused, E1001 | `request.test.ts` "refuses a link without data" |
| `data` not base64url (`+`, `/`, `=`, spaces, `%`) | refused, E1001 | `request.test.ts` "refuses non-base64url data" |
| Valid base64url but not JSON; JSON but not an object (array, string, null) | refused, E1001 | `request.test.ts` "refuses data that is not a JSON object" |
| Other scheme / host / path (`kproof://other`, `https://...`) | refused, E1001 | `request.test.ts` "refuses another route" |
| `data` longer than 16384 characters | refused before decoding, E1006 | `request.test.ts` "refuses an oversized payload" (16384 accepted, 16385 refused) |
| `requestId` missing or not a v4 UUID | refused, E1001 | `request.test.ts` "requestId must be a v4 UUID" |
| Unknown `circuitId`, including `toString`, `__proto__`, `constructor`, empty, non-string | refused naming the id, E1002 | `request.test.ts` "unknown circuit ids are refused by name" |
| `callbackUrl` host not on the environment's allow-list; look-alike hosts (`stg-api.koreanproof.com.evil.com`, `evil.com/stg-api.koreanproof.com`, userinfo `stg-api.koreanproof.com@evil.com`) | refused naming the host, E1004 | `request.test.ts` "callbackUrl host must be on the allow-list" |
| `callbackUrl` `http://` instead of `https://`, other port, other path, query or fragment | refused, E1004 | `request.test.ts` "callbackUrl must be exactly the relay callback" |
| `inputs.scope` missing, not a string, empty, whitespace-only, 257 characters, control characters | refused, E1005 | `request.test.ts` "scope rules" |
| Top-level `scope` present and different from `inputs.scope` | refused, E1005 | `request.test.ts` "a top-level scope must equal inputs.scope" |
| age `label` + `conditions`: no label, blank, 81 characters, a line break; no condition, 17; an end with the wrong digit count, an unknown digits pattern, group 16, an empty / repeated / out-of-range digit set, a set over two digits, an unknown key; the old `birthFrom`/`birthTo` and `ageThreshold` shapes | refused, E1005 (the SDK's `checkLabel` / `checkConditions`); 80 characters, 16 conditions, wrapping month-day ranges and digit sets accepted | `request.test.ts` "age: a label and 1 to 16 conditions" |
| `regions`: retired si/do names (`전라북도`, `강원도`), an unknown first word, 5 words, a dong on a one-word area, mixed word counts, duplicates, 17 areas, unknown keys | refused, E1005 (the SDK's `checkRegions`); 1 to 4 words with or without a dong accepted, spaces folded | `request.test.ts` "region: a list of areas under the SDK rules" |
| Region complex and building: a complex without its dong outside an eup/myeon, a reference holding only the dong, no reference, no detail before it, a unit (`1001호`) or `101` asked as the building, a complex spaced differently from the ID | not met (`noDong` / `noComplex` / `noBuilding` / `regionDiffers`): proving answers E2002; spacing differences match | `mdlInputs.test.ts` "region: the leading words of the address, and the legal dong, against the listed areas" and "the address readers agree with the circuit cases" |
| Extra keys in `inputs` the circuit does not take | refused, E1005 | `request.test.ts` "unknown input keys are refused" |
| `dappName` / `message` with control characters, over 100 / 500 characters | refused, E1005 | `request.test.ts` "display text rules" |
| Korean, emoji and mixed-script `dappName`, `message`, `scope` | accepted unchanged | `request.test.ts` "keeps Korean and emoji text" |
| HTML / SQL-shaped text in `dappName` | accepted as plain text (React Native renders no markup) | `request.test.ts` "keeps hostile text as data" |
| `returnScheme` not a bare custom scheme (`https://`, `bank://pay?x`) | refused, E1005 | `request.test.ts` "returnScheme rules" |
| Same `requestId` already answered on this phone | not shown again, not re-answered, E1007 | `relayAnswer.test.ts` "a second answer for the same request is not sent", "an answer from an earlier run blocks a new one (persisted)", "answeredStore" |

Mobile ID import (`src/services/idImport.ts`, `src/services/submission.ts`, `src/services/submissionCipher.ts`):

| Case | Expected | Test |
|---|---|---|
| Happy path | only `{svcCode, publicKey}` and then `{trxcode, vcIds}` reach the server; the card holds name, birth, address, registration number, photo and `ciSource: name_birth_rrn`; no ci; the key is discarded; no personal value in a log line | `idImport.test.ts` "sends only the public key and the credential ids ..." |
| The answer as JSON or as URL-safe base64 of JSON | both open | `idImport.test.ts` "accepts the answer as URL-safe base64 ..." |
| The signed request carries another key or another nonce than the server named | refused before the mobile ID app opens, E6001 | `idImport.test.ts` "a signed request carrying another key ...", "... another nonce" |
| The server refuses (400 / 429) or fails (5xx, network) | E6008 / E6001, key discarded | `idImport.test.ts` "session failure ..." |
| The person cancels in the mobile ID app or in KProof; no answer within the limit | E6003 / E6002, key discarded | `idImport.test.ts` "outcome ...", "no answer within the time limit ..." |
| No mobile ID app; an unknown activity result | E6004 naming it | `idImport.test.ts` "outcome ...", `idAppReturn.test.ts` "Android activity result" |
| The mobile ID app reports a failure (its codes 20901, 90001, 20301, ...) | mapped to E6003 / E6009 / E6004, an unknown code named | `idImport.test.ts` "outcome ...", "an unknown failure code is named" |
| The answer is for another transaction or nonce, uses another scheme (keyType 2, encryptType 1, presentType 2), is damaged, or names another holder | E6001 naming the reason, nothing sent | `idImport.test.ts` "an answer for ... is refused" |
| The holder's signed nonce does not contain the request's nonce | E6001 | `idImport.test.ts` "a holder signature over another nonce is refused" |
| Ciphertext from the verifier library's own encryptor (empty, 1, 15, 16, 17 bytes, UTF-8, photo-sized) | opens byte for byte | `submissionCipher.test.ts` (vectors; `kproof-dev/scripts/check-submission-cipher.sh` regenerates them) |
| Malformed ciphertext, other key block sizes, a seed of the wrong length | E6001 before the key module is asked | `submissionCipher.test.ts` "what is refused ..." |
| A revoked, paused or unknown credential; a status check that cannot complete | E6009 / E6010, nothing stored | `idImport.test.ts` "a revoked or paused credential ...", "a status check that cannot be completed ..." |
| Status statement (`domain/statusStatement.ts`): `"kproof-status-v1" \|\| sha256(vc id) \|\| not_before \|\| not_after` (KST `YYYYMMDD`), P-256 over its SHA-256, one per credential id, kept on the card | byte layout equals the server's fixed vector; window valid on its first and last KST day only; a signature for another id, window or key fails; high s accepted and turned low for the circuit; key id is the key's RFC 7638 thumbprint | `statusStatement.test.ts` |
| When a statement is fetched: after the unlock at launch, on coming to the foreground unlocked, on any opened link, right after an import, from the home screen's retry, and when a proof starts with a missing or expired one. Only the card's credential ids are sent to `POST /sp/v1/credential-status` | a current statement: no call at all; one check at a time, a trigger during a check runs one more after it; locked: nothing checked | `statusCheck.test.ts`, `openedUrl.test.ts` "every opened link ...", `AddIdScreen.test.ts`, `answerFlow.test.ts` "the status statement at proof time" |
| Every credential accepted | statement verified with `GET /sp/v1/status-key` (its id must be the key's thumbprint), must cover the phone's KST date, stored on the card; a proof then goes ahead | `statusRefresh.test.ts`, `credentialStatus.test.ts` |
| One credential not accepted (revoked, suspended, unknown) | the card is DELETED; E2006 tells the person to bring it in again; at proof time nothing is sent to the relay | `statusCheck.test.ts`, `answerFlow.test.ts` "revoked: E2006 ..." |
| No network, the server or chain unreachable, a malformed, unverifiable or self-contradicting answer | card kept; the home card shows a spinner while checking, then "needs a check" with a retry; a proof stops with E2007 before the relay hears anything and can be retried; a card without credential ids: E2008 (import again) | `statusCheck.test.ts`, `HomeScreen.test.ts` "the card's status statement", `answerFlow.test.ts` |
| A stored statement that does not fit its card (shape, key id, dates, signature count) | left off on read, the card kept; the next check fetches a new one | `vault.test.ts` "the credential ids and the status statement on a card" |
| Another card than the one chosen | E6007 naming both, status not checked | `idImport.test.ts` "another card than the one chosen ..." |
| Unknown credential type (`passportcert`, `__proto__`, empty, upper case) | E6005 naming it | `idImport.test.ts` "credential type ... is refused by name" |
| Missing or blank name / birth; impossible dates; name over 64 bytes; address over 256 bytes; registration number not 13 digits | E6006 naming the field; 64 / 256 bytes kept | `idImport.test.ts` "... is E6006", "boundaries ..." |
| No identity credential, two of them, conflicting address updates, 9 credentials, a repeated id, two holders | E6006 | `idImport.test.ts` "structure: ..." |
| An address-update credential | replaces the printed address; every credential id is checked | `idImport.test.ts` "an address-update credential ..." |
| Korean, emoji, markup- or SQL-shaped names | kept as data | `idImport.test.ts` "a card with no address ...", "text that looks like markup or SQL is kept as data" |
| iOS return link: success true/false, `result` instead of `success`, `+` and escapes in `data`, repeated or broken parameters, nobody waiting, a newer import replacing an older wait | parsed, refused or reported as listed | `idAppReturn.test.ts` |
| A card with no recorded ci-input material, an unknown one (`__proto__`, `toString`, `name_birth`), or one its fields no longer select (recorded CI but a registration number is stored; recorded registration number but none stored; a registration number for another birth date) | without a phone identity verification: refused (E2005); with a valid one of the holder: proves with the verification's value | `ciSlot.test.ts` "a stored card", "without a material, the card's own material decides ...", `answerFlow.test.ts` "with a valid verification, a card whose own ci-slot material ..." |
| A CI card answering a request | with a valid verification, the verification's value is the `ci` input, not the CI | `answerFlow.test.ts` "a CI card with a valid verification proves with the verification's material, not the CI" |
| App attestation: the bound value `SHA-256(challenge ‖ SHA-256(public key DER) ‖ UTF-8(svcCode))`; 0 / 1 / 31 / 33 / 64-byte challenges; Korean, emoji, `%_\\` and markup-shaped service codes | byte for byte with node and with vectors computed in Python; anything but 32 bytes refused | `appAttestation.test.ts` "the bound value" |
| iOS: first import, later imports, another server origin | registers once (attestKey over SHA-256 of its own challenge), then one assertion per import; another origin registers again | `appAttestation.test.ts` "first import ...", "later imports ...", "a registration belongs to one server ..." |
| iOS: unsupported device or simulator, key generation failing, attestKey failing, the attestation service unreachable, a registration refused (400, 403, 500, another key id) or unreachable, a challenge that cannot be had or is malformed (31 / 33 bytes, empty, whitespace, null, number, URL-safe alphabet, markup) | no attestation, a reason code logged, the import goes on; an unreachable attestation service keeps the key for the next import, everything else drops it | `appAttestation.test.ts` "an unsupported device ...", "attestKey failing ...", "... unreachable ...", "a registration the server does not accept ...", "a challenge that cannot be had ..." |
| iOS: the stored key gone from the device (invalid key), and again after registering a new one; an unreadable stored record (`{`, `null`, `__proto__`, missing fields); storage failing | registered again once, never a third time; replaced; no attestation | `appAttestation.test.ts` "a stored key the device lost ...", "... (no loop)", "an unreadable stored record ...", "storage that fails ..." |
| Android: the chain from the native key | made with the bound value, passed through unchanged, leaf first; 2 and 10 certificates sent; 0, 1, 11, empty, non-base64, non-string, not an array refused; a native failure or no challenge sends none | `appAttestation.test.ts` "Android" |
| Android native key: secure element first, the trusted environment when there is none or it refuses; the key deleted after success, after a generation failure, after a chain failure; a failed delete is a failure; challenge of 0 / 1 / 31 / 33 / 64 bytes | as listed | `native/kproof-native/android/src/test/.../AppIntegrityCoreTest.kt` (Gradle) |
| The session with and without an attestation; a 403 `attestation_required`; a 403 `attestation_failed` once and twice; another 403 (`forbidden`, none, `__proto__`, `toString`) | sent as produced; sent without one; E6011, no retry; attested afresh once (registration forgotten), then E6011 after exactly two sessions; E6001, no retry. Key discarded every time; no attestation value in a log line | `idImport.test.ts` "app attestation on the session" |
| An unknown platform (`web`, `__proto__`, `toString`, empty) | an error naming it | `appAttestation.test.ts` "platform" |
| The native key: RSA-2048 e=65537, OAEP SHA-256 opens and SHA-1 does not, wrong handle, short block, discard | as listed | `native/kproof-native/android/src/test/.../SessionKeyCoreTest.kt` (Gradle), `native/kproof-native/ios-test/run.sh` (macOS) |

The circuits' `ci` input (`src/domain/ciSlot.ts`, see "Importing a mobile ID"):

| Case | Expected | Test |
|---|---|---|
| Registration number only; CI only; both; neither | `name_birth_rrn`; the CI; `name_birth_rrn` with the CI ignored and not stored; refused (E6006 at import). There is no name + birth date only material | `ciSlot.test.ts` "which material fills the slot", `idImport.test.ts` "the circuits' ci input ..." (4 cases) |
| Registration number present but malformed while CI is present | an error, never a step down to the CI | `ciSlot.test.ts` "a present but malformed registration number is an error ..." |
| Same input, repeated calls; two golden vectors computed outside the app (Python NFC + UTF-8 preimage, foundry `cast keccak`) | identical bytes | `ciSlot.test.ts` "golden vector for ...", "the same input gives the same bytes ..." |
| Korean name in NFD vs NFC; Latin `e` + combining acute vs `é` | identical bytes | `ciSlot.test.ts` "NFD and NFC spellings ..." |
| An engine whose `normalize()` returns its input | refused before hashing | `ciSlot.test.ts` "an engine whose normalize() does nothing ..."; the Hermes build in `ios/Pods/hermes-engine` (RN 0.81) composes NFD Hangul, checked with its `hermes` CLI |
| Korean, emoji, Cyrillic + Han + Hangul, markup / SQL / `%_\` names | accepted as data | `ciSlot.test.ts` "Korean, emoji, mixed scripts ..." |
| Name of 64 bytes after NFC; 65; 129; an NFD name of 127 bytes that composes to 64 | accepted; refused; refused; accepted, same bytes as NFC | `ciSlot.test.ts` "name length ..." |
| name / birth / rrn / ci each: absent, `null`, empty, whitespace (incl. U+3000), wrong type | refused naming the field and the case | `ciSlot.test.ts` "missing, empty, whitespace and malformed fields" |
| Name with newline, tab, C1 control, lone surrogate | refused | same |
| Registration number of 12 / 14 digits, a dash, a letter, full-width digits | refused | same |
| Registration number whose first six digits are not the birth date's YYMMDD | refused (E6006 at import) | same, `idImport.test.ts` "a registration number for another birth date ..." |
| Wrong check digit; century digit not matching the birth year | accepted (not validated: numbers assigned since October 2020 end in random digits, and the format of the test environment's numbers is unknown) | `ciSlot.test.ts` "the check digit is not validated ...", "another century, same YYMMDD" |
| CI of 87 / 89 characters, no `==`, URL-safe alphabet, whitespace only | refused, E6006 at import even when a registration number decides the material | `ciSlot.test.ts`, `idImport.test.ts` "CI that is not 88 base64 characters ..." |
| CI after the nonce in the holder's signature: present, with a phone number after `&`, empty before `&`, not hex, odd hex, not UTF-8, the nonce not first | stored (phone number dropped); no CI; E6001 for the malformed ones | `idImport.test.ts` "CI in the signed nonce ...", "a signed nonce with ...", "an empty CI before & ..." |
| Domain separation | a derived slot starts with 0x01, outside the CI alphabet (0x2B-0x7A); the two materials differ for one person; the label is inside the hash | `ciSlot.test.ts` "domain separation" |
| No personal value in an error, a log line or a server request | asserted | `ciSlot.test.ts` "an error message never carries a field value", `idImport.test.ts` |
| The 88-byte input accepted by the circuits themselves | not run here: no script in the repository feeds app-built inputs to `nargo execute`. The circuits take any 88 bytes as `ci` and compute only `keccak(keccak(ci) ‖ scope)`, which `mdlInputs.test.ts` checks byte for byte | — |

Storage and lock (`src/services/vault.ts`, `src/domain/lock.ts`):

| Case | Expected | Test |
|---|---|---|
| Biometric prompt cancelled / failed | stays locked, E4001, nothing read | `vault.test.ts` "a cancelled prompt leaves it locked" |
| No biometrics and no device passcode | blocked with E4002 (the app cannot protect the ID) | `vault.test.ts` "no device security is a blocker" |
| Vault item missing (first run) | an empty vault is created, then read through the prompt | `vault.test.ts` "first run creates an empty vault, then reads it through the prompt" |
| Vault item present but not JSON / wrong shape / unknown card type inside; item exists but cannot be read (biometrics re-enrolled) | E4003; the lock screen offers to wipe and start again; never treated as empty silently | `vault.test.ts` "a corrupted vault is reported", "an item that exists but cannot be read is E4003", "a Keychain that cannot be queried is E4003, not a cancelled prompt" |
| Card deleted | removed from the vault; requests needing it show E2001 | `vault.test.ts` "round trip, replacing a card of the same type, and deleting a card", `answerFlow.test.ts` "no card for the chosen type sends nothing (E2001)" |
| Background 59 s / 59.999 s / 60 s / 61 s / 1 h | locks at 60 s and above | `lock.test.ts` "background for %i ms" |
| Cold start | locked | `lock.test.ts` "starts locked" |
| Proof without re-authentication | impossible: the proof path re-reads the vault through the prompt | `answerFlow.test.ts` "re-authenticates before proving; sends generating then completed" |

Proving and answering (`src/services/answerFlow.ts`, `src/services/relayAnswer.ts`, `src/services/circuitFiles.ts`):

| Case | Expected | Test |
|---|---|---|
| Card's birth date outside the requested range; card has no address; address outside every listed area (si/do, dong, complex, building) | approve stays enabled and the proof is attempted; the circuit refuses, `error` + E2002 is sent once with fixed text (no birth date, no address, not which part), the screen shows 요청한 조건에 맞지 않습니다 | `answerFlow.test.ts` "a card that does not meet the request's condition" (age, region, no personal data in any body), `RequestScreen.test.ts` "a card that does not meet the condition can approve" |
| The prover fails for a card that does meet the condition | E2004, not E2002 | `answerFlow.test.ts` "a prover failure on a card that does meet the condition stays E2004" |
| Declining a request the card does not meet | `cancelled` sent, never E2002 | `answerFlow.test.ts` "decline still answers cancelled" |
| Several cards imported; none; a card imported through another server | the Request screen lists the cards to choose from and offers importing a type not yet on the phone; with none, importing; a card from another server holds approve and offers importing it again (the import screen opens on that type). Each returns to the same pending request, a newly imported type selected | `RequestScreen.test.ts` "lists the imported cards ...", "with one card, offers adding another type ...", "a card imported while the request is open ...", "a card imported through another server ...", "no card ...", `AddIdScreen.test.ts` "opened to add a stored card again (replace) ..." |
| Circuit file missing from the package; digest differs (bundled file or copy); copy cut short; unknown circuit id | E2003 naming the file, never handed to the prover; a cut-short or changed copy is copied again; unknown id throws naming the known ones | `circuitFiles.test.ts`, `circuitStorage.test.ts`, `answerFlow.test.ts` "a circuit file that does not match ..." |
| Build step given a missing or changed source file | build refused, nothing written | `stageCircuitFiles.test.ts` |
| Prover throws | `error` + E2004 sent once | `answerFlow.test.ts` "prover failure answers error E2004 exactly once" |
| Relay answers 409 `already_answered` / `expired` | no retry; E1007 / E1003 shown | `relayAnswer.test.ts` "relay reply ..." (8 cases) |
| Relay answers other 4xx | no retry; E3002 shown | `relayAnswer.test.ts` |
| Relay answers 5xx; network down | E3003 / E3001 shown; nothing crashes | `relayAnswer.test.ts` |
| Two answers for one request (double tap, error after cancel) | the second is not sent | `relayAnswer.test.ts` |
| `generating` is sent before the proof, `completed` carries `proof`, `publicInputs`, `circuit` | exact bodies asserted | `answerFlow.test.ts`, `relayAnswer.test.ts` "bodies match kproof-server callback fields" |
| In-app proof (증명 tab, "앱에서 증명해 보기"): the SDK creates a real request on the build environment's relay with scope `kproof-app:in-app-proof`; its deep link goes through the ordinary link handler | exact relay calls and bodies asserted | `inAppProof.test.ts` "creates a real request ...", "age and region carry exactly their own input" |
| In-app proof with an age the SDK refuses (0, 151, 19.5, NaN) | refused before any relay call | `inAppProof.test.ts` "an age the SDK refuses never reaches the relay" |
| In-app proof in an environment the SDK has no network for (`development`, `production`, `__proto__`, empty) | throws naming it, no relay call | `inAppProof.test.ts` "an environment the SDK has no network for" |
| In-app proof with the relay down | the relay error is shown (E3001 / E3002 / E3003) | `inAppProof.test.ts` "a relay that is down surfaces its error"; the code mapping is on the screen and was checked on the device only |
| After answering an in-app request, the done screen reads the answer back from the relay and runs the SDK's `verifyAnswer` (including `eth_call` on the verifier) | each check shown; a non-completed answer or a wrong scope is not valid | `inAppProof.test.ts` "reads the answer back ...", "a completed answer with the wrong scope is not valid"; a real proof end to end only on the device |
| Delete one card from the Home screen | confirmation sheet; only that card leaves the vault; history stays | `vault.test.ts` "... deleting a card"; the screen was checked on the device only |
| Demo site link (Home, "What this ID can prove" open → Demo screen) | shown only when the build environment has a `demoUrl` (staging: stg-demo.koreanproof.com; development: none); opens exactly that address in the browser; a failed open shows E3004 | `DemoSite.test.ts`, `config.test.ts` "the demo site ..." |
| Input layout per circuit (field order and count, nullifier = keccak(keccak(ci) ‖ keccak(scope))) | matches the Noir `main()` signatures | `mdlInputs.test.ts`; also checked once by `nargo execute` on the pinned circuits (witness solves for all three; age 20 for a 2007 birth year fails `assert_age`) |

Phone identity verification (`src/services/identityVerification.ts`, `src/domain/identityStatement.ts`, `src/services/identityPage.ts`, the gate in `src/services/answerFlow.ts`):

| Case | Expected | Test |
|---|---|---|
| Happy path | keys, then the statement with `X-Identity-App-Token`; the ES256 check runs (spied) and passes; the record is written once to the vault item (spied) and reads back unchanged | `identityVerification.test.ts` "keys first, then the statement ..." |
| Signature by Node's own OpenSSL, 20 signatures (high-S and low-S); a flipped message byte, a flipped signature byte, another key | verifies; false | `identityStatement.test.ts` "ES256 against Node's own signatures" |
| Bad signature, another statement's signature, a flipped field, unknown `keyId` (`identity-9`, `toString`), no keys, a key listed twice, another algorithm, a key with a private part | E7003, nothing stored | `identityVerification.test.ts` "... E7003, nothing stored" |
| Malformed statement: each key missing, extra keys (`ci`, `__proto__`, `constructor`, `toString`), `v` 2 / "1", material of 63 / 65 / non-hex characters, empty / whitespace / U+3000 / newline / tab / C1 / 65-byte name, impossible birth date, times that are not ISO UTC or whole seconds, milliseconds sent as seconds, mixed time shapes, `expiresAt` not after `issuedAt` | refused (E7003 on arrival, E4003 when found stored); no field value in the message | `identityStatement.test.ts` "refused: ...", "no refusal message carries a field value", `vault.test.ts` "a stored verification that is ..." |
| Statement as an object or as its canonical text; text in another key order or with spaces | both verify; refused | `identityStatement.test.ts` "statement as canonical text ...", `identityVerification.test.ts` "a statement sent as its canonical text ..." |
| Expired by 1 s, `expiresAt` exactly now, 1 ms and 1 s left | expired, expired, valid, valid (on arrival E7003; at proof time E7006) | `identityStatement.test.ts` "none / valid / expired ...", `identityVerification.test.ts` "already expired by 1 s", "expiresAt exactly now", `answerFlow.test.ts` "phone identity verification before any proof" |
| Statement 403 (wrong app token), 404, 409, 500, network down | E7002, nothing stored | `identityVerification.test.ts` "statement ...: E7002" |
| Keys 500 or network down | E7002; the one-time statement is not read | `identityVerification.test.ts` "keys ...: E7002 and the one-time statement is not read" |
| Session 400, 429, 500, 200, network down, not JSON; a session id that is not a v4 UUID or is `__proto__`; an app token of 31 bytes or none; a page on another origin, a look-alike origin, http, another session, a longer path, a fragment | E7001 | `identityVerification.test.ts` "opening a session" |
| Response bodies over 16,384 characters, or declaring more | refused unread (E7001 / E7002) | `identityVerification.test.ts` "body too large", "declared too large" |
| Prefill: no card, one card, cards naming the same person in NFD and NFC, cards that disagree on name, birth date or a space | none; that person; that person (NFC); none | `identityStatement.test.ts` "prefill" |
| Statement for another person than the prefill | E7005, nothing stored | `identityVerification.test.ts` "a statement for another person than the prefill ..." |
| Gate: none; expired; another name, another birth date, an added space, a trailing space, an added emoji; NFD card vs NFC statement; Korean, Latin with spaces, emoji names | E7006; E7006; E7005 with no field value in the detail; proves; proves | `answerFlow.test.ts` "phone identity verification before any proof" |
| A valid verification and a card whose own material is missing, unknown (`__proto__`), stale, CI, or name + birth (in a row that does not accept it) | proves with the verification's value in the ci input, byte for byte | `answerFlow.test.ts` "with a valid verification, a card whose own ci-slot material ...", `ciSlot.test.ts` "the phone identity verification material comes first" |
| The ci input from the verification's value: two golden vectors computed with foundry `cast keccak`, either hex case; 63 / 65 characters, non-hex, `0x`, a number, `__proto__` | identical bytes; refused, never a step down to the card | `ciSlot.test.ts` "golden vector for material ...", "a malformed material ..." |
| `done` posted twice | one statement read, one write | `identityVerification.test.ts` "a second done message ..." |
| Storing fails | E5001 | `identityVerification.test.ts` "storing fails ..." |
| Page messages: done / closed / error with a code, `identity_mismatch`; no code, `<b>`, 65 characters, prototype names; not JSON, arrays, other types, `__proto__`, inherited `type`, 4 KiB and more, non-strings | as listed; E7004 with `unknown`; ignored | `identityPage.test.ts` "messages from the page" |
| Navigations: http(s) and about load; `javascript:`, `data:`, `blob:`, `file:`, `content:`, this app's own links and non-URLs are not followed; other schemes open outside unchanged; Android intent links become their app link with the store as fallback; malformed intent links are not opened | as listed | `identityPage.test.ts` "navigations inside the verification page" |
| `kproof://identity` (with a query, trailing slash, upper case) | brings the app forward: no error, no proof request; `kproof://identityx` is a proof request | `identityPage.test.ts` "the return link", `openedUrl.test.ts` "the phone identity verification return link ..." |
| Environment row without `identity`, with an http origin, a trailing slash, a bare host, empty, `__proto__`; an inherited `identity` | throws naming it | `identityVerification.test.ts` "the environment row", `config.test.ts` "every row has a phone identity verification origin" |
| The verification kept with the IDs: same item, same protection, one prompt; kept when a card is added or removed; replaced by a newer one; dropped when all IDs are removed | as listed | `vault.test.ts` "the phone identity verification in the vault item" |
| No personal value in a log line or error detail (names, birth date, the one-per-person value, the app token) | asserted | `identityVerification.test.ts` "no log line and no error detail ..." |
| The page itself, the WebView, a bank app round trip and the return link on a device | checked on a device only | — |

### End-to-end (needs a person and a physical phone)

The government mobile ID app only runs on a real device, so the full path is a
manual E2E run on a phone with the mobile ID installed:

1. Import each card type (주민등록증, 운전면허증, 국가보훈등록증, 외국인등록증) and
   confirm the stored fields on the Home screen.
2. On https://stg-demo.koreanproof.com create one request per circuit, open the
   deep link on the phone, approve, and confirm the demo receives `completed`
   and the SDK verifies the proof against the pinned GIWA Sepolia verifier.
3. In the app's 증명 tab, tap "앱에서 증명해 보기" for each fact; approve, and
   confirm the done screen shows every SDK check passing, 온체인 검증 included.
4. Decline one request (demo shows `cancelled`), let one expire (demo shows
   `expired`, the app shows E1003 on a late answer), and re-open an answered
   link (app shows E1007, sends nothing).

## Phone identity verification

Before any proof the app needs a valid phone identity verification of the ID
holder. In Settings, "휴대폰 본인확인" shows none / valid until a date and time /
expired and opens the verification; approving a request without a valid one
opens it first and proves afterwards.

1. `POST /identity/v1/sessions` on the environment row's `identity.serverOrigin`
   (`src/config/env.ts`; a row without one throws), with the stored IDs' name
   and birth date when they all name the same person, else an empty body.
2. The returned page, which must be this session's page on that origin, runs in
   a WebView (`src/screens/IdentityVerificationScreen.tsx`). Links to other apps
   (bank and certificate apps; Android `intent://`) open outside and the page
   stays; `kproof://identity`, the way back from those apps, only brings
   KProof forward. The page reports `identity:done`, `identity:closed` or
   `identity:error`.
3. On done: `GET /identity/v1/keys`, then the statement once
   (`GET /identity/v1/sessions/:id/statement`, `X-Identity-App-Token`). The
   ES256 signature over the statement's canonical JSON (sorted keys, compact)
   must verify with the key it names, the statement must be unexpired on this
   phone's clock and, when prefilled, name the same person. Then it is stored
   in the vault item (`src/services/identityVerification.ts`,
   `src/domain/identityStatement.ts`).
4. Proving (`src/services/answerFlow.ts`) re-reads the vault through the
   prompt and refuses without a valid verification (E7006) or with another
   person's (E7005, name compared after Unicode NFC, spaces kept; birth date
   equal). Valid means now < `expiresAt`.

## Importing a mobile ID

The person picks a card type and the mobile ID app opens (Android: an activity
result; iOS: a URL scheme round trip back to `kproof://verify`). The phone
makes an RSA-2048 key pair for the import in native code
(`native/kproof-native`); the KProof server signs a request carrying its public
half; the mobile ID app encrypts its answer to that key; the phone opens it,
checks it answers this request, and builds the card from the credential inside.
The credential type decides the card (`CREDENTIAL_TYPES` in
`src/services/submission.ts`); a card of another type than the one chosen is
not stored, and the person is told to make the chosen card their
representative card (E6007). The server then checks each credential's status
by its id. The key pair is discarded whatever the outcome.

### The circuits' `ci` input

Every circuit derives its one-per-person value from a private 88-byte input
named `ci`: `nullifier = keccak(keccak(ci) ‖ keccak(scope))`. When the person
holds a valid phone identity verification of the card's holder, its
one-per-person value fills it (`identity` below) and the card's own material is
not read (`ciSlotForProof` in `src/domain/ciSlot.ts`). Otherwise the import
decides what fills it, with one rule in every environment:

1. The card carries a resident registration number: a hash of name, birth date
   and the number (`name_birth_rrn`).
2. Otherwise the card carries CI: the CI itself (`ci`).
3. Neither: the card is not stored (E6006).

The material is recorded on the card (`ciSource`); CI is stored only when it is
the material. A card whose fields later select another material must be
imported again before it proves (E2005). Layout:

| Material | 88 bytes |
|---|---|
| `identity` | `0x03` ‖ keccak256(`kproof:ci-slot:identity:v1` ‖ `0x00` ‖ the verification's 32-byte value) ‖ 55 zero bytes |
| `ci` | the CI as 88 ASCII bytes (86 base64 characters, then `==`) |
| `name_birth_rrn` | `0x01` ‖ keccak256(preimage) ‖ 55 zero bytes; preimage = `kproof:ci-slot:name-birth-rrn:v1` ‖ `0x00` ‖ name length (1 byte) ‖ name (Unicode NFC, UTF-8, at most 64 bytes) ‖ birth date (`YYYYMMDD`, 8 ASCII digits) ‖ registration number (13 ASCII digits whose first six are the birth date's `YYMMDD`) |

The first byte separates the materials: every CI byte is in `0x2B`-`0x7A`. CI
arrives after the request's nonce in the holder's signed nonce, as hex of
UTF-8 `<ci>[&<phone>]`; the phone number is dropped.

The age proof compares birth year with the current year (연 나이); the UI says
"N세 이상 (출생 연도 기준)".

## License

Code: MIT ([../LICENSE](../LICENSE)). Pretendard (`assets/fonts`, unmodified
static OTFs from the v1.3.9 release) is under the SIL Open Font License
(`assets/fonts/OFL.txt`). The KProof marks in `assets/brand` come from the
brand kit and are not covered by the MIT license.
