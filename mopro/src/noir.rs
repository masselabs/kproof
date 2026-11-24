use noir_rs::{
    barretenberg::{
        api as bb_api,
        prove::{prove_ultra_honk, prove_ultra_honk_keccak},
        srs::setup_srs,
        utils::get_srs_size,
        verify::{
            get_ultra_honk_keccak_verification_key, get_ultra_honk_verification_key,
            verify_ultra_honk, verify_ultra_honk_keccak,
        },
    },
    witness::from_vec_str_to_witness_map,
};

use crate::MoproError;

/// Generates a Noir proof with automatic hash function selection
///
/// This is the main proof generation function that automatically chooses
/// the appropriate hash function based on the intended use case:
///
/// - `on_chain = true`: Uses Keccak hash for Solidity verifier compatibility
/// - `on_chain = false`: Uses Poseidon hash for better performance
#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn generate_noir_proof(
    circuit_path: String,
    srs_path: Option<String>,
    inputs: Vec<String>,
    on_chain: bool,
    vk: Vec<u8>,
    low_memory_mode: bool,
) -> Result<Vec<u8>, MoproError> {
    let res = if on_chain {
        generate_noir_proof_with_keccak(circuit_path, srs_path, inputs, false, vk, low_memory_mode)
    } else {
        generate_noir_proof_with_poseidon(circuit_path, srs_path, inputs, vk, low_memory_mode)
    };

    res.map_err(|e| MoproError::NoirError(format!("Generate Proof error: {}", e)))
}

/// Verifies a Noir proof with automatic hash function selection
///
/// This function automatically uses the correct verification method based
/// on how the proof was generated:
///
/// - `on_chain = true`: Verifies Keccak-based proof (Solidity compatible)
/// - `on_chain = false`: Verifies Poseidon-based proof (performance optimized)
#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn verify_noir_proof(
    circuit_path: String,
    proof: Vec<u8>,
    on_chain: bool,
    vk: Vec<u8>,
    low_memory_mode: bool,
) -> Result<bool, MoproError> {
    // A malformed proof makes Barretenberg return an error (for example a
    // point that is not on the curve). That is "not valid", reported as an
    // error -- never a panic, which would abort the app across the FFI.
    let res = if on_chain {
        try_verify_noir_proof_with_keccak(proof, false, vk)
    } else {
        try_verify_noir_proof_with_poseidon(proof, vk)
    };
    let _ = (circuit_path, low_memory_mode);
    res.map_err(|e| MoproError::NoirError(format!("Verify Proof error: {}", e)))
}

fn try_verify_noir_proof_with_poseidon(proof: Vec<u8>, vk: Vec<u8>) -> Result<bool, String> {
    verify_ultra_honk(proof, vk)
}

fn try_verify_noir_proof_with_keccak(proof: Vec<u8>, disable_zk: bool, vk: Vec<u8>) -> Result<bool, String> {
    verify_ultra_honk_keccak(proof, vk, disable_zk)
}

/// Generates a verification key with automatic hash function selection
///
/// This function automatically chooses the appropriate hash function based
/// on the intended use case:
///
/// - `on_chain = true`: Uses Keccak hash for Solidity verifier compatibility
/// - `on_chain = false`: Uses Poseidon hash fotr better performance
#[cfg_attr(feature = "uniffi", uniffi::export)]
pub fn get_noir_verification_key(
    circuit_path: String,
    srs_path: Option<String>,
    on_chain: bool,
    low_memory_mode: bool,
) -> Result<Vec<u8>, MoproError> {
    let res = if on_chain {
        get_noir_verification_keccak_key(circuit_path, srs_path, false, low_memory_mode)
    } else {
        get_noir_verification_poseidon_key(circuit_path, srs_path, low_memory_mode)
    };

    res.map_err(|e| MoproError::NoirError(format!("Get Verification Key error: {}", e)))
}

/// Generates a Noir proof using Poseidon as oracle hash
///
/// This function uses the Poseidon hash function for better performance.
/// However, proofs generated with Poseidon cannot be verified
/// on-chain with Solidity verifiers.
///
/// Use this for off-chain verification or when maximum performance is needed.
fn generate_noir_proof_with_poseidon(
    circuit_path: String,
    srs_path: Option<String>,
    inputs: Vec<String>,
    vk: Vec<u8>,
    low_memory_mode: bool,
) -> Result<Vec<u8>, String> {
    let circuit_bytecode = get_bytecode(circuit_path);

    // Setup the SRS
    setup_srs_for_circuit(circuit_bytecode.as_str(), srs_path.as_deref())?;

    // Set up the witness
    let witness = from_vec_str_to_witness_map(inputs.iter().map(|s| s.as_str()).collect()).unwrap();

    prove_ultra_honk(circuit_bytecode.as_str(), witness, vk, low_memory_mode)
}

/// Verifies a Noir proof generated with Poseidon as oracle hash
///
/// This function verifies proofs that were generated using the Poseidon hash.
/// It cannot verify proofs intended for on-chain verification with Solidity verifiers.
pub fn verify_noir_proof_with_poseidon(
    circuit_path: String,
    proof: Vec<u8>,
    vk: Vec<u8>,
    _low_memory_mode: bool,
) -> bool {
    let _circuit_bytecode = get_bytecode(circuit_path);
    verify_ultra_honk(proof, vk).unwrap()
}

/// Generates a verification key for Poseidon-based Noir proofs
///
/// This verification key can only be used to verify proofs generated
/// with the Poseidon hash function (off-chain proofs).
fn get_noir_verification_poseidon_key(
    circuit_path: String,
    srs_path: Option<String>,
    low_memory_mode: bool,
) -> Result<Vec<u8>, String> {
    let circuit_bytecode = get_bytecode(circuit_path);

    setup_srs_for_circuit(circuit_bytecode.as_str(), srs_path.as_deref())?;

    let vk = get_ultra_honk_verification_key(circuit_bytecode.as_str(), low_memory_mode).unwrap();
    Ok(vk)
}

/// Generates a Noir proof using Keccak as oracle hash
///
/// This function uses the Keccak hash function which is required for
/// generating proofs that can be verified on-chain with Solidity verifiers.
/// While slightly less performant than Poseidon, it enables on-chain verification.
///
/// Use this when you need to verify proofs on Ethereum or other EVM chains.
fn generate_noir_proof_with_keccak(
    circuit_path: String,
    srs_path: Option<String>,
    inputs: Vec<String>,
    disable_zk: bool,
    vk: Vec<u8>,
    low_memory_mode: bool,
) -> Result<Vec<u8>, String> {
    let circuit_bytecode = get_bytecode(circuit_path);

    // Setup the SRS
    setup_srs_for_circuit(circuit_bytecode.as_str(), srs_path.as_deref())?;

    // Set up the witness
    let witness = from_vec_str_to_witness_map(inputs.iter().map(|s| s.as_str()).collect()).unwrap();

    prove_ultra_honk_keccak(
        circuit_bytecode.as_str(),
        witness,
        vk,
        disable_zk,
        low_memory_mode,
    )
}

/// Verifies a Noir proof generated with Keccak as oracle hash
///
/// This function verifies proofs that were generated using the Keccak hash,
/// which are compatible with Solidity verifiers for on-chain verification.
fn verify_noir_proof_with_keccak(
    circuit_path: String,
    proof: Vec<u8>,
    disable_zk: bool,
    vk: Vec<u8>,
    _low_memory_mode: bool,
) -> bool {
    let _circuit_bytecode = get_bytecode(circuit_path);
    verify_ultra_honk_keccak(proof, vk, disable_zk).unwrap()
}

/// Generates a verification key for Keccak-based Noir proofs
///
/// This verification key can be used to verify proofs generated with
/// the Keccak hash function, and is compatible with Solidity verifiers
/// for on-chain verification.
fn get_noir_verification_keccak_key(
    circuit_path: String,
    srs_path: Option<String>,
    disable_zk: bool,
    low_memory_mode: bool,
) -> Result<Vec<u8>, String> {
    let circuit_bytecode = get_bytecode(circuit_path);

    // Setup the SRS
    setup_srs_for_circuit(circuit_bytecode.as_str(), srs_path.as_deref())?;

    // Set up the witness
    let vk = get_ultra_honk_keccak_verification_key(
        circuit_bytecode.as_str(),
        disable_zk,
        low_memory_mode,
    )
    .unwrap();
    Ok(vk)
}

/// Name of the directory, beside the first `.srs` a process loads, that
/// holds the reference string barretenberg reads (`bn254_g1.dat`).
pub const CRS_DIR_NAME: &str = "bn254-crs";

/// The reference-string directory for a process whose first `.srs` is
/// `srs_path`: `<directory of srs_path>/bn254-crs`. The app keeps every
/// circuit's files in one directory, so this is one shared directory there.
pub fn default_crs_dir(srs_path: &str) -> std::path::PathBuf {
    let parent = std::path::Path::new(srs_path).parent().unwrap_or(std::path::Path::new(""));
    parent.join(CRS_DIR_NAME)
}

/// Make sure barretenberg has a directory to read the reference string from.
/// One already chosen (by an earlier load, or by
/// `noir_rs::barretenberg::api::set_crs_dir`) is kept: barretenberg's factory
/// keeps the directory it was created with for the life of the process.
/// Otherwise it is [`default_crs_dir`] of `srs_path`. Without either there is
/// nowhere to put the points, and that is an error rather than a guess.
pub fn ensure_crs_dir(srs_path: Option<&str>) -> Result<(), String> {
    if bb_api::crs_dir().is_some() {
        return Ok(());
    }
    match srs_path {
        Some(path) => bb_api::set_crs_dir(default_crs_dir(path)),
        None => Err(
            "no reference-string directory: pass a .srs path, or call \
             noir_rs::barretenberg::api::set_crs_dir first"
                .to_string(),
        ),
    }
}

/// Load exactly the reference string the circuit needs: its dyadic size,
/// never below the 512 points a zero-knowledge proof reads however small the
/// circuit (`get_srs_size`; the vendored noir-rs's `setup_srs_from_bytecode`
/// and `srs_downloader`, and `circuits/scripts/generate_srs.sh`, size it the
/// same way, so a published .srs loads). The points go to the shared
/// reference-string file `<crs dir>/bn254_g1.dat` (see [`ensure_crs_dir`]),
/// which only grows, so any order of circuit sizes works in one process.
fn setup_srs_for_circuit(circuit_bytecode: &str, srs_path: Option<&str>) -> Result<u32, String> {
    ensure_crs_dir(srs_path)?;
    let size = get_srs_size(circuit_bytecode);
    if size == 0 {
        return Err("could not size the circuit for its reference string".to_string());
    }
    setup_srs(size, srs_path)
}

fn get_bytecode(circuit_path: String) -> String {
    // Read the JSON manifest of the circuit
    let circuit_txt = std::fs::read_to_string(circuit_path).unwrap();
    let circuit: serde_json::Value = serde_json::from_str(&circuit_txt).unwrap();

    circuit["bytecode"].as_str().unwrap().to_string()
}

#[cfg(test)]
mod tests {
    const MULTIPLIER2_CIRCUIT_FILE: &str = "./test-vectors/noir/noir_multiplier2.json";
    const SRS_FILE: &str = "./test-vectors/noir/noir_multiplier2.srs";
    const VK_FILE: &str = "./test-vectors/noir/noir_multiplier2.vk";
    // Written by bb with -t noir-recursive (Poseidon2, ZK). A Poseidon proof
    // does not take the Keccak key above: barretenberg refuses it by size.
    const POSEIDON_VK_FILE: &str = "./test-vectors/noir/noir_multiplier2_poseidon.vk";

    use super::*;

    #[test]
    #[serial_test::serial]
    fn test_proof_multiplier2() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_proof_multiplier2")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_poseidon_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
        )
        .unwrap();
        let proof = generate_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            vk.clone(),
            false,
        )
        .unwrap();
        assert!(verify_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            vk,
            false,
        ));
    }

    #[test]
    #[serial_test::serial]
    fn test_proof_multiplier2_low_memory() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_proof_multiplier2_low_memory")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_poseidon_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            true,
        )
        .unwrap();
        let proof = generate_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            vk.clone(),
            true,
        )
        .unwrap();
        assert!(verify_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            vk,
            true,
        ));
    }

    #[test]
    #[serial_test::serial]
    fn test_proof_multiplier2_without_srs_path() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_proof_multiplier2_without_srs_path")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk =
            get_noir_verification_poseidon_key(MULTIPLIER2_CIRCUIT_FILE.to_string(), None, false)
                .unwrap();
        let proof = generate_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            None,
            witness,
            vk.clone(),
            false,
        )
        .unwrap();
        assert!(verify_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            vk,
            false,
        ));
    }

    #[test]
    #[serial_test::serial]
    fn test_keccak_proof_multiplier2() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_keccak_proof_multiplier2")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_keccak_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
            false,
        )
        .unwrap();
        let proof = generate_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            false,
            vk.clone(),
            false,
        )
        .unwrap();
        assert!(verify_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            false,
            vk,
            false,
        ));
    }

    #[test]
    #[serial_test::serial]
    fn test_keccak_proof_multiplier2_disable_zk() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_keccak_proof_multiplier2_disable_zk")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_keccak_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            true,
            false,
        )
        .unwrap();
        let proof = generate_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            true,
            vk.clone(),
            false,
        )
        .unwrap();
        assert!(verify_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            true,
            vk,
            false,
        ));
    }

    #[test]
    #[serial_test::serial]
    fn test_keccak_proof_multiplier2_low_memory() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_keccak_proof_multiplier2_low_memory")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_keccak_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
            true,
        )
        .unwrap();
        let proof = generate_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            false,
            vk.clone(),
            true,
        )
        .unwrap();
        assert!(verify_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            false,
            vk,
            true,
        ));
    }

    #[test]
    #[serial_test::serial]
    fn test_keccak_proof_multiplier2_with_vk() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_keccak_proof_multiplier2_with_vk")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = std::fs::read(VK_FILE).unwrap();
        let computed = get_noir_verification_keccak_key(MULTIPLIER2_CIRCUIT_FILE.to_string(), Some(SRS_FILE.to_string()), false, false).unwrap();
        assert_eq!(vk, computed, "bb -t evm wrote a different key than this prover computes");
        let proof = generate_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            false,
            vk.clone(),
            false,
        )
        .unwrap();
        let is_valid = verify_noir_proof_with_keccak(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof.clone(),
            false,
            vk.clone(),
            false,
        );
        assert!(is_valid);
    }

    #[test]
    #[serial_test::serial]
    fn test_get_noir_verification_poseidon_key() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_get_noir_verification_poseidon_key")) {
            return;
        }
        let vk = get_noir_verification_poseidon_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
        );
        assert!(vk.is_ok());
        assert!(!vk.unwrap().is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn test_noir_proof_with_poseidon_and_vk() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_noir_proof_with_poseidon_and_vk")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = std::fs::read(POSEIDON_VK_FILE).unwrap();
        let computed = get_noir_verification_poseidon_key(MULTIPLIER2_CIRCUIT_FILE.to_string(), Some(SRS_FILE.to_string()), false).unwrap();
        assert_eq!(vk, computed, "bb -t noir-recursive wrote a different key than this prover computes");
        let proof = generate_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            vk.clone(),
            false,
        )
        .unwrap();
        let is_valid = verify_noir_proof_with_poseidon(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof.clone(),
            vk.clone(),
            false,
        );
        assert!(is_valid);
    }

    #[test]
    #[serial_test::serial]
    fn test_high_level_noir_proof_poseidon() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_high_level_noir_proof_poseidon")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_poseidon_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
        )
        .unwrap();
        let proof = generate_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            false,
            vk.clone(),
            false,
        )
        .unwrap();
        let is_valid = verify_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            false,
            vk,
            false,
        )
        .unwrap();
        assert!(is_valid);
    }

    #[test]
    #[serial_test::serial]
    fn test_high_level_noir_proof_keccak() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_high_level_noir_proof_keccak")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = get_noir_verification_keccak_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
            false,
        )
        .unwrap();
        let proof = generate_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            true,
            vk.clone(),
            false,
        )
        .unwrap();
        let is_valid =
            verify_noir_proof(MULTIPLIER2_CIRCUIT_FILE.to_string(), proof, true, vk, false)
                .unwrap();
        assert!(is_valid);
    }

    #[test]
    #[serial_test::serial]
    fn test_high_level_noir_proof_poseidon_with_vk() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_high_level_noir_proof_poseidon_with_vk")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = std::fs::read(POSEIDON_VK_FILE).unwrap();
        let proof = generate_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            false,
            vk.clone(),
            false,
        )
        .unwrap();
        let is_valid = verify_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof,
            false,
            vk,
            false,
        )
        .unwrap();
        assert!(is_valid);
    }

    #[test]
    #[serial_test::serial]
    fn test_high_level_noir_proof_keccak_with_vk() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_high_level_noir_proof_keccak_with_vk")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk = std::fs::read(VK_FILE).unwrap();
        let proof = generate_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness,
            true,
            vk.clone(),
            false,
        )
        .unwrap();
        let is_valid =
            verify_noir_proof(MULTIPLIER2_CIRCUIT_FILE.to_string(), proof, true, vk, false)
                .unwrap();
        assert!(is_valid);
    }

    #[test]
    #[serial_test::serial]
    fn test_get_noir_verification_key_poseidon() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_get_noir_verification_key_poseidon")) {
            return;
        }
        let vk = get_noir_verification_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false, // off-chain, uses Poseidon
            false,
        );
        assert!(vk.is_ok());
        assert!(!vk.unwrap().is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn test_get_noir_verification_key_keccak() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_get_noir_verification_key_keccak")) {
            return;
        }
        let vk = get_noir_verification_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            true, // on-chain, uses Keccak
            false,
        );
        assert!(vk.is_ok());
        assert!(!vk.unwrap().is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn test_noir_app_macro() {
        if !crate::test_support::own_process(concat!(module_path!(), "::test_noir_app_macro")) {
            return;
        }
        let witness = vec!["3".to_string(), "5".to_string()];
        let vk_offchain = get_noir_verification_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            false,
            false,
        )
        .unwrap();
        let vk_onchain = get_noir_verification_key(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            true,
            false,
        )
        .unwrap();
        let proof_offchain = generate_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness.clone(),
            false,
            vk_offchain.clone(),
            false,
        );
        let proof_onchain = generate_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            Some(SRS_FILE.to_string()),
            witness.clone(),
            true,
            vk_onchain.clone(),
            false,
        );

        assert!(proof_offchain.is_ok());
        assert!(proof_onchain.is_ok());
        let proof_offchain = proof_offchain.unwrap();
        let proof_onchain = proof_onchain.unwrap();

        let verify_result_offchain = verify_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof_offchain.clone(),
            false,
            vk_offchain,
            false,
        );
        let verify_result_onchain = verify_noir_proof(
            MULTIPLIER2_CIRCUIT_FILE.to_string(),
            proof_onchain.clone(),
            true,
            vk_onchain,
            false,
        );

        assert!(verify_result_offchain.is_ok());
        assert!(verify_result_offchain.unwrap());
        assert!(verify_result_onchain.is_ok());
        assert!(verify_result_onchain.unwrap());
    }
}

/// Test vectors in `test-vectors/noir`. The mobile ID circuits' files are
/// copied there by `scripts/mopro-test-vectors.sh` (from
/// `circuits/mdl/<dir>/target` and the circuit's local `Prover.toml`), and
/// git ignores them: the inputs are personal data. A missing file fails the
/// test with that command, never a skip.
#[cfg(test)]
mod tv {
    pub const DIR: &str = "./test-vectors/noir";

    pub fn path(name: &str, suffix: &str) -> String {
        let p = format!("{DIR}/{name}{suffix}");
        assert!(
            std::path::Path::new(&p).is_file(),
            "{p} is missing. Write the test vectors: scripts/mopro-test-vectors.sh"
        );
        p
    }

    pub fn inputs(name: &str) -> Vec<String> {
        serde_json::from_str(&std::fs::read_to_string(path(name, "_inputs.json")).unwrap()).unwrap()
    }

    /// Points in a `.srs` (noir-rs's bincode `Srs`: u64 length + G1 bytes,
    /// u64 length + G2 bytes, u32 point count), checked against its length.
    pub fn points_in(srs: &str) -> u32 {
        let bytes = std::fs::read(srs).unwrap();
        let n = u32::from_le_bytes(bytes[bytes.len() - 4..].try_into().unwrap());
        assert_eq!(bytes.len() as u64, 8 + n as u64 * 64 + 8 + 128 + 4, "{srs} is not a {n}-point .srs");
        n
    }
}

/// The three circuits the app proves, through the calls the app makes
/// (`app/src/services/moproAdapter.ts`: on-chain Keccak, low-memory mode).
#[cfg(test)]
mod mdl_tests {
    use super::*;
    use super::tv;

    fn proves_and_verifies(name: &str) {
        let circuit = tv::path(name, ".json");
        let srs = tv::path(name, ".srs");
        let vk = std::fs::read(tv::path(name, ".vk")).unwrap();

        let computed = get_noir_verification_key(circuit.clone(), Some(srs.clone()), true, true).unwrap();
        assert_eq!(vk, computed, "{name}: bb -t evm wrote a different key than this prover computes");

        let start = std::time::Instant::now();
        let proof = generate_noir_proof(circuit.clone(), Some(srs), tv::inputs(name), true, vk.clone(), true)
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        eprintln!("{name}: proved in {:?}, {} bytes", start.elapsed(), proof.len());
        assert!(verify_noir_proof(circuit.clone(), proof.clone(), true, vk.clone(), true).unwrap(), "{name}");
        if std::env::var("MOPRO_BB_VERIFY").as_deref() == Ok("1") {
            crate::test_support::bb_cli_verify(&proof, &vk, name);
        }

        // [u32 BE count][public inputs, 32 bytes each][proof]: change the
        // last byte of the first public input. Not valid, never Ok(true).
        let n = u32::from_be_bytes(proof[..4].try_into().unwrap());
        assert!(n > 0, "{name}: no public inputs");
        let mut changed = proof;
        changed[4 + 31] ^= 1;
        assert!(
            !matches!(verify_noir_proof(circuit, changed, true, vk, true), Ok(true)),
            "{name}: a changed public input verified"
        );
    }

    #[test]
    #[serial_test::serial]
    fn mdl_kr_ownership_proves_and_verifies() {
        if !crate::test_support::own_process(concat!(module_path!(), "::mdl_kr_ownership_proves_and_verifies")) {
            return;
        }
        proves_and_verifies("mdl_kr_ownership");
    }

    #[test]
    #[serial_test::serial]
    fn mdl_kr_age_proves_and_verifies() {
        if !crate::test_support::own_process(concat!(module_path!(), "::mdl_kr_age_proves_and_verifies")) {
            return;
        }
        proves_and_verifies("mdl_kr_age");
    }

    #[test]
    #[serial_test::serial]
    fn mdl_kr_region_proves_and_verifies() {
        if !crate::test_support::own_process(concat!(module_path!(), "::mdl_kr_region_proves_and_verifies")) {
            return;
        }
        proves_and_verifies("mdl_kr_region");
    }
}

#[cfg(test)]
mod srs_order_tests {
    use super::*;
    use super::tv;

    struct Circuit {
        name: &'static str,
        inputs: Vec<String>,
    }

    fn multiplier() -> Circuit {
        Circuit { name: "noir_multiplier2", inputs: vec!["3".to_string(), "5".to_string()] }
    }

    /// The largest circuit the app proves (2^19).
    fn region() -> Circuit {
        Circuit { name: "mdl_kr_region", inputs: tv::inputs("mdl_kr_region") }
    }

    /// Prove `c` with its own published .srs and vk, verify in-process, and
    /// (with MOPRO_BB_VERIFY=1) with the pinned bb CLI as well.
    fn prove_and_verify(c: &Circuit, step: usize) {
        let circuit = tv::path(c.name, ".json");
        let srs = tv::path(c.name, ".srs");
        let vk = std::fs::read(tv::path(c.name, ".vk")).unwrap();
        let start = std::time::Instant::now();
        let proof = generate_noir_proof(circuit.clone(), Some(srs), c.inputs.clone(), true, vk.clone(), false)
            .unwrap_or_else(|e| panic!("step {step} ({}): {e:?}", c.name));
        eprintln!(
            "step {step}: {} proved in {:?}; shared file holds {} points",
            c.name,
            start.elapsed(),
            bb_api::srs_points_available()
        );
        assert!(verify_noir_proof(circuit, proof.clone(), true, vk.clone(), false).unwrap(), "step {step}");
        if std::env::var("MOPRO_BB_VERIFY").as_deref() == Ok("1") {
            crate::test_support::bb_cli_verify(&proof, &vk, &format!("step{step}-{}", c.name));
        }
    }

    /// The order barretenberg 6.0.0's in-memory loader could not serve:
    /// small, large, small, large in one process. Every proof verifies, and
    /// the shared reference-string file grows once (to the region .srs's
    /// 2^19 + 1 points) and never shrinks.
    #[test]
    #[serial_test::serial]
    fn small_large_small_large_all_prove_in_one_process() {
        if !crate::test_support::own_process(concat!(module_path!(), "::small_large_small_large_all_prove_in_one_process")) {
            return;
        }
        let small = multiplier();
        let large = region();
        let small_points = tv::points_in(&tv::path(small.name, ".srs"));
        let large_points = tv::points_in(&tv::path(large.name, ".srs"));
        assert_eq!((small_points, large_points), (513, (1 << 19) + 1));

        assert_eq!(bb_api::srs_points_available(), 0);
        prove_and_verify(&small, 1);
        assert_eq!(bb_api::srs_points_available(), small_points);
        prove_and_verify(&large, 2);
        assert_eq!(bb_api::srs_points_available(), large_points);
        prove_and_verify(&small, 3);
        assert_eq!(bb_api::srs_points_available(), large_points, "a smaller .srs never shrinks the shared file");
        prove_and_verify(&large, 4);
        assert_eq!(bb_api::srs_points_available(), large_points);
    }

    /// The file lives where `default_crs_dir` says when nothing chose one:
    /// beside the first .srs. Pure path arithmetic; nothing is loaded.
    #[test]
    fn the_default_directory_is_beside_the_srs() {
        assert_eq!(
            default_crs_dir("/data/app/files/circuits/mdl_kr_age.srs"),
            std::path::Path::new("/data/app/files/circuits/bn254-crs")
        );
        assert_eq!(default_crs_dir("x.srs"), std::path::Path::new("bn254-crs"));
    }

    /// With no directory chosen and no .srs path there is nowhere for the
    /// points to go: an error naming the fix, before any download.
    #[test]
    #[serial_test::serial]
    fn no_srs_path_and_no_directory_is_an_error() {
        if !crate::test_support::own_process_without_crs_dir(concat!(module_path!(), "::no_srs_path_and_no_directory_is_an_error")) {
            return;
        }
        let err = generate_noir_proof(
            tv::path("noir_multiplier2", ".json"),
            None,
            vec!["3".to_string(), "5".to_string()],
            true,
            std::fs::read(tv::path("noir_multiplier2", ".vk")).unwrap(),
            false,
        )
        .unwrap_err();
        assert!(format!("{err:?}").contains("set_crs_dir"), "{err:?}");
    }

    /// With no directory chosen, the first .srs decides it: `bn254-crs`
    /// beside that file. Uses a copy of the multiplier's files in a fresh
    /// directory, so nothing is written next to the test vectors.
    #[test]
    #[serial_test::serial]
    fn the_first_srs_decides_the_directory() {
        if !crate::test_support::own_process_without_crs_dir(concat!(module_path!(), "::the_first_srs_decides_the_directory")) {
            return;
        }
        let dir = crate::test_support::fresh_dir("mopro-test-srs-home");
        for ext in ["json", "srs", "vk"] {
            std::fs::copy(tv::path("noir_multiplier2", &format!(".{ext}")), dir.join(format!("noir_multiplier2.{ext}"))).unwrap();
        }
        let p = |ext: &str| dir.join(format!("noir_multiplier2.{ext}")).to_string_lossy().into_owned();
        let vk = std::fs::read(p("vk")).unwrap();
        let proof = generate_noir_proof(p("json"), Some(p("srs")), vec!["3".into(), "5".into()], true, vk.clone(), false).unwrap();
        assert!(verify_noir_proof(p("json"), proof, true, vk, false).unwrap());
        assert_eq!(bb_api::crs_dir().unwrap(), dir.join(CRS_DIR_NAME));
        assert_eq!(std::fs::metadata(dir.join(CRS_DIR_NAME).join(bb_api::CRS_G1_FILE)).unwrap().len(), 513 * 64);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
