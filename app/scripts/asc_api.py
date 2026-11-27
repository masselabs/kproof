"""Sign a request to App Store Connect and send it.

Copied from the ZKProofport app (proofport-app/scripts/asc_api.py, 2026-10-27);
the same Masse Labs Apple team holds both apps.

Needs ASC_KEY_ID, ASC_ISSUER_ID, and the key itself as EITHER:

    ASC_API_KEY       the .p8 base64-encoded (preferred, the shape CI uses)
    ASC_API_KEY_PATH  a path to the .p8 on disk

A .p8 is downloadable exactly once, so prefer the base64 in the environment
over another copy on disk. The key is written to a temporary file for one
signature and deleted, because `openssl` signs from a file; the standard
library cannot do ES256.
"""
import base64
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

API = 'https://api.appstoreconnect.apple.com'


def _need(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        sys.exit(f'{name} is not set — run `source .env.ios` first')
    return value


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def _der_to_raw(der: bytes) -> bytes:
    """ASN.1 SEQUENCE { INTEGER r, INTEGER s } → the r||s pair ASC expects.

    `openssl dgst -sign` emits DER. Feeding that to the API is rejected as a
    malformed token, with a message that says nothing about the encoding.
    """
    assert der[0] == 0x30, 'not a DER sequence'
    i = 2 if der[1] < 0x80 else 2 + (der[1] & 0x7F)

    def take(pos: int):
        assert der[pos] == 0x02, 'expected an INTEGER'
        length = der[pos + 1]
        value = der[pos + 2:pos + 2 + length]
        return value.lstrip(b'\x00').rjust(32, b'\x00'), pos + 2 + length

    r, i = take(i)
    s, _ = take(i)
    return r + s


def _sign(signing_input: bytes) -> bytes:
    """ES256 over the token, from whichever form of the key is present.

    ASC_API_KEY (base64) wins. It is written to a file with owner-only
    permissions for the length of one call and removed in `finally`, so an
    interrupt does not leave a private key behind in the temp directory.
    """
    encoded = os.environ.get('ASC_API_KEY')
    if encoded:
        handle = None
        try:
            with tempfile.NamedTemporaryFile(suffix='.p8', delete=False) as f:
                handle = f.name
                os.chmod(handle, 0o600)
                f.write(base64.b64decode(encoded))
            return subprocess.run(
                ['openssl', 'dgst', '-sha256', '-sign', handle],
                input=signing_input, capture_output=True, check=True,
            ).stdout
        finally:
            if handle and os.path.exists(handle):
                os.unlink(handle)

    key_path = os.environ.get('ASC_API_KEY_PATH')
    if not key_path:
        sys.exit('Neither ASC_API_KEY nor ASC_API_KEY_PATH is set — '
                 'run `source .env.ios` first')
    if not os.path.exists(key_path):
        # The failure this replaces: openssl answers a signing error that never
        # names the file, so a path left over from another machine reads as a
        # broken key rather than a missing one.
        sys.exit(f'ASC_API_KEY_PATH points at nothing: {key_path}')
    return subprocess.run(
        ['openssl', 'dgst', '-sha256', '-sign', key_path],
        input=signing_input, capture_output=True, check=True,
    ).stdout


def token() -> str:
    key_id, issuer = _need('ASC_KEY_ID'), _need('ASC_ISSUER_ID')
    header = _b64(json.dumps({'alg': 'ES256', 'kid': key_id, 'typ': 'JWT'}).encode())
    payload = _b64(json.dumps({
        'iss': issuer,
        'exp': int(time.time()) + 900,
        'aud': 'appstoreconnect-v1',
    }).encode())
    signing_input = f'{header}.{payload}'.encode()
    return f'{header}.{payload}.{_b64(_der_to_raw(_sign(signing_input)))}'


_TOKEN = None
_TOKEN_AT = 0.0


def request(method: str, path: str, body=None):
    """One call. Answers the parsed body, or {} when the API sends none.

    A failure EXITS with the API's own `detail` text rather than raising, so a
    refusal reads as the reason Apple gave and not as a stack trace.
    """
    global _TOKEN, _TOKEN_AT
    # A token lives 15 minutes (token(): exp = now + 900). testflight.sh waits
    # up to 30 minutes for a build, so one token cached for the whole run
    # expired mid-wait and the wait ended in 401 (2026-11-27, build 12).
    # Signed again once it is 10 minutes old.
    if _TOKEN is None or time.time() - _TOKEN_AT > 600:
        _TOKEN = token()
        _TOKEN_AT = time.time()
    # App Store Connect answers 5xx now and then on plain reads (seen
    # 2026-10-27: 500 on GET /v1/apps, then success seconds later). A 5xx is
    # retried a few times; any other status is the answer.
    attempts = 4
    for attempt in range(1, attempts + 1):
        req = urllib.request.Request(
            API + path,
            data=json.dumps(body).encode() if body is not None else None,
            headers={'Authorization': f'Bearer {_TOKEN}', 'Content-Type': 'application/json'},
            method=method,
        )
        try:
            with urllib.request.urlopen(req) as res:
                raw = res.read()
            return json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as err:
            if err.code >= 500 and attempt < attempts:
                time.sleep(5 * attempt)
                continue
            detail = err.read().decode()
            try:
                errors = json.loads(detail)['errors']
                detail = '\n'.join(f"{e.get('title')}: {e.get('detail')}" for e in errors)
            except Exception:
                pass
            sys.exit(f'{method} {path} → {err.code}\n{detail}')
        except urllib.error.URLError as err:
            # No answer at all (DNS lookup failed, seen 2026-10-28). A read is
            # retried; a write may have landed, so it is reported, not repeated.
            if method == 'GET' and attempt < attempts:
                time.sleep(5 * attempt)
                continue
            sys.exit(f'{method} {path}: {err.reason}')
    sys.exit(f'{method} {path}: no answer after {attempts} attempts')


def get(path: str):
    return request('GET', path)
