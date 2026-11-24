use crate::backends::barretenberg::{
    api::get_slow_low_memory,
    prove::{prove_ultra_honk, prove_ultra_honk_keccak},
    srs::{setup_srs, setup_srs_from_bytecode},
    utils::compute_subgroup_size,
    verify::{
        get_ultra_honk_keccak_verification_key, get_ultra_honk_verification_key, verify_ultra_honk,
        verify_ultra_honk_keccak,
    },
};
use tracing::info;

use crate::{circuit, witness};
mod proof_utils;
use serde_json;
use std::env;
use std::path::PathBuf;

/// barretenberg installs one reference-string factory per process and keeps
/// it, and the file it reads only grows (see `api::srs_init`), so a test that
/// loads a reference string runs alone in a child process with its own empty
/// reference-string directory -- otherwise a larger file left by an earlier
/// test would serve a test that means to prove from fewer points. Called first
/// in such a test: in the parent it re-runs this one test alone in a child
/// process (with a fresh temporary directory, removed afterwards) and returns
/// false; in that child it points `api::set_crs_dir` at that directory and
/// returns true, and the test body runs. The child must report exactly one
/// passed test -- a mistyped name would otherwise run nothing and exit 0.
/// (Vendored helper; see PATCHES.md.)
pub(crate) fn own_process(path: &str) -> bool {
    const VAR: &str = "NOIR_RS_OWN_PROCESS";
    const DIR_VAR: &str = "NOIR_RS_TEST_CRS_DIR";
    let name = path.split_once("::").map(|(_, rest)| rest).unwrap_or(path);
    if std::env::var(VAR).as_deref() == Ok(name) {
        let dir = std::env::var(DIR_VAR).expect("the parent passes a reference-string directory");
        crate::backends::barretenberg::api::set_crs_dir(dir).unwrap();
        return true;
    }
    let crs_dir = tempfile::tempdir().unwrap();
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args([name, "--exact", "--test-threads=1", "--nocapture"])
        .env(VAR, name)
        .env(DIR_VAR, crs_dir.path())
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    eprint!("{stderr}");
    assert!(
        out.status.success() && stdout.contains("test result: ok. 1 passed"),
        "{name} in its own process:\n{stdout}\n{stderr}"
    );
    false
}

/// Load the product circuit bytecode from the compiled JSON artifact.
/// Run `cd circuits && nargo compile --package product` to regenerate.
fn load_product_bytecode() -> String {
    let circuit_path = get_circuit_path("product.json");
    let circuit_txt = std::fs::read_to_string(&circuit_path)
        .unwrap_or_else(|_| panic!("Failed to read circuit file at: {:?}", circuit_path));
    let circuit: serde_json::Value = serde_json::from_str(&circuit_txt).unwrap();
    circuit["bytecode"].as_str().unwrap().to_string()
}

/// Helper function to construct robust paths to circuit files
fn get_circuit_path(filename: &str) -> PathBuf {
    if let Ok(manifest_dir) = env::var("CARGO_MANIFEST_DIR") {
        let mut path = PathBuf::from(manifest_dir);
        path.push("..");
        path.push("circuits");
        path.push("target");
        path.push(filename);
        if path.exists() {
            return path;
        }
    }

    if let Ok(current_dir) = env::current_dir() {
        let mut path = current_dir.clone();
        while path.parent().is_some() {
            let test_path = path.join("circuits").join("target").join(filename);
            if test_path.exists() {
                return test_path;
            }
            path = path.parent().unwrap().to_path_buf();
        }
    }

    let relative_paths = [
        format!("../circuits/target/{}", filename),
        format!("../../circuits/target/{}", filename),
        format!("circuits/target/{}", filename),
    ];

    for relative_path in relative_paths.iter() {
        let path = PathBuf::from(relative_path);
        if path.exists() {
            return path;
        }
    }

    PathBuf::from(format!("circuits/target/{}", filename))
}

#[test]
fn test_acir_get_circuit_size() {
    use crate::backends::barretenberg::utils::get_circuit_size;
    let bytecode = load_product_bytecode();
    let circuit_size = get_circuit_size(&bytecode, false);
    assert!(circuit_size > 0, "Circuit size should be > 0");
}

#[test]
fn test_prove_and_verify_ultra_honk() {
    if !own_process(concat!(module_path!(), "::test_prove_and_verify_ultra_honk")) {
        return;
    }
    let _ = tracing_subscriber::fmt::try_init();

    let bytecode = load_product_bytecode();

    // Setup SRS
    setup_srs_from_bytecode(&bytecode, None, false).unwrap();

    // Get the witness map (product circuit: a * b == result, i.e. 5 * 6 == 30)
    let initial_witness =
        witness::from_vec_to_witness_map(vec![5 as u128, 6 as u128, 30 as u128]).unwrap();

    let start = std::time::Instant::now();
    let vk = get_ultra_honk_verification_key(&bytecode, false).unwrap();

    let proof = prove_ultra_honk(&bytecode, initial_witness, vk.clone(), false).unwrap();
    info!("ultra honk proof generation time: {:?}", start.elapsed());

    let verdict = verify_ultra_honk(proof, vk).unwrap();
    assert!(verdict, "Ultra Honk proof verification should succeed");
}

#[test]
fn test_ultra_honk_keccak() {
    if !own_process(concat!(module_path!(), "::test_ultra_honk_keccak")) {
        return;
    }
    let _ = tracing_subscriber::fmt::try_init();

    let keccak_circuit_path = get_circuit_path("keccak.json");
    let keccak_circuit_txt = std::fs::read_to_string(&keccak_circuit_path)
        .unwrap_or_else(|_| panic!("Failed to read circuit file at: {:?}", keccak_circuit_path));
    let keccak_circuit: serde_json::Value = serde_json::from_str(&keccak_circuit_txt).unwrap();
    let keccak_circuit_bytecode = keccak_circuit["bytecode"].as_str().unwrap();

    setup_srs_from_bytecode(keccak_circuit_bytecode, None, false).unwrap();

    let initial_witness = witness::from_vec_to_witness_map(vec![
        2 as u128, 5 as u128, 10 as u128, 15 as u128, 20 as u128,
    ])
    .unwrap();

    let start = std::time::Instant::now();
    let vk = get_ultra_honk_keccak_verification_key(keccak_circuit_bytecode, false, false).unwrap();

    let proof = prove_ultra_honk_keccak(
        keccak_circuit_bytecode,
        initial_witness,
        vk.clone(),
        false,
        false,
    )
    .unwrap();
    info!(
        "ultra honk keccak proof generation time: {:?}",
        start.elapsed()
    );

    let verdict = verify_ultra_honk_keccak(proof, vk, false).unwrap();
    assert!(
        verdict,
        "Ultra Honk Keccak proof verification should succeed"
    );
}

#[test]
fn test_ultra_honk_low_memory() {
    if !own_process(concat!(module_path!(), "::test_ultra_honk_low_memory")) {
        return;
    }
    let _ = tracing_subscriber::fmt::try_init();

    let circuit_path = get_circuit_path("keccak_large.json");
    let circuit_txt = std::fs::read_to_string(&circuit_path)
        .unwrap_or_else(|_| panic!("Failed to read circuit file at: {:?}", circuit_path));
    let circuit: serde_json::Value = serde_json::from_str(&circuit_txt).unwrap();
    let circuit_bytecode = circuit["bytecode"].as_str().unwrap();

    setup_srs_from_bytecode(circuit_bytecode, None, false).unwrap();

    let initial_witness = witness::from_vec_to_witness_map(vec![
        2 as u128, 5 as u128, 10 as u128, 15 as u128, 20 as u128,
    ])
    .unwrap();

    let start = std::time::Instant::now();
    let vk = get_ultra_honk_verification_key(circuit_bytecode, true).unwrap();
    assert_eq!(get_slow_low_memory(), true);

    let proof = prove_ultra_honk(circuit_bytecode, initial_witness, vk.clone(), true).unwrap();
    info!(
        "ultra honk low memory proof generation time: {:?}",
        start.elapsed()
    );
    assert_eq!(get_slow_low_memory(), true);

    let verdict = verify_ultra_honk(proof, vk).unwrap();
    assert!(
        verdict,
        "Ultra Honk low memory proof verification should succeed"
    );
}

#[test]
fn test_srs_setup_from_bytecode() {
    if !own_process(concat!(module_path!(), "::test_srs_setup_from_bytecode")) {
        return;
    }
    let _ = tracing_subscriber::fmt::try_init();

    let bytecode = load_product_bytecode();
    let start = std::time::Instant::now();
    let srs = setup_srs_from_bytecode(&bytecode, None, false).unwrap();
    info!("srs setup time: {:?}", start.elapsed());
    assert!(srs > 0, "SRS num_points should be > 0");
}

#[test]
fn test_srs_setup_from_circuit_size() {
    if !own_process(concat!(module_path!(), "::test_srs_setup_from_circuit_size")) {
        return;
    }
    let _ = tracing_subscriber::fmt::try_init();

    let start = std::time::Instant::now();
    let circuit_size = 22;
    let srs = setup_srs(circuit_size, None).unwrap();
    info!("srs setup time: {:?}", start.elapsed());
    assert_eq!(srs, 33);
}

#[test]
fn test_compute_subgroup_size() {
    let mut subgroup_size = compute_subgroup_size(22);
    assert_eq!(subgroup_size, 32);

    subgroup_size = compute_subgroup_size(50);
    assert_eq!(subgroup_size, 64);

    subgroup_size = compute_subgroup_size(100);
    assert_eq!(subgroup_size, 128);

    subgroup_size = compute_subgroup_size(1000);
    assert_eq!(subgroup_size, 1024);

    subgroup_size = compute_subgroup_size(10000);
    assert_eq!(subgroup_size, 16384);

    subgroup_size = compute_subgroup_size(100000);
    assert_eq!(subgroup_size, 131072);

    subgroup_size = compute_subgroup_size(200000);
    assert_eq!(subgroup_size, 262144);

    subgroup_size = compute_subgroup_size(500000);
    assert_eq!(subgroup_size, 524288);

    subgroup_size = compute_subgroup_size(1000000);
    assert_eq!(subgroup_size, 1048576);
}

// --- New tests from eng review ---

#[test]
fn test_invalid_witness_input_error() {
    let result = witness::from_vec_str_to_witness_map(vec!["not_a_number"]);
    assert!(result.is_err(), "Invalid witness input should return Err");
}

#[test]
fn test_circuit_format_round_trip() {
    // Decode program from bytecode, re-serialize, decode again, compare
    let bytecode = load_product_bytecode();
    let program1 = circuit::get_program(&bytecode).unwrap();
    let reserialized = acvm::acir::circuit::Program::serialize_program(&program1);
    let program2 = acvm::acir::circuit::Program::<acvm::acir::FieldElement>::deserialize_program(
        &reserialized,
    )
    .unwrap();
    assert_eq!(program1.functions.len(), program2.functions.len());
}

/// Prove and verify `file` with a reference string of `points` points
/// (`setup_srs` adds the one extra point `srs_downloader` writes).
fn prove_with_srs_of(file: &str, inputs: Vec<u128>, points: u32) -> Result<bool, String> {
    let txt = std::fs::read_to_string(get_circuit_path(file)).unwrap();
    let json: serde_json::Value = serde_json::from_str(&txt).unwrap();
    let bytecode = json["bytecode"].as_str().unwrap();
    setup_srs(points, None)?;
    let vk = get_ultra_honk_keccak_verification_key(bytecode, false, false)?;
    let witness = witness::from_vec_to_witness_map(inputs).unwrap();
    let proof = prove_ultra_honk_keccak(bytecode, witness, vk.clone(), false, false)?;
    verify_ultra_honk_keccak(proof, vk, false)
}

fn srs_size_of(file: &str) -> u32 {
    use crate::backends::barretenberg::utils::get_srs_size;
    let txt = std::fs::read_to_string(get_circuit_path(file)).unwrap();
    let json: serde_json::Value = serde_json::from_str(&txt).unwrap();
    get_srs_size(json["bytecode"].as_str().unwrap())
}

/// barretenberg 6.0.0 proves each test circuit from exactly
/// `get_srs_size` + 1 points -- what `srs_downloader` writes -- and refuses
/// half of it, so the size is what decides and not luck. The product circuit
/// (dyadic size 32) is the case `MIN_ZK_SRS_SIZE` exists for: it needs 512.
/// Each size runs in its own process, because barretenberg keeps the first
/// reference string. (Vendored tests; see PATCHES.md.)
#[test]
fn the_srs_size_plus_one_point_is_enough_for_product() {
    if !own_process(concat!(module_path!(), "::the_srs_size_plus_one_point_is_enough_for_product")) {
        return;
    }
    assert_eq!(srs_size_of("product.json"), 512);
    assert_eq!(prove_with_srs_of("product.json", vec![5, 6, 30], 512), Ok(true));
}

#[test]
fn half_the_srs_size_is_refused_for_product() {
    if !own_process(concat!(module_path!(), "::half_the_srs_size_is_refused_for_product")) {
        return;
    }
    let err = prove_with_srs_of("product.json", vec![5, 6, 30], 256).unwrap_err();
    eprintln!("half the size: {err}");
    assert!(err.contains("bn254 g1 data"), "{err}");
}

#[test]
fn the_srs_size_plus_one_point_is_enough_for_keccak() {
    if !own_process(concat!(module_path!(), "::the_srs_size_plus_one_point_is_enough_for_keccak")) {
        return;
    }
    let size = srs_size_of("keccak.json");
    assert!(size.is_power_of_two() && size > 512, "{size}");
    assert_eq!(prove_with_srs_of("keccak.json", vec![2, 5, 10, 15, 20], size), Ok(true));
}

#[test]
fn half_the_srs_size_is_refused_for_keccak() {
    if !own_process(concat!(module_path!(), "::half_the_srs_size_is_refused_for_keccak")) {
        return;
    }
    let size = srs_size_of("keccak.json");
    let err = prove_with_srs_of("keccak.json", vec![2, 5, 10, 15, 20], size / 2).unwrap_err();
    eprintln!("half the size: {err}");
    assert!(err.contains("bn254 g1 data"), "{err}");
}

/// Any order of reference-string sizes proves in one process: small, larger,
/// small, larger again. barretenberg 6.0.0's in-memory loader kept the first
/// string; the file-backed one re-reads `bn254_g1.dat` when more points are
/// asked for, and `srs_init` grows that file. Each proof is verified.
#[test]
fn any_order_of_srs_sizes_proves_in_one_process() {
    use crate::backends::barretenberg::api::srs_points_available;
    if !own_process(concat!(module_path!(), "::any_order_of_srs_sizes_proves_in_one_process")) {
        return;
    }
    let keccak = srs_size_of("keccak.json");
    assert!(keccak > 512, "{keccak}");
    assert_eq!(srs_points_available(), 0);
    assert_eq!(prove_with_srs_of("product.json", vec![5, 6, 30], 512), Ok(true));
    assert_eq!(srs_points_available(), 513);
    assert_eq!(prove_with_srs_of("keccak.json", vec![2, 5, 10, 15, 20], keccak), Ok(true));
    assert_eq!(srs_points_available(), keccak + 1);
    assert_eq!(prove_with_srs_of("product.json", vec![5, 6, 30], 512), Ok(true));
    assert_eq!(srs_points_available(), keccak + 1, "a smaller string never shrinks the file");
    assert_eq!(prove_with_srs_of("keccak.json", vec![2, 5, 10, 15, 20], keccak), Ok(true));
}

/// What `srs_init` refuses before anything reaches barretenberg.
#[test]
fn srs_init_refuses_malformed_input() {
    use crate::backends::barretenberg::api::{set_crs_dir, srs_init, srs_points_available};
    use crate::backends::barretenberg::srs::{get_srs, G2};
    if !own_process(concat!(module_path!(), "::srs_init_refuses_malformed_input")) {
        return;
    }
    let srs = get_srs(4, None);
    assert_eq!(srs.num_points, 5);
    assert!(srs_init(&srs.g1_data, 0, &srs.g2_data).is_err(), "0 points");
    assert!(srs_init(&srs.g1_data[..64 * 4], 5, &srs.g2_data).is_err(), "G1 shorter than its count");
    let mut bad = srs.g1_data.clone();
    bad[100] ^= 1;
    assert!(srs_init(&bad, 5, &srs.g2_data).is_err(), "second point not tau*G");
    let mut bad_g2 = G2;
    bad_g2[0] ^= 1;
    assert!(srs_init(&srs.g1_data, 5, &bad_g2).is_err(), "G2 not canonical");
    assert_eq!(srs_points_available(), 0, "nothing written for refused input");
    assert_eq!(srs_init(&srs.g1_data, 5, &srs.g2_data), Ok(()));
    assert_eq!(srs_points_available(), 5);
    // The factory keeps its directory, so another one is refused from now on.
    let other = tempfile::tempdir().unwrap();
    assert!(set_crs_dir(other.path()).is_err());
}

/// Without a directory there is nowhere for barretenberg to read from: an
/// error, not a guess. Runs in the test binary's own process, where only the
/// `own_process` children ever set one.
#[test]
fn srs_init_without_a_directory_is_an_error() {
    use crate::backends::barretenberg::api::{crs_dir, srs_init};
    use crate::backends::barretenberg::srs::G2;
    assert!(crs_dir().is_none());
    let mut g1 = vec![0u8; 64];
    g1[31] = 1;
    g1[63] = 2;
    let err = srs_init(&g1, 1, &G2).unwrap_err();
    assert!(err.contains("set_crs_dir"), "{err}");
}
