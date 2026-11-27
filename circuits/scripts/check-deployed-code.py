#!/usr/bin/env python3
"""Checks that each deployed verifier runs exactly the code this checkout builds.

    scripts/check-deployed-code.py <network> <circuit-dir|all>...
    scripts/check-deployed-code.py giwa-sepolia all

For each circuit it reads deployments/<network>/<circuit id>.json (written by
scripts/deploy-verifier.py; on `anvil` under DEPLOY_OUTPUT_DIR), compiles the
circuit's target/<Name>.sol into a temporary folder, fills the library link
placeholders with the record's library addresses, and compares:

  - the runtime code at the recorded address with that linked artifact, byte
    for byte except the immutable slots the constructor fills;
  - the recorded transaction's input with the linked init code (which pins the
    immutables too), and its receipt's contract address with the record;
  - keccak256 of the runtime code with the record's runtimeCodeHash;
  - each linked library: the code hash on chain, in the record, and of the
    library compiled from this source must all be equal;
  - the source file's sha256 with the record's sourceSha256.

Exit 1 on any difference, a missing record, or an unknown network or circuit.
The RPC URL comes from the network's env file (giwa-sepolia:
GIWA_SEPOLIA_RPC_URL in .env.development) or, on anvil, from ANVIL_RPC_URL;
never from the command line. Needs forge and cast.
"""
import hashlib
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lib'))
import verifier_deploy as vd  # noqa: E402


def check(network, circuit_dir, out, rpc):
    circuit_id, _ = vd.CIRCUITS[circuit_dir]
    path = vd.verifier_record_path(network, circuit_dir)
    record = vd.load_record(path)
    if record is None:
        print(f'{circuit_id}: no record {path}')
        return False
    problems = []
    if record.get('network') != network or record.get('chainId') != vd.NETWORKS[network]['chainId'] \
            or record.get('circuit') != circuit_id:
        problems.append(f'record names network {record.get("network")}, chain {record.get("chainId")}, '
                        f'circuit {record.get("circuit")}')
    sol = vd.sol_path(circuit_dir)
    if record.get('deployedFrom') != sol:
        problems.append(f'record deployedFrom {record.get("deployedFrom")}, table says {sol}')
    sha = hashlib.sha256(open(os.path.join(vd.CIRCUITS_DIR, sol), 'rb').read()).hexdigest()
    if record.get('sourceSha256') != sha:
        problems.append(f'{sol} sha256 {sha} != recorded {record.get("sourceSha256")} (the source changed since)')

    art = vd.artifact(out, circuit_dir, 'HonkVerifier')
    libs = record.get('libraries') or {}
    needed = vd.linked_libraries(art)
    if sorted(libs) != needed:
        print(f'{circuit_id}: the artifact links {needed}, the record names {sorted(libs)}')
        return False
    addresses = {lib: libs[lib]['address'] for lib in needed}
    expected, slots = vd.mask_immutables(art, vd.link(art, 'deployedBytecode', addresses))
    onchain_raw = rpc.code(record['address'])
    if not onchain_raw:
        print(f'{circuit_id}: no code at {record["address"]}')
        return False
    onchain, _ = vd.mask_immutables(art, onchain_raw)
    code_ok = onchain == expected
    if not code_ok:
        problems.append('runtime code differs from the linked artifact')
    runtime_hash = vd.keccak(onchain_raw)
    if runtime_hash != record.get('runtimeCodeHash'):
        problems.append(f'keccak256(runtime) {runtime_hash} != recorded {record.get("runtimeCodeHash")}')
    tx = rpc.transaction(record['txHash'])
    if bytes.fromhex(tx['input'].removeprefix('0x')) != vd.link(art, 'bytecode', addresses):
        problems.append(f'transaction {record["txHash"]} input is not the linked init code')
    receipt = rpc.receipt(record['txHash'], wait_seconds=0)
    if (receipt.get('contractAddress') or '').lower() != record['address'].lower() or receipt.get('status') != '0x1':
        problems.append(f'receipt of {record["txHash"]} names {receipt.get("contractAddress")} '
                        f'status {receipt.get("status")}')

    print(f'{circuit_id} {record["address"]} on {network}: runtime {len(onchain_raw)} bytes, '
          f'{"MATCHES" if code_ok else "DIFFERS FROM"} {sol} (HonkVerifier; {slots} immutable slots not compared); '
          f'keccak256(runtime) {runtime_hash}; tx {record["txHash"]}; bb {record.get("bbVersion")}, '
          f'kproof {record.get("sourceCommit")}{" (modified tree)" if record.get("sourceModified") else ""}')
    for lib in needed:
        entry = libs[lib]
        lib_code = rpc.code(entry['address'])
        onchain_hash = vd.library_code_hash(lib_code) if lib_code else '(no code)'
        lib_art = vd.artifact(out, circuit_dir, lib)
        built = vd.library_code_hash(bytes.fromhex(lib_art['deployedBytecode']['object'].removeprefix('0x')))
        lib_ok = onchain_hash == entry.get('codeHash') == built
        if not lib_ok:
            problems.append(f'{lib} hashes differ')
        print(f'  {lib} {entry["address"]}: code hash {onchain_hash} '
              f'{"= record = build" if lib_ok else f"!= (record {entry.get("codeHash")}, build {built})"}')
    for p in problems:
        print(f'  DIFFERENCE: {p}')
    return not problems


def main():
    if len(sys.argv) < 3:
        vd.fail('usage: scripts/check-deployed-code.py <network> <circuit-dir|all>...')
    network = sys.argv[1]
    vd.network_row(network)
    circuits = vd.expand_circuits(sys.argv[2:])
    url, _ = vd.secrets(network, need_key=False)
    rpc = vd.Rpc(url)
    vd.check_chain(rpc, network)
    work = tempfile.mkdtemp(prefix='kproof-check-')
    try:
        out = vd.compile_sources(circuits, work)
        results = [check(network, c, out, rpc) for c in circuits]
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(f'{sum(results)} of {len(results)} match')
    sys.exit(0 if all(results) else 1)


if __name__ == '__main__':
    main()
