# @kproof/sdk

**English** | [한국어](README.ko.md)

Ask a KProof user for a Korea Mobile ID proof, wait for the answer, and verify
it. Used by the demo and the app in this repository.

```ts
import { RelayClient, NETWORKS, buildInputs, verifyAnswer } from '@kproof/sdk';

const relay = new RelayClient({ apiUrl: NETWORKS.staging.relayUrl });
const inputs = buildInputs('mdl_kr_age', { scope: 'my-service:signup', ageThreshold: 19 });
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
| public_input_count | the wrong number of public inputs for the circuit (97 / 66 / 96) |
| public_input_format | a word that is not 32-byte hex, a proof that is not hex |
| scope | a proof made for another scope (keccak256 of the UTF-8 scope) |
| age_threshold | a proof for another age than requested |
| current_year | a year other than this Korean year (last year only within a day of New Year) |
| region | a proof for another list of areas (`regionSetHash`: the areas' entries sorted, padded to 16, keccak256) |

### Region requests

`buildInputs('mdl_kr_region', { scope, regions })` takes 1 to 16 areas; the
proof shows the holder's address is in one of them, not which.

```ts
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도' }] });                       // a si/do
buildInputs('mdl_kr_region', { scope, regions: [{ area: '서울특별시 강남구' }, { area: '경기도 성남시' }] });
buildInputs('mdl_kr_region', { scope, regions: [{ area: '경기도 성남시 분당구', dong: '정자동' }] });
```

An area is the address's leading words in road-name address order (si/do,
si/gun/gu, administrative gu, eup/myeon): 1 to 4 words, the first a current
si/do name. `dong` is a legal dong (법정동), read from the address's trailing
`(dong, complex)` reference, and needs the si/gun/gu in `area`. Every area in a
list has the same number of words, and all name a dong or none. Names are
compared byte for byte after NFC normalisation; anything else is an
`InputError` with field `regions`.
| on_chain | anything but an explicit `true` from the circuit's verifier on GIWA Sepolia |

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
