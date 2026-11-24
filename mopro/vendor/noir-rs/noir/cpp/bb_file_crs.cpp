// barretenberg 6.0.0's file-backed BN254 reference-string loader, which
// barretenberg-rs 6.0.0 does not expose (it offers only the in-memory
// SrsInitSrs command). Vendored addition; see PATCHES.md.
//
// Why the file loader: init_bn254_mem_crs_factory (what SrsInitSrs calls)
// returns early once a factory exists, so the first in-memory reference string
// a process loads is the only one it ever proves with. The factory that
// init_bn254_file_crs_factory installs, NativeBn254CrsFactory, re-reads
// <dir>/bn254_g1.dat whenever a larger degree is asked for than it last read
// (srs/global_crs.cpp, srs/factories/native_crs_factory.hpp at v6.0.0).
//
// There are no barretenberg headers next to the prebuilt library, so the two
// functions and the one class used here are declared below exactly as
// barretenberg v6.0.0 declares them:
//   srs/global_crs.hpp             init_bn254_file_crs_factory, get_bn254_crs_factory
//   srs/factories/crs_factory.hpp  CrsFactory<Curve> (virtual destructor, then get_crs)
// This file must be compiled against the same C++ standard library ABI as
// libbb-external.a (libc++, inline namespace std::__1): the system libc++ on
// Apple targets, Zig's libc++ on Android (build.rs).
//
// Nothing may unwind out of these functions into Rust: every call catches,
// copies the message into the caller's buffer and returns 1.

#include <cstddef>
#include <cstring>
#include <exception>
#include <filesystem>
#include <memory>
#include <string>

namespace bb::curve {
class BN254;
} // namespace bb::curve

namespace bb::srs::factories {
template <typename Curve> class Crs;

template <typename Curve> class CrsFactory {
  public:
    CrsFactory() = default;
    CrsFactory(const CrsFactory&) = delete;
    CrsFactory(CrsFactory&&) noexcept = default;
    CrsFactory& operator=(const CrsFactory&) = delete;
    CrsFactory& operator=(CrsFactory&&) noexcept = default;
    virtual ~CrsFactory() = default;
    virtual std::shared_ptr<bb::srs::factories::Crs<Curve>> get_crs(size_t) = 0;
};
} // namespace bb::srs::factories

namespace bb::srs {
void init_bn254_file_crs_factory(const std::filesystem::path& path);
std::shared_ptr<factories::CrsFactory<curve::BN254>> get_bn254_crs_factory();
} // namespace bb::srs

namespace {
void copy_message(const char* what, char* err, size_t err_len)
{
    if (err == nullptr || err_len == 0) {
        return;
    }
    size_t n = std::strlen(what);
    if (n >= err_len) {
        n = err_len - 1;
    }
    std::memcpy(err, what, n);
    err[n] = '\0';
}
} // namespace

// Install the file-backed factory over `dir` (a no-op when a BN254 factory of
// any kind already exists in this process -- barretenberg's own rule), then
// make it hold at least `num_points` points: the first call, and any call for
// more points than it last read, reads <dir>/bn254_g1.dat now rather than
// inside the next proof. Returns 0, or 1 with the reason in `err`.
extern "C" int noir_rs_bb_bn254_file_crs(const char* dir, size_t num_points, char* err, size_t err_len)
{
    try {
        bb::srs::init_bn254_file_crs_factory(std::filesystem::path(dir));
        auto factory = bb::srs::get_bn254_crs_factory();
        factory->get_crs(num_points);
        return 0;
    } catch (const std::exception& e) {
        copy_message(e.what(), err, err_len);
    } catch (...) {
        copy_message("unknown C++ exception from barretenberg", err, err_len);
    }
    return 1;
}
