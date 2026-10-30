from __future__ import annotations

import socket

from .config import config


def lan_ips() -> list[str]:
    ips: set[str] = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent; picks the default-route interface
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip.startswith(("192.168.", "10.")) or (ip.startswith("172.") and 16 <= int(ip.split(".")[1]) <= 31):
                ips.add(ip)
    except OSError:
        pass
    return sorted(i for i in ips if not i.startswith("127."))


def lan_urls() -> list[str]:
    """Only meaningful when the server listens on the LAN (lan_mode)."""
    if config.host in ("127.0.0.1", "localhost"):
        return []
    return [f"http://{ip}:{config.port}" for ip in lan_ips()]


def https_active() -> bool:
    return config.host not in ("127.0.0.1", "localhost") and bool(config.https_enabled)


def https_urls() -> list[str]:
    """HTTPS addresses for phones (needed for the microphone in Practice mode)."""
    if not https_active():
        return []
    return [f"https://{ip}:{config.https_port}" for ip in lan_ips()]
