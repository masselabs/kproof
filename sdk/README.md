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
  // outcome.valid, outcome.checks (every check, passed or not), outcome.nullifier
}, console.error);
```

## What `verifyAnswer` checks

Every check is returned, passed or not; `valid` is true only when all pass.

| Check | Refuses |
|---|---|
| status | an answer that is not `completed` (nothing else is checked) |
| circuit | an answer for another circuit than the request's |
| public_input_count | the wrong number of public inputs for the circuit (97 / 96 / 96) |
| public_input_format | a word that is not 32-byte hex, a proof that is not hex |
| scope | a proof made for another scope (keccak256 of the UTF-8 scope) |
| birth_conditions | a proof for other birth-date conditions than requested (`conditionSetHash`: the 16 condition slots, keccak256), or a request without a label |
| region | a proof for another list of areas (`regionSetHash`: the areas' entries sorted, padded to 16, keccak256) |
| on_chain | anything but an explicit `true` from the circuit's verifier on GIWA Sepolia |

### Age requests

An age request is a `label` (the request in your own words, 1-80 characters,
shown to the person) and up to 16 `conditions` on the 8-digit birth date
`YYYYMMDD`. A condition compares chosen digits, as a range (wrapping when
`from` is after `to`) or, for one digit, as a set of allowed digits.
Conditions with the same `group` must all hold; the request holds when any
group does. The app shows your label and, under it, every condition in plain
words (`describeConditions`), so the label cannot say less than you ask.

```ts
ageAtLeast(19, new Date());                  // 19 or older (international age, Korean date)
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

`digits` is `YYYYMMDD`, `YYYY`, `YYY_` (decade), `___Y` (last digit of the
year), `MMDD`, `MM`, `DD`, or an 8-letter template over `YYYYMMDD` with `_`
for digits not compared (`____MM__`); `from` and `to` have exactly as many
digits. International age counts whole years since birth; someone born on 29
February turns a year older on 1 March in a common year. The dates go into
the request, so a proof made today answers for today's dates. A malformed
condition, more than 16, or a missing label is an `InputError` (field
`conditions` or `label`).

### Region requests

`buildInputs('mdl_kr_region', { scope, regions })` takes 1 to 16 areas; the
proof shows the holder's address is in one of them, not which.

```ts
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도' }] });                       // a si/do
buildInputs('mdl_kr_region', { scope, regions: [{ area: '서울특별시 강남구' }, { area: '경기도 성남시' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동', complex: '정자마을 아파트', building: '101동' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 양평군 양평읍', complex: '양평마을아파트' }] }); // eup/myeon: no dong
```

An area is the address's leading words in road-name address order (si/do,
si/gun/gu, administrative gu, eup/myeon): 1 to 4 words, the first a current
si/do name. `dong` is a legal dong (법정동), read from the address's trailing
`(dong, complex)` reference, and needs the si/gun/gu in `area`. `complex` is
that reference's last item, compared with spaces removed; it needs the dong,
unless the area ends with an eup or myeon (there the reference holds the
complex alone). `building` is the first word of the address's detail
("101동") and needs the complex. The unit number is never compared. Every area
in a list has the same number of words and names the same parts. Names are
compared byte for byte after NFC normalisation; anything else is an
`InputError` with field `regions`.

`complexFromAddress(found)` turns one road-name address search result
(si/do, si/gun/gu, eup/myeon/dong, the reference in parentheses, the building
list) into the area for that complex and the buildings a service may narrow
to, so names come from the address register rather than from typing.

Unknown circuit ids and environments throw by name.

`checkAnswer(request, answer, { environment })` makes every check above except
`on_chain`, synchronously and with no network call: whether the answer is for
this request at all. Use it to refuse an answer for another request before
checking its proof another way, for example off-chain.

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

`fixtures/mdl_*` are the proofs zkproofport/circuits builds for each circuit;
they verify on chain (`circuits/scripts/verify-onchain.sh`, 2026-10-27).
