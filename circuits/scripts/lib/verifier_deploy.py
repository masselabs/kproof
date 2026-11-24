"""Shared tables and helpers for deploying and checking the KProof verifiers.

Imported by scripts/deploy-verifier.py and scripts/check-deployed-code.py,
and run by scripts/verify-onchain.sh as

    python3 scripts/lib/verifier_deploy.py verifier-target <network> <circuit-dir>

which prints `<chainId> <address>` and the RPC URL on a second line, read
from the deployment record, never typed by hand.

Every lookup here is a table that ends in an error naming the key: a network
or a circuit it does not hold is refused, never mapped to another row.

Records live under <root>/deployments/<network>/:

    <circuit id>.json                          one HonkVerifier per circuit
    libraries/<Lib>/<codeHash>.json            each linked library, by code hash

<root> is the circuits directory, except on `anvil`, where it is
DEPLOY_OUTPUT_DIR so a local run never writes into the repository.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

CIRCUITS_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# network -> chain id, where its secrets come from, and whether the verifier
# source must be committed. Production networks have no row: KProof deploys no
# production verifier, and a name that looks like one is refused by name.
NETWORKS = {
    'anvil': {
        'chainId': 31337,
        # Read from the environment, never from an env file, so a real key or
        # RPC URL can never reach a local check.
        'envFile': None,
        'rpcVar': 'ANVIL_RPC_URL',
        'requireCommitted': False,
    },
    'base-sepolia': {
        'chainId': 84532,
        'envFile': '.env.development',
        'rpcVar': 'BASE_SEPOLIA_RPC_URL',
        'requireCommitted': True,
    },
}
PRODUCTION_NAMES = ('base', 'base-mainnet', 'mainnet', 'ethereum', 'production')

# circuit directory -> canonical id (Nargo.toml `name`) and verifier file stem.
CIRCUITS = {
    'mdl/kr-ownership': ('mdl_kr_ownership', 'MdlKrOwnership'),
    'mdl/kr-age': ('mdl_kr_age', 'MdlKrAge'),
    'mdl/kr-region': ('mdl_kr_region', 'MdlKrRegion'),
}

CODE_HASH_OF = ('keccak256 of the runtime code with its own address zeroed and the CBOR '
                'metadata removed (scripts/lib/verifier-libraries.sh, library_code_hash)')


def fail(message):
    print(f'Error: {message}', file=sys.stderr)
    sys.exit(1)


def network_row(name):
    if name in PRODUCTION_NAMES:
        fail(f"'{name}' is a production network. KProof deploys no production verifier; "
             f"refused. Known: {', '.join(NETWORKS)}.")
    row = NETWORKS.get(name)
    if row is None:
        fail(f"Unknown network '{name}'. Known: {', '.join(NETWORKS)}.")
    return row


def expand_circuits(args):
    """Circuit directories, `all` meaning every row; an unknown one is an error."""
    if not args:
        fail(f"No circuit given. Known: {', '.join(CIRCUITS)}, or all.")
    out = []
    for arg in args:
        names = list(CIRCUITS) if arg == 'all' else [arg.rstrip('/')]
        for d in names:
            if d not in CIRCUITS:
                fail(f"Unknown circuit directory '{arg}'. Known: {', '.join(CIRCUITS)}, or all.")
            if d not in out:
                out.append(d)
    return out


def sol_path(circuit_dir):
    return f'{circuit_dir}/target/{CIRCUITS[circuit_dir][1]}.sol'


def record_root(network):
    if network == 'anvil':
        root = os.environ.get('DEPLOY_OUTPUT_DIR')
        if not root:
            fail('DEPLOY_OUTPUT_DIR must be set for network anvil (the folder its records go to).')
        return os.path.abspath(root)
    return CIRCUITS_DIR


def verifier_record_path(network, circuit_dir):
    return os.path.join(record_root(network), 'deployments', network,
                        f'{CIRCUITS[circuit_dir][0]}.json')


def library_record_path(network, lib, code_hash):
    return os.path.join(record_root(network), 'deployments', network, 'libraries', lib,
                        f'{code_hash}.json')


def read_env_file(path, names):
    """Values of `names` from a KEY=VALUE file, without executing it."""
    if not os.path.isfile(path):
        fail(f'{path} not found. It must define: {", ".join(names)} (see scripts/deploy-verifier.py).')
    found = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            if line.startswith('export '):
                line = line[len('export '):].strip()
            key, sep, value = line.partition('=')
            if sep and key.strip() in names:
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
                    value = value[1:-1]
                found[key.strip()] = value
    missing = [n for n in names if not found.get(n)]
    if missing:
        fail(f'{path} does not set {", ".join(missing)}.')
    return found


def secrets(network, need_key):
    """RPC URL (and deployer key) for a network; a missing one is an error naming it."""
    row = network_row(network)
    names = [row['rpcVar']] + (['PRIVATE_KEY'] if need_key else [])
    if row['envFile'] is None:
        values = {}
        for n in names:
            if not os.environ.get(n):
                fail(f'{n} must be set in the environment for network {network}.')
            values[n] = os.environ[n]
    else:
        values = read_env_file(os.path.join(CIRCUITS_DIR, row['envFile']), names)
    key = values.get('PRIVATE_KEY')
    if need_key:
        body = key[2:] if key.startswith('0x') else key
        if len(body) != 64 or any(c not in '0123456789abcdefABCDEF' for c in body):
            fail(f'PRIVATE_KEY for {network} is not 32 bytes of hex (value not printed).')
        # vm.envUint reads an unprefixed string as decimal.
        key = '0x' + body
    return values[row['rpcVar']], key


class Rpc:
    def __init__(self, url):
        self.url = url

    def call(self, method, params):
        req = urllib.request.Request(
            self.url,
            data=json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}).encode(),
            headers={'content-type': 'application/json', 'user-agent': 'kproof-verifier-deploy/1'},
        )
        with urllib.request.urlopen(req, timeout=60) as res:
            answer = json.load(res)
        if 'error' in answer:
            raise RuntimeError(f'{method}: {json.dumps(answer["error"])}')
        return answer['result']

    def chain_id(self):
        return int(self.call('eth_chainId', []), 16)

    def code(self, address):
        return bytes.fromhex(self.call('eth_getCode', [address, 'latest']).removeprefix('0x'))

    def receipt(self, tx_hash, wait_seconds=120):
        deadline = time.time() + wait_seconds
        while True:
            r = self.call('eth_getTransactionReceipt', [tx_hash])
            if r is not None:
                return r
            if time.time() > deadline:
                fail(f'no receipt for {tx_hash} after {wait_seconds}s')
            time.sleep(2)

    def transaction(self, tx_hash):
        t = self.call('eth_getTransactionByHash', [tx_hash])
        if t is None:
            fail(f'transaction {tx_hash} not found')
        return t


def check_chain(rpc, network):
    want = network_row(network)['chainId']
    got = rpc.chain_id()
    if got != want:
        fail(f'the RPC URL for {network} answers chain id {got}, not {want}. Nothing sent.')
    return want


def keccak(raw):
    return subprocess.run(['cast', 'keccak', '0x' + raw.hex()], capture_output=True, text=True,
                          check=True).stdout.strip()


def library_code_hash(raw):
    """Same normalisation as library_code_hash in scripts/lib/verifier-libraries.sh."""
    if not raw:
        fail('empty code has no library hash')
    if raw[0] == 0x73 and len(raw) > 21:
        raw = raw[:1] + bytes(20) + raw[21:]
    if len(raw) >= 2:
        meta = int.from_bytes(raw[-2:], 'big')
        if meta + 2 <= len(raw) and raw[len(raw) - meta - 2] in (0xa1, 0xa2, 0xa3):
            raw = raw[:len(raw) - meta - 2]
    return keccak(raw)


def compile_sources(circuit_dirs, work):
    """Compiles the verifier sources into a fresh folder (never the shared out/)."""
    out = os.path.join(work, 'out')
    sources = [sol_path(d) for d in circuit_dirs]
    for s in sources:
        if not os.path.isfile(os.path.join(CIRCUITS_DIR, s)):
            fail(f'{s} not found. Build the circuit first: scripts/build.sh {os.path.dirname(os.path.dirname(s))}')
    r = subprocess.run(['forge', 'build', '--root', CIRCUITS_DIR, '--out', out,
                        '--cache-path', os.path.join(work, 'cache'), *sources],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout + r.stderr, file=sys.stderr)
        fail('forge build failed')
    return out


def artifact(out, circuit_dir, contract):
    path = os.path.join(out, os.path.basename(sol_path(circuit_dir)), f'{contract}.json')
    if not os.path.isfile(path):
        fail(f'no artifact {path} after forge build')
    return json.load(open(path))


def linked_libraries(verifier_artifact):
    names = set()
    for section in ('bytecode', 'deployedBytecode'):
        for by_lib in verifier_artifact[section]['linkReferences'].values():
            names.update(by_lib)
    return sorted(names)


def link(verifier_artifact, section, addresses):
    """The section's code with every library placeholder replaced, by position."""
    part = verifier_artifact[section]
    chars = list(part['object'].removeprefix('0x'))
    for by_lib in part['linkReferences'].values():
        for lib, refs in by_lib.items():
            if lib not in addresses:
                fail(f'the verifier links {lib} and no address was given for it')
            addr = addresses[lib].lower().removeprefix('0x')
            for ref in refs:
                start = ref['start'] * 2
                chars[start:start + 40] = list(addr)
    text = ''.join(chars)
    if '__$' in text:
        fail(f'unfilled link placeholder left in {section}')
    return bytes.fromhex(text)


def mask_immutables(verifier_artifact, code):
    code = bytearray(code)
    slots = 0
    for refs in verifier_artifact['deployedBytecode'].get('immutableReferences', {}).values():
        for ref in refs:
            code[ref['start']:ref['start'] + ref['length']] = bytes(ref['length'])
            slots += 1
    return bytes(code), slots


def load_record(path):
    return json.load(open(path)) if os.path.isfile(path) else None


def write_record(path, record):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        json.dump(record, f, indent=2)
        f.write('\n')


def _verifier_target(network, circuit_dir):
    row = network_row(network)
    [circuit_dir] = expand_circuits([circuit_dir])
    path = verifier_record_path(network, circuit_dir)
    record = load_record(path)
    if record is None:
        fail(f'no deployment record {path}. Deploy first: scripts/deploy-verifier.py {network} {circuit_dir}')
    if record.get('chainId') != row['chainId'] or record.get('network') != network:
        fail(f'{path} is for network {record.get("network")} chain {record.get("chainId")}, not {network}')
    url, _ = secrets(network, need_key=False)
    check_chain(Rpc(url), network)
    print(f'{row["chainId"]} {record["address"]}')
    print(url)


def main():
    if len(sys.argv) == 4 and sys.argv[1] == 'verifier-target':
        _verifier_target(sys.argv[2], sys.argv[3])
        return
    fail('usage: verifier_deploy.py verifier-target <network> <circuit-dir>')


if __name__ == '__main__':
    main()
