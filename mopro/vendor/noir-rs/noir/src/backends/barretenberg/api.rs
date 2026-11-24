use barretenberg_rs::{
    backends::FfiBackend,
    generated_types::{
        CircuitComputeVkResponse, CircuitInfoResponse, CircuitInput, CircuitInputNoVK,
        CircuitProveResponse, ProofSystemSettings,
    },
    BarretenbergApi,
};

pub const FIELD_ELEMENT_SIZE: usize = 32;

fn get_api() -> BarretenbergApi<FfiBackend> {
    let backend = FfiBackend::new().expect("Failed to initialize FfiBackend");
    BarretenbergApi::new(backend)
}

pub fn settings_ultra_honk_poseidon2() -> ProofSystemSettings {
    ProofSystemSettings {
        ipa_accumulation: false,
        oracle_hash_type: "poseidon2".to_string(),
        disable_zk: false,
        optimized_solidity_verifier: false,
    }
}

pub fn settings_ultra_honk_keccak(disable_zk: bool) -> ProofSystemSettings {
    ProofSystemSettings {
        ipa_accumulation: false,
        oracle_hash_type: "keccak".to_string(),
        disable_zk,
        optimized_solidity_verifier: false,
    }
}

/// Flatten chunked proof fields (Vec<Vec<u8>>) into a flat byte vector.
pub fn proof_fields_to_bytes(proof_fields: &[Vec<u8>]) -> Vec<u8> {
    proof_fields
        .iter()
        .flat_map(|f| f.iter().copied())
        .collect()
}

/// Split a flat byte vector into 32-byte field elements.
pub fn proof_bytes_to_fields(proof_bytes: &[u8]) -> Vec<Vec<u8>> {
    proof_bytes
        .chunks(FIELD_ELEMENT_SIZE)
        .map(|chunk| chunk.to_vec())
        .collect()
}

pub fn circuit_prove(
    acir_buffer: &[u8],
    witness: &[u8],
    verification_key: &[u8],
    settings: &ProofSystemSettings,
) -> Result<CircuitProveResponse, String> {
    let circuit = CircuitInput {
        name: String::new(),
        bytecode: acir_buffer.to_vec(),
        verification_key: verification_key.to_vec(),
    };
    let mut api = get_api();
    api.circuit_prove(circuit, witness, settings.clone())
        .map_err(|e| format!("circuit_prove failed: {}", e))
}

pub fn circuit_compute_vk(
    acir_buffer: &[u8],
    settings: &ProofSystemSettings,
) -> Result<CircuitComputeVkResponse, String> {
    let circuit = CircuitInputNoVK {
        name: String::new(),
        bytecode: acir_buffer.to_vec(),
    };
    let mut api = get_api();
    api.circuit_compute_vk(circuit, settings.clone())
        .map_err(|e| format!("circuit_compute_vk failed: {}", e))
}

pub fn circuit_verify(
    verification_key: &[u8],
    public_inputs: Vec<Vec<u8>>,
    proof: Vec<Vec<u8>>,
    settings: &ProofSystemSettings,
) -> Result<bool, String> {
    let mut api = get_api();
    let response = api
        .circuit_verify(verification_key, public_inputs, proof, settings.clone())
        .map_err(|e| format!("circuit_verify failed: {}", e))?;
    Ok(response.verified)
}

pub fn circuit_stats(
    acir_buffer: &[u8],
    settings: &ProofSystemSettings,
) -> Result<CircuitInfoResponse, String> {
    let circuit = CircuitInput {
        name: String::new(),
        bytecode: acir_buffer.to_vec(),
        verification_key: vec![],
    };
    let mut api = get_api();
    api.circuit_stats(circuit, false, settings.clone())
        .map_err(|e| format!("circuit_stats failed: {}", e))
}

/// The file barretenberg's file-backed loader reads inside the reference-string
/// directory: G1 points only, 64 bytes each (x then y, 32-byte big-endian
/// coordinates), point 0 first -- the same bytes as the G1 part of a `.srs`
/// file (`srs/factories/get_bn254_crs.cpp`, `read_uncompressed_g1_points`, at
/// barretenberg v6.0.0). The G2 point is not read from disk; barretenberg
/// uses its built-in canonical one.
pub const CRS_G1_FILE: &str = "bn254_g1.dat";

/// Bytes of one uncompressed G1 point.
const G1_POINT_BYTES: usize = 64;

/// The first two G1 points of the BN254 reference string, as they appear in
/// every `.srs` and in `bn254_g1.dat`: the generator (1, 2) and tau*G.
/// barretenberg's in-memory loader refused any other (`SrsInitSrs`,
/// `bbapi/bbapi_srs.cpp`); its file loader trusts the file, so the check is
/// made here before a file is written or reused (values from
/// `srs/factories/bn254_crs_data.hpp`, v6.0.0).
const CANONICAL_G1_HEAD: [u8; 128] = {
    let mut b = [0u8; 128];
    b[31] = 1;
    b[63] = 2;
    let x: [u8; 32] = [
        0x2d, 0x36, 0x06, 0x28, 0x28, 0x9f, 0xf9, 0x43, 0xff, 0x6b, 0xd1, 0xa8, 0x7b, 0xbe, 0x4e, 0x62,
        0xab, 0xe7, 0xfb, 0x61, 0xba, 0x83, 0xef, 0xfd, 0x26, 0x6f, 0x22, 0xbd, 0xcf, 0x31, 0xe6, 0xf9,
    ];
    let y: [u8; 32] = [
        0x26, 0xb9, 0x2a, 0x79, 0xe5, 0x63, 0xc3, 0xf4, 0x82, 0x52, 0xcc, 0xe7, 0xfe, 0xec, 0xa2, 0xf0,
        0xf8, 0xd3, 0x3d, 0xcb, 0x4e, 0xf7, 0xb0, 0x64, 0x3b, 0xf0, 0x7b, 0xd4, 0x05, 0x70, 0x0a, 0xaa,
    ];
    let mut i = 0;
    while i < 32 {
        b[64 + i] = x[i];
        b[96 + i] = y[i];
        i += 1;
    }
    b
};

extern "C" {
    /// cpp/bb_file_crs.cpp: install barretenberg's file-backed BN254 factory
    /// over `dir` and make it hold at least `num_points` points.
    fn noir_rs_bb_bn254_file_crs(
        dir: *const std::os::raw::c_char,
        num_points: usize,
        err: *mut std::os::raw::c_char,
        err_len: usize,
    ) -> std::os::raw::c_int;
}

struct CrsState {
    /// Where `bn254_g1.dat` lives. Fixed once barretenberg's factory is
    /// installed: the factory keeps the directory it was created with.
    dir: Option<std::path::PathBuf>,
    installed: bool,
}

static CRS: std::sync::Mutex<CrsState> = std::sync::Mutex::new(CrsState { dir: None, installed: false });

fn crs_state() -> std::sync::MutexGuard<'static, CrsState> {
    CRS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Choose the directory barretenberg reads the reference string from. It
/// must be writable: `srs_init` writes `bn254_g1.dat` there, and barretenberg
/// creates the directory and a `crs.lock` file in it. Changing it is allowed
/// until the first successful `srs_init`; after that, only the same
/// directory is accepted. (Vendored addition; see PATCHES.md.)
pub fn set_crs_dir(dir: impl AsRef<std::path::Path>) -> Result<(), String> {
    let dir = dir.as_ref().to_path_buf();
    let mut state = crs_state();
    match &state.dir {
        Some(current) if state.installed && *current != dir => Err(format!(
            "set_crs_dir failed: barretenberg already reads the reference string from {} in this \
             process and cannot be pointed at {}",
            current.display(),
            dir.display()
        )),
        _ => {
            state.dir = Some(dir);
            Ok(())
        }
    }
}

/// The directory chosen with [`set_crs_dir`], if any.
pub fn crs_dir() -> Option<std::path::PathBuf> {
    crs_state().dir.clone()
}

/// Points in `<crs_dir>/bn254_g1.dat` (0 when no directory is set or the
/// file is missing). Barretenberg reads up to this many.
pub fn srs_points_available() -> u32 {
    match crs_state().dir.as_deref() {
        Some(dir) => file_points(dir),
        None => 0,
    }
}

fn file_points(dir: &std::path::Path) -> u32 {
    let path = dir.join(CRS_G1_FILE);
    let len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if len < CANONICAL_G1_HEAD.len() as u64 || len % G1_POINT_BYTES as u64 != 0 {
        return 0;
    }
    let mut head = [0u8; 128];
    let ok = std::fs::File::open(&path)
        .and_then(|mut f| std::io::Read::read_exact(&mut f, &mut head))
        .is_ok();
    if !ok || head != CANONICAL_G1_HEAD {
        return 0;
    }
    u32::try_from(len / G1_POINT_BYTES as u64).unwrap_or(u32::MAX)
}

/// Make barretenberg prove with this BN254 reference string.
///
/// barretenberg 6.0.0's in-memory loader keeps the FIRST string a process
/// loads (`init_bn254_mem_crs_factory` returns early once a factory exists),
/// so a larger circuit after a smaller one could not prove. This uses its
/// file-backed loader instead, which re-reads `<dir>/bn254_g1.dat` whenever
/// more points are asked for than it last read
/// (`NativeBn254CrsFactory::get_crs`, `srs/factories/native_crs_factory.hpp`).
///
/// `<dir>/bn254_g1.dat` (dir: [`set_crs_dir`]; it must be set) only grows: it
/// is replaced by `g1_data` when it holds fewer than `num_points` points (or
/// is missing or not the canonical string), and otherwise left alone -- a
/// longer prefix of the same reference string serves a smaller circuit. Then
/// barretenberg's factory is installed (first call) and made to hold at least
/// `num_points` points, reading the file now when it holds fewer. Any order
/// of sizes works in one process. Points barretenberg has read stay in
/// memory for the process: after a larger circuit, a smaller one proves from
/// the larger set without reading again.
///
/// Never call barretenberg-rs's `srs_init_srs` in a process that uses this:
/// whichever factory is installed first stays. (Vendored change; see
/// mopro/vendor/noir-rs/PATCHES.md.)
pub fn srs_init(g1_data: &[u8], num_points: u32, g2_data: &[u8]) -> Result<(), String> {
    if num_points == 0 {
        return Err("srs_init failed: 0 points".to_string());
    }
    let expected = num_points as u64 * G1_POINT_BYTES as u64;
    if g1_data.len() as u64 != expected {
        return Err(format!(
            "srs_init failed: {} points need {} bytes of G1, got {}",
            num_points,
            expected,
            g1_data.len()
        ));
    }
    let head = CANONICAL_G1_HEAD.len().min(g1_data.len());
    if g1_data[..head] != CANONICAL_G1_HEAD[..head] {
        return Err("srs_init failed: the G1 points do not start with the canonical BN254 reference string".to_string());
    }
    if g2_data != super::srs::G2 {
        return Err("srs_init failed: the G2 point is not the canonical BN254 one".to_string());
    }

    let mut state = crs_state();
    let dir = state.dir.clone().ok_or_else(|| {
        "srs_init failed: no reference-string directory; call set_crs_dir first".to_string()
    })?;
    if file_points(&dir) < num_points {
        write_g1_file(&dir, g1_data)?;
    }
    let c_dir = std::ffi::CString::new(dir.as_os_str().as_encoded_bytes())
        .map_err(|_| format!("srs_init failed: {} contains a NUL byte", dir.display()))?;
    let mut err = vec![0u8; 64 * 1024];
    let rc = unsafe {
        noir_rs_bb_bn254_file_crs(c_dir.as_ptr(), num_points as usize, err.as_mut_ptr().cast(), err.len())
    };
    // The factory is installed (over `dir`) even when the read below failed.
    state.installed = true;
    if rc != 0 {
        let end = err.iter().position(|&b| b == 0).unwrap_or(err.len());
        return Err(format!(
            "srs_init failed: barretenberg could not load {} points from {}: {}",
            num_points,
            dir.join(CRS_G1_FILE).display(),
            String::from_utf8_lossy(&err[..end])
        ));
    }
    Ok(())
}

/// Replace `<dir>/bn254_g1.dat` with `g1` atomically: written beside it, then
/// renamed, so barretenberg never reads a half-written file.
fn write_g1_file(dir: &std::path::Path, g1: &[u8]) -> Result<(), String> {
    use std::io::Write;
    std::fs::create_dir_all(dir).map_err(|e| format!("srs_init failed: create {}: {e}", dir.display()))?;
    let path = dir.join(CRS_G1_FILE);
    let tmp = dir.join(format!("{CRS_G1_FILE}.{}.tmp", std::process::id()));
    let written = std::fs::File::create(&tmp)
        .and_then(|mut f| {
            f.write_all(g1)?;
            f.sync_all()
        })
        .and_then(|_| std::fs::rename(&tmp, &path));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("srs_init failed: write {}: {e}", path.display()));
    }
    Ok(())
}

// Direct FFI access to barretenberg global memory configuration variables.
// These are file-scope C++ globals in barretenberg/polynomials/backing_memory.cpp.
extern "C" {
    static mut slow_low_memory: bool;
    static mut storage_budget: usize;
}

/// Configure barretenberg's low memory mode.
///
/// When enabled, barretenberg uses file-backed memory for polynomial storage,
/// which significantly reduces RAM usage at the cost of slower proving (~2x).
///
/// # Safety
///
/// Sets global C++ variables via FFI. Must be called before proving/vk operations.
pub fn configure_memory(enabled: bool, max_storage_usage: Option<u64>) {
    if enabled {
        std::env::set_var("BB_SLOW_LOW_MEMORY", "1");
    } else {
        std::env::set_var("BB_SLOW_LOW_MEMORY", "0");
    }
    if let Some(budget) = max_storage_usage {
        std::env::set_var("BB_STORAGE_BUDGET", format!("{}", budget));
    }
    unsafe {
        slow_low_memory = enabled;
        if let Some(budget) = max_storage_usage {
            storage_budget = budget as usize;
        }
    }
}

/// Check if slow low memory mode is currently enabled.
pub fn get_slow_low_memory() -> bool {
    unsafe { slow_low_memory }
}
