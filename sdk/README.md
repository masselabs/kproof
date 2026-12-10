# @kproof/sdk

**English** | [한국어](README.ko.md)

Ask a KProof user for a Korea Mobile ID proof, wait for the answer, and verify
it. Used by the demo and the app in this repository.

```ts
import { RelayClient, NETWORKS, buildInputs, ageAtLeast, verifyAnswer } from '@kproof/sdk';

const relay = new RelayClient({ apiUrl: NETWORKS.staging.relayUrl });
const inputs = buildInputs('mdl_kr_age', { scope: 'my-service:signup', label: 'Age 19 or older', conditions: ageAtLeast(19, new Date()) });
const { requestId, deepLink } = await relay.createRequest('mdl_kr_age', inputs, 'My service');
// Show deepLink as a QR code or a link that opens the KProof app.
relay.watch(requestId, async (status) => {
  if (status.status !== 'completed') return;
  const outcome = await verifyAnswer({ circuitId: 'mdl_kr_age', inputs }, status, { environment: 'staging' });
  // outcome.valid, outcome.checks (every check, passed or not), outcome.nullifier, outcome.nullifierHolder
}, console.error);
```

## What can be asked

| Circuit id | The person proves | `buildInputs` takes |
|---|---|---|
| `mdl_kr_ownership` | they hold a valid Korea Mobile ID | `scope` |
| `mdl_kr_age` | their birth date meets your conditions (age, age band, birth year, month, birthday, ...) | `scope`, `label`, `conditions` |
| `mdl_kr_region` | their address is in one of your areas (si/do down to an apartment building) | `scope`, `regions` |

Every answer carries two **nullifiers**, so a service can tell a repeat
without learning who it is. Both are bound to the `scope`: a different scope
gives unrelated values.

- `nullifier` comes from the name and birth date the ID issuer signed. The
  same person gives the same value under the same scope, also after their card
  is re-issued. Two people with the same name and birth date share it.
- `nullifierHolder` comes from the card holder's identifier. It tells two
  people with the same name and birth date apart; it changes when a card is
  issued to a new holder identifier.

### Ownership requests

```ts
const inputs = buildInputs('mdl_kr_ownership', { scope: 'my-service:signup' });
const { requestId, deepLink } = await relay.createRequest('mdl_kr_ownership', inputs, 'My service');
```

Nothing from the ID is sent; the proof says only that the person holds a
valid Korea Mobile ID, plus the two nullifiers for your scope.

### Age requests

An age request is a `label` (the request in your own words, 1-80 characters,
shown to the person) and up to 16 `conditions` on the 8-digit birth date
`YYYYMMDD`. A condition compares chosen digits, as a range (wrapping when
`from` is after `to`) or, for one digit, as a set of allowed digits.
Conditions with the same `group` must all hold; the request holds when any
group does.

```ts
type BirthCondition =
  | { kind: 'range'; digits: string; from: string; to: string; group: number }
  | { kind: 'set'; digits: string; allowed: number[]; group: number };
```

- `digits` names the digits compared: `YYYYMMDD`, `YYYY`, `YYY_` (decade),
  `___Y` (last digit of the year), `MMDD`, `MM`, `DD`, or an 8-letter template
  over `YYYYMMDD` with `_` for digits not compared (`____MM__`).
- `range`: `from` and `to` are strings of exactly as many digits as `digits`
  selects (`'0130'` for `MMDD`). `from` after `to` wraps (`'1225'` to `'0105'`
  is 25 December to 5 January).
- `set`: `digits` selects exactly one digit; `allowed` lists digits 0-9, each
  once, at least one.
- `group` is 0 to 15. At most 16 conditions in one request.

Helpers build the common ones:

```ts
ageAtLeast(19, new Date());                  // 19 or older (international age, Korean date)
ageAtMost(18, new Date());                   // 18 or younger
ageBetween(40, 49, new Date());              // 40 to 49
bornInYear(1985);                            // born in 1985
bornInMonth(1);                              // born in January
birthdayOn('0130');                          // birthday on 30 January
monthDayBetween('1225', '0105');             // born 25 December to 5 January (wraps)
yearLastDigitIn([0, 2, 4, 6, 8]);            // born in an even year
allOf(ageBetween(20, 29, new Date()), bornInMonth(1));   // in their 20s AND born in January
anyOf(bornInMonth(1), bornInMonth(12));                  // born in January OR December
// or by hand:
[{ kind: 'range', digits: 'MM', from: '01', to: '03', group: 0 }];          // born January to March
[{ kind: 'set', digits: '___Y', allowed: [0, 2, 4, 6, 8], group: 0 }];      // even year
```

International age counts whole years since birth; someone born on 29
February turns a year older on 1 March in a common year. The dates go into
the request, so a proof made today answers for today's dates.

**What the person sees.** The KProof app shows your `label` as the headline of
the request and, under it, every condition in plain words, so the label cannot
say less than you ask. `describeConditions(conditions, lang)` gives the same
lines (`lang` is `'ko'` or `'en'`): one array per group, one line per
condition; `describeConditionsText` joins them with 그리고/and and 또는/or.

```ts
describeConditions(anyOf(allOf(ageBetween(30, 39, new Date()), bornInMonth(1)), ageBetween(40, 49, new Date())), 'ko');
// asked on 2026-12-09:
// [['생년월일 1986.12.10–1996.12.09', '월 01'], ['생년월일 1976.12.10–1986.12.09']]
```

A malformed condition, more than 16, or a missing label is an `InputError`
(field `conditions` or `label`).

### Region requests

`buildInputs('mdl_kr_region', { scope, regions })` takes 1 to 16 areas; the
proof shows the holder's address is in one of them, not which.

```ts
interface RegionArea {
  area: string;        // 1 to 4 leading address words: "경기도", "경기도 성남시 분당구"
  dong?: string;       // a legal dong (법정동)
  complex?: string;    // an apartment complex
  building?: string;   // a building of that complex ("101동")
}
```

```ts
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도' }] });                       // a si/do
buildInputs('mdl_kr_region', { scope, regions: [{ area: '서울특별시 강남구' }, { area: '경기도 성남시' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동', complex: '정자마을 아파트', building: '101동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 양평군 양평읍', complex: '양평마을아파트' }] }); // eup/myeon: no dong
```

An area is the address's leading words in road-name address order (si/do,
si/gun/gu, administrative gu, eup/myeon): 1 to 4 words, the first a current
si/do name (`SI_DO`). `dong` is a legal dong (법정동), read from the address's
trailing `(dong, complex)` reference, and needs the si/gun/gu in `area`.
`complex` is that reference's last item, compared with spaces removed; it
needs the dong, unless the area ends with an eup or myeon (there the reference
holds the complex alone). `building` is the first word of the address's detail
("101동", at most 32 bytes) and needs the complex. The unit number is never
compared. Every area in a list has the same number of words and names the same
parts. Names are compared byte for byte after NFC normalisation; anything else
is an `InputError` with field `regions`. `regionLabel(area)` gives an area as a
person reads it.

`complexFromAddress(found)` turns one address search result (si/do,
si/gun/gu, eup/myeon/dong, the reference in parentheses, the building list)
into the area for that complex and the buildings a service may narrow to, so
names come from the address register rather than from typing. The address
search helpers below build on it.

## API

### Requests

```ts
buildInputs(circuitId: CircuitId, values: RequestValues): Record<string, unknown>
// RequestValues: { scope: unknown; label?: unknown; conditions?: unknown; regions?: unknown }
```

Returns exactly the circuit's fields, checked: `{ scope }`,
`{ scope, label, conditions }` or `{ scope, regions }`. `scope` is trimmed
text, 1-256 characters, no control characters. An unknown circuit id throws by
name.

```ts
class InputError extends Error {
  field: 'scope' | 'label' | 'conditions' | 'regions';
  problem: 'empty' | 'too_long' | 'control_characters' | 'not_an_integer' | 'out_of_range'
         | 'unknown_region' | 'malformed' | 'duplicate' | 'mixed';
}
```

### Relay

```ts
new RelayClient({ apiUrl: string; fetchImpl?: typeof fetch; pollIntervalMs?: number })

relay.createRequest(circuitId: string, inputs: Record<string, unknown>, dappName: string,
                    options?: { returnScheme?: string }): Promise<{ requestId: string; deepLink: string }>
relay.getStatus(requestId: string): Promise<RequestStatus>
relay.watch(requestId: string, onUpdate: (s: RequestStatus) => void, onError: (e: Error) => void): () => void
```

- `apiUrl` is the environment's relay, `NETWORKS[environment].relayUrl`.
- `dappName` is the service name the app shows on the request.
- `watch` calls `onUpdate` with every status until a final one, then stops;
  it listens on a socket and polls alongside it (every 3 s by default), so a
  blocked socket never leaves the page waiting. The returned function stops
  waiting early. A request the relay no longer holds ends as `expired`.

```ts
interface RequestStatus {
  requestId: string;
  status: 'pending' | 'generating' | 'completed' | 'error' | 'cancelled' | 'expired';
  proof?: string;            // when completed
  publicInputs?: string[];   // when completed
  error?: string;            // when error
  errorCode?: string;        // when error, e.g. 'E2002': the ID does not meet the request's conditions
  circuit?: string;
}
```

`completed`, `error`, `cancelled` (the person declined) and `expired` are
final (`TERMINAL`, `isTerminal`). A failed call is a `RelayError` with `status`
(HTTP status, 0 when none) and `kind`: `network`, `rate_limited`, `refused`,
`bad_response` or `bad_request`.

**Returning to your app.** `returnScheme` is the app the KProof app opens once
it has answered: a bare custom scheme such as `'mydapp://'` (no host, path or
query; `http`, `https` and other system schemes are refused, as
`checkReturnScheme` says). Left out, a page running in Chrome or Firefox on
iPhone or iPad sends that browser's own scheme (`googlechrome://`,
`firefox://`), so the person lands back on your tab; everything else sends
nothing (`detectReturnScheme`). On Android the KProof app steps back to what
was in front before; on iPhone in Safari it tells the person to use the back
link at the top left.

### Verification

```ts
verifyAnswer(request: { circuitId: CircuitId; inputs: Record<string, unknown> },
             answer: RequestStatus, options: { environment: 'staging' | 'production'; fetchImpl?: typeof fetch }): Promise<VerifyOutcome>
checkAnswer(request, answer, options: { environment }): VerifyOutcome   // every check except on_chain, no network
verifyOnChain(rpcUrl: string, verifier: string, proofHex: string, publicInputs: readonly string[],
              fetchImpl?: typeof fetch): Promise<{ ok: boolean; detail: string }>

interface VerifyOutcome {
  valid: boolean;                 // true only when every check passes
  checks: { name: string; ok: boolean; detail: string }[];
  nullifier?: string;             // name and birth date: 0x-prefixed 32 bytes, when the public inputs could be read
  nullifierHolder?: string;       // card holder: 0x-prefixed 32 bytes, when the public inputs could be read
  issuerVerified: boolean;        // the proof verified and names an issuer root the environment accepts (always false from checkAnswer)
  network: { chainId: number; verifier: string };
}
```

Pass `request` as you built it: `verifyAnswer` recomputes what the proof must
carry from your inputs, never from the answer.

| Check | Refuses |
|---|---|
| status | an answer that is not `completed` (nothing else is checked) |
| circuit | an answer for another circuit than the request's |
| public_input_count | the wrong number of public inputs for the circuit (ownership 132, age 131, region 131) |
| public_input_format | a word that is not 32-byte hex, a proof that is not hex |
| scope | a proof made for another scope (keccak256 of the UTF-8 scope) |
| anonymous | an ownership proof that compares attributes of the holder (`discloseFlags` not 0, or a non-zero `ownerCommit`): ownership requests ask for none |
| birth_conditions | a proof for other birth-date conditions than requested (`conditionSetHash`: the 16 condition slots, keccak256), or a request without a label |
| region | a proof for another list of areas (`regionSetHash`: the areas' entries sorted, padded to 16, keccak256) |
| issuer_root | a proof whose ID entries were checked against an issuer-key tree the environment does not accept (`NETWORKS[env].issuerRoots`) |
| status_key | a proof whose credential status statement was signed by another key than the one the environment publishes (`NETWORKS[env].statusKey.hash`) |
| valid_on | a proof for a day other than today in Korea, one day either side (`VALID_ON_SLACK_DAYS`): a proof made just before midnight and checked just after, or on a phone whose clock is a little ahead, still passes |
| on_chain | anything but an explicit `true` from the circuit's verifier |

`checkAnswer` is for refusing an answer for another request before checking
its proof another way, for example off-chain.

### Networks and circuits

`NETWORKS.staging` and `NETWORKS.production` each hold `chainId`, `name`,
`rpcUrl`, `relayUrl`, `verifiers` (one address per circuit), `statusKey` (the
status public key the environment publishes at `/sp/v1/status-key`, and its
hash as the circuits commit to it) and `issuerRoots` (the issuer-key tree
roots it accepts); `lookupNetwork(environment)` throws on any other name,
`lookupIssuerRoot(environment, network, root)` on a root the environment does
not accept, and `checkStatusKey(environment, network, hash)` on a status key
other than the published one. `CIRCUITS[circuitId]`
holds each circuit's public-input layout and the SHA-256 of its verification
key; `lookupCircuit(id)` throws on an unknown id.

## Building a request editor

The demo and the app build age requests with one form model, exported here, so
a service can offer the same editor. It is plain data with pure functions; any
UI renders it.

- **Shape.** `ConditionForm` is `blocks` of `rows` (rows in a block: AND;
  blocks: OR), the `active` row, and `typedLabel`. A row compares one of
  `WHATS` (`date`, `year`, `month`, `day`, `monthDay`, `yearLast`) as a range
  or, for `yearLast`, a digit set.
- **Presets.** `PRESETS` lists the buttons (`adult`, `minor`, `twenties`,
  `thirties`, `forties`, `upTo20s`, `upTo30s`, `senior`, `born1985`,
  `january`, `birthday0130`, `yearEnd`, `evenYear`, `twentiesJanuary`), named
  in `FORM_TEXT.ko` / `FORM_TEXT.en`. `applyPreset(form, key, today)` fills
  only the active row; other rows and blocks stay.
- **Editing.** `startForm(key, today)` / `emptyForm()`, `activate(form,
  block, row)`, `addRow(form, block)` (adds a row and makes it active),
  `addBlock(form)` (a new block with one active row), `setRow`, `removeRow`,
  `removeBlock`, `clearAll`. Each returns a new form.
- **The title.** The label is always the service's own text: `typeLabel(form,
  text)`. It is prefilled with the preset's name only while the whole request
  is one preset (`prefilledLabel`); a typed label is never overwritten by
  changing conditions.
- **Checking.** `rowProblem(row)` / `badRows(form)` name what is wrong with a
  row (whole dates start at `FIRST_BIRTH_DAY`, 1900-01-01).
  `formPreview(form, lang)` gives the conditions as soon as every row is
  complete, the label, and every remaining problem; `formRequest(form, lang)`
  gives `{ ok: true, conditions, label }` ready for `buildInputs`, or the
  problems.

## Address search helpers

To pick areas from the address register instead of typing them, these helpers
call the KProof server's address search, `GET <relayUrl>/api/address/search?q=<word>&page=<n>`,
which answers `{ total, items }` with up to `PER_PAGE` (100) addresses a page.
Each item holds `roadAddress`, `sido`, `sigungu`, `eupmyeondong`, `reference`
(the trailing parenthesis), `buildingList` (comma-separated building names) and
`isApartment`. The server allows 30 searches a minute per caller; a refusal is
a `SearchError` whose `refusal` is `too_broad`, `too_many`, `keyword`,
`rate_limited` or `failed` (wording in `SEARCH_REFUSAL_TEXT`).

```ts
const fetchJson = (url: string) => fetch(url);
const first = await searchAtDepth(NETWORKS.staging.relayUrl, '정자동 아파트', 'complex', fetchJson);
let read = { items: first.items, total: first.total, loaded: 1 };
read = await readPlacesUntil(read, 'complex', PLACES_PER_VIEW, (page) =>
  searchAddresses(NETWORKS.staging.relayUrl, first.word, fetchJson, page));
const places = placeOptions(read.items, 'complex');   // [{ label, item, region, buildings }]
const regions = places.slice(0, 2).map((p) => p.region);
```

- `searchAddresses(apiUrl, q, fetch, page?)` is one page. `searchAtDepth(apiUrl,
  q, depth, fetch, page?)` also retries a bare si/gun/gu name as its office
  ("성남시" as "성남시청"), and returns the `word` it used.
- `DEPTHS` are `sido`, `sigungu`, `eupmyeondong`, `complex`, `building`.
  `placeOptions(items, depth)` folds addresses into the distinct places they
  name at that depth; at `building` each option lists the complex's buildings
  (`regionAtDepth(item, 'building', '101동')` makes that area).
- `readPlacesUntil(read, depth, want, fetchPage)` reads further pages until
  more than `want` places are found, the addresses run out, or
  `PAGES_PER_TURN` (5) pages were read; show `PLACES_PER_VIEW` (10) places a
  page.
- `complexesWithoutBuildings(items)` names complexes with no building list
  (pick them at the `complex` depth); `roadSearches(items)` gives each
  complex's road as a search word, for a complex whose buildings are filed
  under two spellings.
- `PLACE_TEXT.ko` / `PLACE_TEXT.en` hold the picker's wording.

## Off-chain verification

```ts
import { verifyOffChain } from '@kproof/sdk/offchain';

const { valid, ms } = await verifyOffChain('mdl_kr_age', status.proof, status.publicInputs);
```

Checks the proof against the circuit's verification key where the caller runs,
with no chain involved and no download: the circuits' verification keys ship
in this package, and each is refused unless its SHA-256 matches the one pinned
in `CIRCUITS`. The verifier (about 3 MB) loads on the first call only,
so importing the package index never pulls it in. It rejects, naming the
reason, when the check cannot run: an unknown circuit, a proof or public inputs
of the wrong shape, a key that does not match its pinned digest.

## Tests

```bash
npm test            # unit (mocked RPC), every check passing and failing; off-chain on the real fixtures
npm run test:e2e    # real proofs (fixtures/) against the deployed verifiers
```

`fixtures/mdl_*` are real proofs of this repository's circuits (`circuits/`),
written by `circuits/scripts/write-sdk-fixtures.sh`; they verify on chain
(`circuits/scripts/verify-onchain.sh`).
