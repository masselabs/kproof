//! Helpers shared by the unit tests.

/// barretenberg installs one reference-string factory per process and keeps
/// it, and the shared reference-string file only grows (see
/// `noir_rs::barretenberg::api::srs_init`). So a test that loads a reference
/// string runs alone in a child process with its own empty reference-string
/// directory: otherwise a larger file left by an earlier test would serve a
/// test that means to start from fewer points, and no test may write into
/// `test-vectors/` (`default_crs_dir` of a test vector).
///
/// Called first in such a test: in the parent it re-runs this one test alone
/// in a child process, with a fresh temporary directory it removes afterwards,
/// and returns false; in the child it points `set_crs_dir` at that directory
/// and returns true, and the test body runs. The child must report exactly
/// one passed test, so a mistyped name cannot pass by running nothing.
pub fn own_process(path: &str) -> bool {
    run_alone(path, true)
}

/// [`own_process`] without choosing a reference-string directory in the
/// child, for the tests of what happens when nothing chose one.
pub fn own_process_without_crs_dir(path: &str) -> bool {
    run_alone(path, false)
}

fn run_alone(path: &str, with_crs_dir: bool) -> bool {
    const VAR: &str = "MOPRO_OWN_PROCESS";
    const DIR_VAR: &str = "MOPRO_TEST_CRS_DIR";
    let name = path.split_once("::").map(|(_, rest)| rest).unwrap_or(path);
    if std::env::var(VAR).as_deref() == Ok(name) {
        if let Ok(dir) = std::env::var(DIR_VAR) {
            noir_rs::barretenberg::api::set_crs_dir(dir).unwrap();
        }
        return true;
    }
    let crs_dir = fresh_dir("mopro-test-crs");
    let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
    cmd.args([name, "--exact", "--test-threads=1", "--nocapture"]).env(VAR, name).env_remove(DIR_VAR);
    if with_crs_dir {
        cmd.env(DIR_VAR, &crs_dir);
    }
    let out = cmd.output().unwrap();
    let _ = std::fs::remove_dir_all(&crs_dir);
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    // The child's own report (timings, sizes) is part of the test's output.
    eprint!("{stderr}");
    assert!(
        out.status.success() && stdout.contains("test result: ok. 1 passed"),
        "{name} in its own process:\n{stdout}\n{stderr}"
    );
    false
}

/// Verify a mopro Keccak proof ([num public inputs, u32 BE][public inputs]
/// [proof]) with the bb CLI that circuits/toolchain.env pins, from the
/// versioned folder circuits/scripts/install-toolchain.sh fills
/// (`$HOME/.bb/versions/<BB_VERSION>/bb`). A missing bb is a failure, not a
/// skip: callers ask for this check explicitly.
pub fn bb_cli_verify(proof: &[u8], vk: &[u8], label: &str) {
    let env_file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../circuits/toolchain.env");
    let text = std::fs::read_to_string(&env_file).unwrap_or_else(|e| panic!("{}: {e}", env_file.display()));
    let version = text
        .lines()
        .find_map(|l| l.strip_prefix("BB_VERSION="))
        .unwrap_or_else(|| panic!("{} names no BB_VERSION", env_file.display()))
        .trim()
        .to_string();
    let home = std::env::var("HOME").expect("HOME");
    let bb = std::path::Path::new(&home).join(".bb/versions").join(&version).join("bb");
    assert!(bb.is_file(), "{} is not installed (circuits/scripts/install-toolchain.sh)", bb.display());

    let n = u32::from_be_bytes(proof[..4].try_into().unwrap()) as usize;
    let (public_inputs, body) = proof[4..].split_at(n * 32);
    let dir = fresh_dir(&format!("mopro-bb-verify-{label}"));
    std::fs::write(dir.join("proof"), body).unwrap();
    std::fs::write(dir.join("public_inputs"), public_inputs).unwrap();
    std::fs::write(dir.join("vk"), vk).unwrap();
    let out = std::process::Command::new(&bb)
        .args(["verify", "-t", "evm", "-k", "vk", "-p", "proof", "-i", "public_inputs"])
        .current_dir(&dir)
        .output()
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let log = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success(), "bb {version} verify -t evm refused {label}:\n{log}");
    eprintln!("{label}: bb {version} verify -t evm: ok ({} public inputs, {} proof bytes)", n, body.len());
}

/// A new, empty directory under the system temporary directory.
pub fn fresh_dir(prefix: &str) -> std::path::PathBuf {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}-{nanos}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
