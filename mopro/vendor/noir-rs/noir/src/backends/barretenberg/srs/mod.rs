pub mod localsrs;
pub mod netsrs;
use serde::{Deserialize, Serialize};

use crate::backends::barretenberg::api;
use crate::backends::barretenberg::utils::{compute_subgroup_size, get_srs_size};

// G2 is a small fixed group, so we can hardcode it here
pub(crate) const G2: [u8; 128] = [
    1, 24, 196, 213, 184, 55, 188, 194, 188, 137, 181, 179, 152, 181, 151, 78, 159, 89, 68, 7, 59,
    50, 7, 139, 126, 35, 31, 236, 147, 136, 131, 176, 38, 14, 1, 178, 81, 246, 241, 199, 231, 255,
    78, 88, 7, 145, 222, 232, 234, 81, 216, 122, 53, 142, 3, 139, 78, 254, 48, 250, 192, 147, 131,
    193, 34, 254, 189, 163, 192, 192, 99, 42, 86, 71, 91, 66, 20, 229, 97, 94, 17, 230, 221, 63,
    150, 230, 206, 162, 133, 74, 135, 212, 218, 204, 94, 85, 4, 252, 99, 105, 247, 17, 15, 227,
    210, 81, 86, 193, 187, 154, 114, 133, 156, 242, 160, 70, 65, 249, 155, 164, 238, 65, 60, 128,
    218, 106, 95, 228,
];

#[derive(Serialize, Deserialize, PartialEq, Debug)]
pub struct Srs {
    pub g1_data: Vec<u8>,
    pub g2_data: Vec<u8>,
    pub num_points: u32,
}

impl Srs {
    pub fn get(self, num_points: u32) -> Srs {
        match self.num_points.cmp(&num_points) {
            std::cmp::Ordering::Equal => self,
            _ => Srs {
                g1_data: self.g1_data[..=(num_points * 64 - 1) as usize].to_vec(),
                g2_data: self.g2_data,
                num_points,
            },
        }
    }
}

pub fn get_srs(subgroup_size: u32, srs_path: Option<&str>) -> Srs {
    match srs_path {
        Some(path) => {
            if path.ends_with(".dat") {
                // Interpret as a .dat file
                let local_srs = localsrs::LocalSrs::from_dat_file(subgroup_size + 1, srs_path);
                local_srs.to_srs()
            } else {
                // Otherwise interpret as a .local file (i.e. a serialized SRS struct)
                let local_srs = localsrs::LocalSrs::new(subgroup_size + 1, srs_path);
                local_srs.to_srs()
            }
        }
        None => {
            let net_srs = netsrs::NetSrs::new(subgroup_size + 1);
            net_srs.to_srs()
        }
    }
}

/// Initialize barretenberg's SRS sized for the given circuit_size.
///
/// `circuit_size` is interpreted as the final desired subgroup size (no scaling
/// applied). Callers deriving a size from a circuit should use
/// [`setup_srs_from_bytecode`].
pub fn setup_srs(circuit_size: u32, srs_path: Option<&str>) -> Result<u32, String> {
    let subgroup_size = compute_subgroup_size(circuit_size);
    let srs = get_srs(subgroup_size, srs_path);

    api::srs_init(&srs.g1_data, srs.num_points, &srs.g2_data)?;

    Ok(srs.num_points)
}

/// Initialize barretenberg's SRS sized for the circuit in the given bytecode.
///
/// Sized with `utils::get_srs_size`: the dyadic gate count `circuit_stats`
/// reports, and never below `utils::MIN_ZK_SRS_SIZE`. Upstream
/// (v1.0.0-beta.19) multiplied the dyadic size by 8 ("empirically ~8x") while
/// its own `srs_downloader` writes the dyadic size plus one point, so a file
/// that tool wrote panicked on load here, and with no file this downloaded
/// eight times what the prover reads -- yet still too few for a circuit
/// whose dyadic size is below 64. `the_srs_size_plus_one_point_is_enough` holds the sizing
/// against barretenberg 6.0.0 for every test circuit. A size of 0 (the
/// circuit could not be decoded or sized) is an error, not a 1-point SRS.
/// `recursive` is kept for API compatibility and has no effect, as upstream.
/// (Vendored change; see mopro/vendor/noir-rs/PATCHES.md.)
pub fn setup_srs_from_bytecode(
    circuit_bytecode: &str,
    srs_path: Option<&str>,
    recursive: bool,
) -> Result<u32, String> {
    let _ = recursive;
    let circuit_size = get_srs_size(circuit_bytecode);
    if circuit_size == 0 {
        return Err("could not size the circuit for its reference string".to_string());
    }
    setup_srs(circuit_size, srs_path)
}
