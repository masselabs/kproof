#!/usr/bin/env python3
"""Deploys the KProof Solidity verifiers (bb 6.0.0 HonkVerifier) and the
libraries they link, and records every deployment.

    scripts/deploy-verifier.py <network> <circuit-dir|all>...
    scripts/deploy-verifier.py giwa-sepolia all
    scripts/deploy-verifier.py giwa-sepolia mdl/kr-age

Run from anywhere; paths are resolved from this file's circuits directory.

Networks (one table, scripts/lib/verifier_deploy.py; any other name is
refused, and a production name such as base or mainnet is refused by name):

  giwa-sepolia  chain 91342. Reads circuits/.env.development (gitignored; it
                is parsed, not executed), which must define:
                    GIWA_SEPOLIA_RPC_URL=<https URL of a GIWA Sepolia node>
                    PRIVATE_KEY=0x<64 hex chars, the deployer key, funded>
                The verifier sources and keys must be committed (the record
                names the commit they come from).
  anvil         chain 31337, a running local node, for testing this script.
                Reads ANVIL_RPC_URL, PRIVATE_KEY and DEPLOY_OUTPUT_DIR from
                the environment (never from an env file); records go under
                DEPLOY_OUTPUT_DIR, never into the repository.
                scripts/test-deploy-verifier.sh runs it end to end.

The key is handed to forge through the environment and read there by
script/DeployBytecode.s.sol: never on a command line (a process listing shows
it) and never printed. The RPC URL is not printed either (it may carry an API
key) and reaches forge as FOUNDRY_ETH_RPC_URL.

What happens, in order. Nothing is sent until every check before step 5 passes.
  1. Each <circuit>/target/<Name>.sol must be byte for byte what the pinned bb
     (toolchain.env, through scripts/lib/toolchain.sh) writes from
     target/vk/vk, so the recorded bb version is a fact, not a label.
  2. The RPC must answer the network's chain id.
  3. The sources are compiled into a temporary folder. Every library the
     HonkVerifier links (bb 6.0.0: ZKTranscriptLib, RelationsLib, read from
     the compiler's link references) gets its normalised code hash
     (scripts/lib/verifier-libraries.sh); all requested circuits must agree.
  4. A library recorded for this network under that hash is reused only if
     the code at its address hashes the same; any other record is refused
     with both hashes named. A missing one is deployed.
  5. Each verifier's init code is linked here (placeholders filled by
     position) and sent by script/DeployBytecode.s.sol. Accepted only when
     the receipt succeeded, the transaction's input is exactly that init code,
     and the runtime code at the address equals the linked artifact (the
     constructor-filled immutable slots aside). Then it is recorded.

Records (read by scripts/verify-onchain.sh and scripts/check-deployed-code.py):
  deployments/<network>/<circuit id>.json
  deployments/<network>/libraries/<Lib>/<codeHash>.json
each with address, transaction hash, block, deployer, code hash, bb and nargo
version and the kproof commit of the source. A verifier record that is
replaced by a new address keeps the old one under "replaces". A verifier
already recorded from the same source and libraries, with that code on chain,
is not sent again, so a rerun after a partial failure only sends what is
missing.

Needs: forge and cast (Foundry 1.4.3), python3, the pinned bb
(scripts/install-toolchain.sh), and the circuits built (scripts/build.sh).
"""
import time
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import shutil

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lib'))
import verifier_deploy as vd  # noqa: E402

CIRCUITS_DIR = vd.CIRCUITS_DIR
fail = vd.fail



CODE_WAIT_TRIES = 12
CODE_WAIT_SECONDS = 5

def toolchain():
    if os.environ.get('BB_ALLOW_VERSION_MISMATCH') == '1':
        fail('BB_ALLOW_VERSION_MISMATCH=1 is set: a deploy record must name the pinned bb. Unset it.')
    r = subprocess.run(
        ['bash', '-c', '. scripts/lib/toolchain.sh && printf "%s\\n%s\\n%s\\n" "$BB_BIN" "$BB_VERSION" "$NARGO_VERSION"'],
        cwd=CIRCUITS_DIR, capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stderr, file=sys.stderr)
        fail('scripts/lib/toolchain.sh could not resolve the pinned toolchain')
    bb_bin, bb_version, nargo_version = r.stdout.split('\n')[:3]
    return bb_bin, bb_version, nargo_version


def git(*args):
    return subprocess.run(['git', '-C', CIRCUITS_DIR, *args], capture_output=True, text=True)


def check_source(circuit_dir, bb_bin, bb_version, require_committed, work):
    circuit_id, _ = vd.CIRCUITS[circuit_dir]
    sol = vd.sol_path(circuit_dir)
    vk = f'{circuit_dir}/target/vk/vk'
    for f in (sol, vk, f'{circuit_dir}/Nargo.toml'):
        if not os.path.isfile(os.path.join(CIRCUITS_DIR, f)):
            fail(f'{f} not found. Build the circuit first: scripts/build.sh {circuit_dir}')
    name = None
    for line in open(os.path.join(CIRCUITS_DIR, circuit_dir, 'Nargo.toml')):
        if line.strip().startswith('name'):
            name = line.split('=', 1)[1].strip().strip('"')
            break
    if name != circuit_id:
        fail(f'{circuit_dir}/Nargo.toml names the package {name!r}; the table says {circuit_id!r}')
    fresh = os.path.join(work, f'{circuit_id}.sol')
    r = subprocess.run([bb_bin, 'write_solidity_verifier', '-k', os.path.join(CIRCUITS_DIR, vk),
                        '-o', fresh, '-t', 'evm'], capture_output=True, text=True)
    if r.returncode != 0 or not os.path.isfile(fresh):
        print(r.stdout + r.stderr, file=sys.stderr)
        fail(f'bb {bb_version} write_solidity_verifier failed on {vk}')
    sol_bytes = open(os.path.join(CIRCUITS_DIR, sol), 'rb').read()
    if open(fresh, 'rb').read() != sol_bytes:
        fail(f'{sol} is not what bb {bb_version} writes from {vk}. Rebuild: scripts/build.sh {circuit_dir}')
    tracked = git('ls-files', '--error-unmatch', '--', sol, vk).returncode == 0
    status = git('status', '--porcelain', '--', sol, vk).stdout.strip()
    modified = not tracked or bool(status)
    if require_committed and modified:
        fail(f'{sol} or {vk} has uncommitted changes (or is untracked). The record names the commit '
             f'the source comes from, so commit it before deploying to this network.\n{status}')
    return {
        'sourceSha256': hashlib.sha256(sol_bytes).hexdigest(),
        'vkHash': '0x' + open(os.path.join(CIRCUITS_DIR, circuit_dir, 'target/vk/vk_hash'), 'rb').read().hex(),
        'sourceModified': modified,
    }


def send_creation(label, init_code, rpc, rpc_url, key, chain_id, work):
    """Sends init_code as one contract creation; returns what the chain says happened."""
    run_dir = tempfile.mkdtemp(dir=work)
    env = dict(os.environ)
    env.update({
        'PRIVATE_KEY': key,
        'DEPLOY_BYTECODE': '0x' + init_code.hex(),
        'FOUNDRY_ETH_RPC_URL': rpc_url,
        # Broadcast and the "sensitive values" file (which holds the RPC URL)
        # go to this run's temporary folder, never into the repository.
        'FOUNDRY_BROADCAST': os.path.join(run_dir, 'broadcast'),
        'FOUNDRY_CACHE_PATH': os.path.join(run_dir, 'cache'),
        'FOUNDRY_OUT': os.path.join(run_dir, 'out'),
    })
    print(f'--- forge: sending {label} ({len(init_code)} bytes of init code)', flush=True)
    # --skip-simulation: the node estimates gas, not forge's local EVM, which
    # under-estimated verifier deploys on a chain with newer code-deposit
    # pricing (ZKProofport, Ethereum Sepolia, 2026-10-23).
    status = subprocess.run(['forge', 'script', 'script/DeployBytecode.s.sol', '--broadcast',
                             '--skip-simulation'], cwd=CIRCUITS_DIR, env=env).returncode
    broadcast = os.path.join(run_dir, 'broadcast', 'DeployBytecode.s.sol', str(chain_id), 'run-latest.json')
    if not os.path.isfile(broadcast):
        fail(f'{label}: forge exited {status} and wrote no broadcast; nothing was sent, nothing recorded')
    creates = [t for t in json.load(open(broadcast))['transactions'] if t.get('transactionType') == 'CREATE']
    if len(creates) != 1 or not creates[0].get('hash'):
        fail(f'{label}: expected one CREATE with a hash in {broadcast}, found {len(creates)} (forge exited {status})')
    tx_hash = creates[0]['hash']
    receipt = rpc.receipt(tx_hash)
    address = receipt.get('contractAddress')
    if receipt.get('status') != '0x1' or not address:
        fail(f'{label}: transaction {tx_hash} failed on chain (status {receipt.get("status")}, '
             f'gas used {int(receipt.get("gasUsed", "0x0"), 16)}); nothing recorded')
    sent = bytes.fromhex(rpc.transaction(tx_hash)['input'].removeprefix('0x'))
    if sent != init_code:
        fail(f'{label}: transaction {tx_hash} carried other init code than the one built here; not recorded')
    # The receipt can come from one RPC node and the code read from another
    # that has not caught up yet (giwa-sepolia, 2026-12-10: no code right after
    # a successful receipt, 17,742 bytes a minute later). Wait, then decide.
    code = rpc.code(address)
    for _ in range(CODE_WAIT_TRIES):
        if code:
            break
        time.sleep(CODE_WAIT_SECONDS)
        code = rpc.code(address)
    if not code:
        fail(f'{label}: no code at {address} after {tx_hash} '
             f'({CODE_WAIT_TRIES * CODE_WAIT_SECONDS}s); not recorded')
    if status != 0:
        print(f'Warning: forge exited {status}, but {tx_hash} created {address} as intended.', file=sys.stderr)
    return {
        'address': address,
        'txHash': tx_hash,
        'blockNumber': int(receipt['blockNumber'], 16),
        'deployer': receipt['from'],
    }, code


def main():
    if len(sys.argv) < 3:
        fail('usage: scripts/deploy-verifier.py <network> <circuit-dir|all>...  (see the header)')
    network = sys.argv[1]
    row = vd.network_row(network)
    circuits = vd.expand_circuits(sys.argv[2:])
    chain_id = row['chainId']
    vd.record_root(network)

    work = tempfile.mkdtemp(prefix='kproof-deploy-')
    try:
        bb_bin, bb_version, nargo_version = toolchain()
        commit = git('rev-parse', 'HEAD').stdout.strip()
        if not commit:
            fail('cannot read the kproof commit (git rev-parse HEAD)')
        sources = {c: check_source(c, bb_bin, bb_version, row['requireCommitted'], work) for c in circuits}
        print(f'Sources: {", ".join(vd.sol_path(c) for c in circuits)} -- each identical to bb {bb_version} '
              f'output for its vk; kproof commit {commit}'
              f'{" (working tree differs: recorded as sourceModified)" if any(s["sourceModified"] for s in sources.values()) else ""}')

        rpc_url, key = vd.secrets(network, need_key=True)
        rpc = vd.Rpc(rpc_url)
        vd.check_chain(rpc, network)
        print(f'Network: {network} (chain {chain_id})')

        out = vd.compile_sources(circuits, work)
        verifier_art = {c: vd.artifact(out, c, 'HonkVerifier') for c in circuits}

        # Library hashes, and agreement between the requested circuits.
        lib_hash, lib_source = {}, {}
        for c in circuits:
            for lib in vd.linked_libraries(verifier_art[c]):
                lib_art = vd.artifact(out, c, lib)
                h = vd.library_code_hash(bytes.fromhex(lib_art['deployedBytecode']['object'].removeprefix('0x')))
                if lib in lib_hash and lib_hash[lib] != h:
                    fail(f'{lib} hashes to {lib_hash[lib]} in {vd.sol_path(lib_source[lib])} but {h} in '
                         f'{vd.sol_path(c)}: sources from different bb. Rebuild them with scripts/build.sh.')
                lib_hash.setdefault(lib, h)
                lib_source.setdefault(lib, c)

        # Pass 1, nothing sent: every recorded library is checked on chain.
        lib_addr, to_deploy = {}, []
        for lib, h in sorted(lib_hash.items()):
            path = vd.library_record_path(network, lib, h)
            rec = vd.load_record(path)
            if rec is None:
                print(f'  {lib}: no record for code hash {h} on {network}; will deploy it')
                to_deploy.append(lib)
                continue
            if rec.get('codeHash') != h or rec.get('chainId') != chain_id:
                fail(f'{path} is filed under code hash {h} on chain {chain_id} but says codeHash '
                     f'{rec.get("codeHash")!r}, chain {rec.get("chainId")!r}. Not linking {rec.get("address")}.')
            code = rpc.code(rec['address'])
            if not code:
                fail(f'no code at {rec["address"]} (recorded in {path}). The verifiers need {lib} with code hash {h}. '
                     f'Not linking it.')
            got = vd.library_code_hash(code)
            if got != h:
                fail(f'{lib} at {rec["address"]} (recorded in {path}) has code hash {got}, but the verifiers need '
                     f'code hash {h}: a library of another source. Not linking it; remove the record if it is wrong.')
            print(f'  {lib}: reusing {rec["address"]} (code hash {h})')
            lib_addr[lib] = rec['address']

        common = {
            'network': network,
            'chainId': chain_id,
            'bbVersion': bb_version,
            'nargoVersion': nargo_version,
            'sourceCommit': commit,
        }

        # Pass 2: libraries.
        for lib in to_deploy:
            src = lib_source[lib]
            lib_art = vd.artifact(out, src, lib)
            init = vd.link(lib_art, 'bytecode', {})
            sent, code = send_creation(lib, init, rpc, rpc_url, key, chain_id, work)
            got = vd.library_code_hash(code)
            if got != lib_hash[lib]:
                fail(f'{lib} deployed at {sent["address"]} hashes to {got}, expected {lib_hash[lib]}; not recorded')
            path = vd.library_record_path(network, lib, lib_hash[lib])
            vd.write_record(path, {
                'contract': lib,
                **sent,
                **common,
                'codeHash': lib_hash[lib],
                'codeHashOf': vd.CODE_HASH_OF,
                'deployedFrom': vd.sol_path(src),
                'sourceModified': sources[src]['sourceModified'],
            })
            print(f'  {lib}: deployed {sent["address"]} in {sent["txHash"]}, recorded in {path}')
            lib_addr[lib] = sent['address']

        # Pass 3: verifiers.
        results = []
        for c in circuits:
            circuit_id, _ = vd.CIRCUITS[c]
            art = verifier_art[c]
            libs = {lib: lib_addr[lib] for lib in vd.linked_libraries(art)}
            expected_runtime, slots = vd.mask_immutables(art, vd.link(art, 'deployedBytecode', libs))
            path = vd.verifier_record_path(network, c)
            old = vd.load_record(path)
            if old and old.get('sourceSha256') == sources[c]['sourceSha256'] and \
                    {k: v['address'].lower() for k, v in old.get('libraries', {}).items()} == \
                    {k: v.lower() for k, v in libs.items()}:
                onchain = rpc.code(old['address'])
                if onchain and vd.mask_immutables(art, onchain)[0] == expected_runtime:
                    print(f'{circuit_id}: already deployed at {old["address"]} from this source and these '
                          f'libraries ({path}); not sent again')
                    results.append((circuit_id, old['address'], 'already deployed'))
                    continue
            init = vd.link(art, 'bytecode', libs)
            sent, code = send_creation(f'{circuit_id} HonkVerifier', init, rpc, rpc_url, key, chain_id, work)
            if vd.mask_immutables(art, code)[0] != expected_runtime:
                fail(f'{circuit_id}: runtime code at {sent["address"]} differs from the linked artifact '
                     f'({slots} immutable slots aside); not recorded')
            record = {
                'circuit': circuit_id,
                'contract': 'HonkVerifier',
                **sent,
                **common,
                'runtimeCodeHash': vd.keccak(code),
                'libraries': {lib: {'address': a, 'codeHash': lib_hash[lib]} for lib, a in sorted(libs.items())},
                'deployedFrom': vd.sol_path(c),
                **sources[c],
            }
            if old and old.get('address', '').lower() != sent['address'].lower():
                old.pop('replaces', None)
                record['replaces'] = old
            vd.write_record(path, record)
            print(f'{circuit_id}: deployed {sent["address"]} in {sent["txHash"]} (block {sent["blockNumber"]}), '
                  f'{len(code)} bytes runtime, recorded in {path}')
            results.append((circuit_id, sent['address'], 'deployed'))

        print('')
        print(f'Done on {network} (chain {chain_id}):')
        for lib, a in sorted(lib_addr.items()):
            print(f'  {lib:<17} {a}  code hash {lib_hash[lib]}')
        for circuit_id, a, what in results:
            print(f'  {circuit_id:<17} {a}  {what}')
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    main()
