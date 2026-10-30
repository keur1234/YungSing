"""HTTPS for the home network, so phone browsers allow the microphone (Practice mode).

Browsers only grant getUserMedia on secure origins (https or localhost). We create a private
"Young Sing Home CA" once (data/certs/ca.*) and a server certificate signed by it for this PC's
LAN IPs + hostname. Phones that install the CA certificate see a normal padlock; without it they
get a warning they can still click through. The CA key never leaves this computer.
"""
from __future__ import annotations

import datetime as dt
import ipaddress
import json
import socket
from pathlib import Path

from .config import config

CA_DAYS = 3650
SERVER_DAYS = 397  # Apple rejects TLS server certs valid > 398 days


def cert_dir() -> Path:
    return config.dir("certs")


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _write_key(key, path: Path) -> None:
    from cryptography.hazmat.primitives import serialization

    path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                       serialization.NoEncryption()))


def _ensure_ca():
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    d = cert_dir()
    kp, cp = d / "ca.key", d / "ca.pem"
    if kp.exists() and cp.exists():
        key = serialization.load_pem_private_key(kp.read_bytes(), None)
        cert = x509.load_pem_x509_certificate(cp.read_bytes())
        if cert.not_valid_after_utc > _now() + dt.timedelta(days=60):
            return key, cert
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, f"Young Sing Home CA ({socket.gethostname()})"),
                      x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Young Sing (local)")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(_now() - dt.timedelta(days=1)).not_valid_after(_now() + dt.timedelta(days=CA_DAYS))
            .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
            .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True, content_commitment=False,
                                         key_encipherment=False, data_encipherment=False, key_agreement=False,
                                         encipher_only=False, decipher_only=False), critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .sign(key, hashes.SHA256()))
    _write_key(key, kp)
    cp.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (d / "server.json").unlink(missing_ok=True)  # force a new server cert under the new CA
    return key, cert


def ensure_server_cert(ips: list[str]) -> tuple[Path, Path]:
    """Return (certfile, keyfile); (re)issue when the LAN IPs change or the cert is near expiry."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    d = cert_dir()
    ca_key, ca_cert = _ensure_ca()
    host = socket.gethostname()
    want = {"ips": sorted(set(ips) | {"127.0.0.1"}), "host": host}
    meta, cf, kf = d / "server.json", d / "server.pem", d / "server.key"
    if meta.exists() and cf.exists() and kf.exists():
        m = json.loads(meta.read_text("utf-8"))
        cert = x509.load_pem_x509_certificate(cf.read_bytes())
        if m.get("ips") == want["ips"] and m.get("host") == host and cert.not_valid_after_utc > _now() + dt.timedelta(days=30):
            return cf, kf
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    sans: list[x509.GeneralName] = [x509.DNSName("localhost"), x509.DNSName(host), x509.DNSName(f"{host}.local")]
    sans += [x509.IPAddress(ipaddress.ip_address(ip)) for ip in want["ips"]]
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, f"Young Sing ({host})")]))
            .issuer_name(ca_cert.subject).public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(_now() - dt.timedelta(days=1)).not_valid_after(_now() + dt.timedelta(days=SERVER_DAYS))
            .add_extension(x509.SubjectAlternativeName(sans), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
            .sign(ca_key, hashes.SHA256()))
    _write_key(key, kf)
    # full chain so clients that trust the CA can verify
    cf.write_bytes(cert.public_bytes(serialization.Encoding.PEM) + ca_cert.public_bytes(serialization.Encoding.PEM))
    meta.write_text(json.dumps(want), "utf-8")
    return cf, kf


def ca_der() -> bytes | None:
    """CA certificate in DER (.crt) — the format Android and iOS install most easily."""
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization

    p = cert_dir() / "ca.pem"
    if not p.exists():
        return None
    return x509.load_pem_x509_certificate(p.read_bytes()).public_bytes(serialization.Encoding.DER)


def ca_fingerprint() -> str | None:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes

    p = cert_dir() / "ca.pem"
    if not p.exists():
        return None
    fp = x509.load_pem_x509_certificate(p.read_bytes()).fingerprint(hashes.SHA256()).hex().upper()
    return ":".join(fp[i:i + 2] for i in range(0, 16, 2)) + "…"
