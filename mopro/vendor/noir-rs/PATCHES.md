# Changes against upstream noir-rs v1.0.0-beta.19

Upstream commit and dates are in `MANIFEST`. Every file that differs from that
commit is listed here with the reason. Every upstream function keeps its name
and signature; items are added (`get_srs_size`, `MIN_ZK_SRS_SIZE`,
`set_crs_dir`, `crs_dir`, `srs_points_available`, `CRS_G1_FILE`). One
behaviour every caller must know: `srs_init` (and so `setup_srs*`) needs a
reference-string directory from `set_crs_dir` first.

## Version moves

**`noir/Cargo.toml`**
- `acvm`, `acvm_blackbox_solver`, `bn254_blackbox_solver`, `nargo`:
  `rev = "v1.0.0-beta.19"` -> `tag = "v1.0.0"`.
- `barretenberg-rs`: `=4.2.0-aztecnr-rc.2` -> `=6.0.0`.
- Removed the `keccak = "=0.2.0-rc.0"` pin. It worked around a semver break in
  a release candidate that beta.19's dependency tree pulled in; Noir v1.0.0
  depends on the stable `keccak 0.2.2`, which the pin would have conflicted
  with.
- Package version `1.0.0-beta.19` -> `1.0.0` (names the Noir it builds against).

No Rust source needed changing for the move: every API noir-rs calls
(`Program::{de,}serialize_program`, `execute_program`,
`DefaultForeignCallBuilder`, `WitnessStack::serialize`, barretenberg-rs's
`circuit_prove` / `circuit_compute_vk` / `circuit_verify` / `circuit_stats` /
`srs_init_srs`, the `ProofSystemSettings` fields, the `slow_low_memory` and
`storage_budget` globals in `libbb-external.a`) has the same shape in both
versions. Noir v1.0.0 adds a third serialization format (`MsgpackTagged`,
byte 4); the default is still `MsgpackCompact` (byte 3), which barretenberg
6.0.0 reads.

**`Cargo.lock`** regenerated for the new set.

## Behaviour changes

**`noir/src/backends/barretenberg/api.rs` -- `srs_init` uses barretenberg's
file-backed loader; `set_crs_dir`, `crs_dir`, `srs_points_available`,
`CRS_G1_FILE` added.** barretenberg 6.0.0's `init_bn254_mem_crs_factory` (what
barretenberg-rs's only reference-string command, `SrsInitSrs`, calls) returns
early once a factory exists (`srs/global_crs.cpp`; 4.2.0 replaced it), so with
it the first reference string a process loaded was the only one it ever proved
with, and a larger circuit after a smaller one failed. `init_bn254_file_crs_factory`
installs a `NativeBn254CrsFactory(dir, allow_download = false)` instead, whose
`get_crs(degree)` re-reads `<dir>/bn254_g1.dat` whenever `degree` is larger
than what it last read (`srs/factories/native_crs_factory.hpp`). barretenberg-rs
does not expose that function, so `cpp/bb_file_crs.cpp` (added) calls it.

`srs_init(g1, num_points, g2)` keeps its signature and now:
1. checks `g1` is `num_points` x 64 bytes, starts with the canonical first two
   points (generator, tau*G; `srs/factories/bn254_crs_data.hpp`) and `g2` is
   the canonical point -- the checks `SrsInitSrs` made and the file loader
   does not;
2. needs a directory (`set_crs_dir`; an error naming it otherwise);
3. writes `g1` to `<dir>/bn254_g1.dat` (beside it, then renamed) only when that
   file holds fewer points, or is missing or not canonical -- the file only
   grows, and a longer prefix of the reference string serves any smaller
   circuit;
4. installs the file-backed factory over `<dir>` (first call) and makes it hold
   at least `num_points` points, so the read happens here and an error names
   this step.

The directory is fixed once the factory is installed (barretenberg keeps the
path it was created with); `set_crs_dir` refuses another one after that.
Points barretenberg has read stay in memory for the process. Never call
barretenberg-rs's `srs_init_srs` in a process that uses this: whichever factory
is installed first stays. The previous version of this patch (refuse a larger
string with an error naming both sizes) is gone; there is no unreachable
remainder of it.

File format (barretenberg v6.0.0, `srs/factories/get_bn254_crs.cpp`
`get_bn254_g1_data` / `read_uncompressed_g1_points`): `<dir>/bn254_g1.dat` is
G1 points only, 64 bytes each (`from_buffer<g1::affine_element>`: x then y,
32-byte big-endian), point 0 first, no header; the loader reads just
`num_points * 64` bytes from the start. A `bn254_g1_compressed.dat` (32-byte
points) is the fallback it decompresses into the former. G2 is never read from
the directory: `init_bn254_crs` uses the built-in `get_bn254_g2_crs_element()`
(`native_crs_factory.cpp`). It also creates the directory and a `crs.lock`
file there (`FileLockGuard`). A `.srs` file's G1 part (bincode `Srs.g1_data`)
is byte for byte this format -- `SrsInitSrs` parses it with the same
`from_buffer` -- so it is copied without conversion. With `BB_VERIFY_CRS` set
the loader ignores `bn254_g1.dat` and needs the compressed file; do not set it.

When the file holds fewer points than barretenberg asks for, the error is
barretenberg's "bn254 g1 data not found at <dir> and bb does not
automatically download in this context" (the compressed-file branch), not a
count.

**`noir/cpp/bb_file_crs.cpp`, `noir/build.rs` (added), `noir/Cargo.toml`
(`cc` build-dependency).** `extern "C" noir_rs_bb_bn254_file_crs(dir,
num_points, err, err_len)`: `init_bn254_file_crs_factory(dir)` then
`get_bn254_crs_factory()->get_crs(num_points)`, catching every exception into
`err`. No barretenberg headers ship with the prebuilt, so the two functions and
`CrsFactory<Curve>` are declared exactly as v6.0.0's `srs/global_crs.hpp` and
`srs/factories/crs_factory.hpp` declare them. Because a `std::filesystem::path`
crosses into `libbb-external.a`, the shim is compiled against that library's
C++ library: the system libc++ (`std::__1`) on macOS and iOS (the `cc`
crate's clang++), and on Android Zig's libc++ (also `std::__1`; the NDK's is
`std::__ndk1`) -- `zig c++ -target <triple>` against the NDK's bionic headers,
the same libc description mopro's Zig linker wrapper writes, archived with
`zig ar`. Android needs `zig` on PATH and `ANDROID_NDK_HOME` or `NDK_HOME`
(scripts/mopro_build.sh sets both). Other hosts: clang++ `-stdlib=libc++`
(not built here).

**`noir/src/backends/barretenberg/srs/mod.rs`** -- `G2` is `pub(crate)`, for
the canonical-G2 check above.

**`noir/src/backends/barretenberg/utils.rs` -- `MIN_ZK_SRS_SIZE` and
`get_srs_size` (added).** barretenberg 6.0.0's `UltraProver_::construct_proof`
sizes the commitment key to at least `2 * SUBGROUP_SIZE` = 512 points for the
SmallSubgroupIPA polynomials of a zero-knowledge proof, whatever the circuit's
size. A 19-gate circuit (dyadic size 32) needs 512 points, so sizing by the
dyadic size alone (33 points) fails. `get_srs_size` = max(dyadic size, 512),
0 when the circuit cannot be sized.

**`noir/src/backends/barretenberg/srs/mod.rs` -- `setup_srs_from_bytecode`
sizes with `get_srs_size`, and refuses size 0.** Upstream multiplied the
dyadic size by 8 ("empirically ~8x") while its own `srs_downloader` wrote the
dyadic size + 1, so a published `.srs` panicked on load (`LocalSrs::get`
slices past the end) and, with no file, eight times the needed points were
downloaded -- 2^22 points (~268 MB) for coinbase_attestation -- yet a circuit
below dyadic size 64 still got too few (8 x 32 = 256 < 512). With barretenberg
6.0.0 the prover reads at most the dyadic size (or 512); the tests below hold
that. A size of 0 used to become a 1-point string (`compute_subgroup_size(0)`
is 1); it is now an error. `recursive` keeps its place in the signature and,
as upstream, has no effect.

**`noir/src/bin/srs_downloader.rs` -- writes `get_srs_size` + 1 points**
instead of `get_subgroup_size` + 1, so a file it writes is enough for a
circuit below 512 too, and refuses a circuit it cannot size. Unchanged for any
circuit of dyadic size 512 or more (all of ours).

## Tests

**`noir/src/backends/barretenberg/tests/mod.rs`, `tests/proof_utils.rs`**
- `own_process` (added): barretenberg keeps one factory per process and the
  shared file only grows, so a test that loads a reference string re-runs
  itself alone in a child process (the test binary with `<name> --exact`) with
  its own empty reference-string directory (a `tempfile` directory the parent
  removes), and the parent asserts the child reported exactly one passed test.
  Applied to every upstream test that loads one.
- Added: `the_srs_size_plus_one_point_is_enough_for_{product,keccak}` (proves
  from exactly `get_srs_size` + 1 points), `half_the_srs_size_is_refused_for_
  {product,keccak}` (the size decides, not luck; asserts barretenberg's
  "bn254 g1 data" refusal), `any_order_of_srs_sizes_proves_in_one_process`
  (product 513 points, keccak, product, keccak again, every proof verified;
  the file grows once and never shrinks), `srs_init_refuses_malformed_input`,
  `srs_init_without_a_directory_is_an_error`.

**Test circuits (`circuits/`), so nargo 1.0.0 compiles them**
- `crates/keccak/Nargo.toml`, `crates/keccak-large/Nargo.toml`: keccak256
  `v0.1.0` -> `v0.1.3` (v0.1.0 calls `std::hash::keccak`, which Noir 1.0.0
  removed).
- `crates/recursive/src/main.nr`: dropped `use dep::std;` (the `dep::` path
  form is gone; `std` is in scope by default). No test uses this circuit.

Compile them with `circuits/scripts/generate-bytecode-and-witness.sh <package>`
(package names use `_`: `keccak_large`) and the pinned nargo first on PATH.

## Verified (2026-11-17, Apple M-series Mac, nargo 1.0.0, bb 6.0.0)

`cargo test --release --features barretenberg,srs-downloader -- --test-threads=1`
from this directory: 18 library tests and 10 `srs_downloader` tests pass
(file-backed loader). With `MIN_ZK_SRS_SIZE` set to 256 the product-size test
failed (checked with the earlier in-memory loader, not repeated since). In mopro (`mopro/src/noir.rs`, `srs_order_tests`), the
small-large-small-large test fails at the large step when `srs_init` does not
grow `bn254_g1.dat` ("bn254 g1 data not found") and when it uses the in-memory
loader ("prover trying to get too many points in MemBn254CrsFactory! 513 vs
396654").

`MOPRO_SKIP_SYNC=1 MOPRO_TARGET_DIR=<separate dir> scripts/mopro_build.sh
--with-x86_64-android` builds iOS (device, simulator) and Android (arm64-v8a,
x86_64) with the shim: in both iOS archives `noir_rs_bb_bn254_file_crs` is
defined and barretenberg's `init_bn254_file_crs_factory(std::__1::...path
const&)` / `get_bn254_crs_factory()` resolve inside the same archive; the
Zig-compiled Android objects reference `std::__1` only (no `std::__ndk1`), and
both `.so` files import no `std::__1` symbol (the script's check). Not run on
a phone.
