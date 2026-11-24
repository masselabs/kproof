//! Compiles cpp/bb_file_crs.cpp, the call into barretenberg's file-backed
//! reference-string loader (vendored addition; see PATCHES.md).
//!
//! The file passes a `std::filesystem::path` to libbb-external.a, so it must
//! be compiled against the same C++ standard library as that prebuilt:
//!
//! - Apple (macOS, iOS device and simulator): the system libc++
//!   (`std::__1`), which barretenberg-rs links (`-lc++`). The `cc` crate's
//!   default clang++ is that.
//! - Android: barretenberg's prebuilt is built with Zig's libc++ (also
//!   `std::__1`), and mopro links the library with `zig cc` so that libc++ is
//!   linked in statically. The NDK's clang++ would compile against the NDK's
//!   libc++ (`std::__ndk1`), whose symbols the prebuilt never defines -- so
//!   this file is compiled with `zig c++` instead, against the NDK's bionic
//!   headers exactly as mopro's Zig linker wrapper points Zig at them. Needs
//!   `zig` on PATH (scripts/mopro_build.sh pins 0.16.0) and ANDROID_NDK_HOME
//!   or NDK_HOME.
//! - Anything else: clang++ with `-stdlib=libc++`, the library barretenberg-rs
//!   links on every platform.

use std::path::{Path, PathBuf};
use std::process::Command;

const SHIM: &str = "cpp/bb_file_crs.cpp";
const LIB: &str = "noir_rs_bb_file_crs";

fn main() {
    println!("cargo:rerun-if-changed={SHIM}");
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var_os("CARGO_FEATURE_BARRETENBERG").is_none() {
        return;
    }
    let target = std::env::var("TARGET").expect("cargo sets TARGET");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").expect("cargo sets CARGO_CFG_TARGET_OS");
    match target_os.as_str() {
        "android" => build_with_zig(&target),
        "macos" | "ios" => {
            cc::Build::new().cpp(true).std("c++20").file(SHIM).compile(LIB);
        }
        _ => {
            cc::Build::new()
                .cpp(true)
                .compiler("clang++")
                .cpp_set_stdlib("c++")
                .std("c++20")
                .file(SHIM)
                .compile(LIB);
        }
    }
}

fn build_with_zig(target: &str) {
    for var in ["ANDROID_NDK_HOME", "NDK_HOME", "ZIG"] {
        println!("cargo:rerun-if-env-changed={var}");
    }
    let ndk = ["ANDROID_NDK_HOME", "NDK_HOME"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .map(PathBuf::from)
        .find(|p| p.is_dir())
        .unwrap_or_else(|| {
            panic!(
                "building the barretenberg reference-string shim for {target} needs the Android NDK: \
                 set ANDROID_NDK_HOME (or NDK_HOME) to it"
            )
        });
    let host_tag = match std::env::consts::OS {
        "macos" => "darwin-x86_64",
        "linux" => "linux-x86_64",
        other => panic!("no Android NDK prebuilt host tag known for build host OS {other}"),
    };
    let sysroot = ndk.join("toolchains/llvm/prebuilt").join(host_tag).join("sysroot");
    // The API level mopro links Android at (mopro-cli 0.3.7, android_noir.rs:
    // min_sdk_version 30, crt_dir <sysroot>/usr/lib/<triple>/30).
    let crt_dir = sysroot.join("usr/lib").join(target).join("30");
    for dir in [sysroot.join("usr/include"), sysroot.join("usr/include").join(target), crt_dir.clone()] {
        if !dir.is_dir() {
            panic!("Android NDK at {} has no {}", ndk.display(), dir.display());
        }
    }

    let out = PathBuf::from(std::env::var("OUT_DIR").expect("cargo sets OUT_DIR"));
    // Zig ships no Android libc; this is the same libc description mopro's
    // Zig linker wrapper writes (include_dir = generic bionic headers,
    // sys_include_dir = the per-triple directory holding asm/).
    let libc_conf = out.join(format!("zig-android-libc-{target}.txt"));
    std::fs::write(
        &libc_conf,
        format!(
            "include_dir={}\nsys_include_dir={}\ncrt_dir={}\nmsvc_lib_dir=\nkernel32_lib_dir=\ngcc_dir=\n",
            sysroot.join("usr/include").display(),
            sysroot.join("usr/include").join(target).display(),
            crt_dir.display(),
        ),
    )
    .expect("write the Zig libc description");

    let zig = std::env::var("ZIG").unwrap_or_else(|_| "zig".to_string());
    let obj = out.join("bb_file_crs.o");
    let lib = out.join(format!("lib{LIB}.a"));
    let _ = std::fs::remove_file(&lib);
    run(
        Command::new(&zig)
            .env("ZIG_LIBC", &libc_conf)
            .args(["c++", "-target", target, "-std=c++20", "-O2", "-fPIC", "-fno-sanitize=all", "-c"])
            .arg(Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join(SHIM))
            .arg("-o")
            .arg(&obj),
        &zig,
    );
    run(Command::new(&zig).args(["ar", "rcs"]).arg(&lib).arg(&obj), &zig);
    if !lib.is_file() {
        panic!("{} was not written", lib.display());
    }
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static={LIB}");
}

fn run(cmd: &mut Command, zig: &str) {
    let shown = format!("{cmd:?}");
    let status = cmd.status().unwrap_or_else(|e| {
        panic!(
            "could not run {zig} ({e}). The Android leg compiles the barretenberg reference-string \
             shim with Zig's libc++, the C++ library barretenberg's Android prebuilt is built with; \
             put the pinned Zig on PATH (scripts/install-mopro-toolchain.sh)"
        )
    });
    if !status.success() {
        panic!("{shown} failed: {status}");
    }
}
