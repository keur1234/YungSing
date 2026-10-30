"""Remote import adapters, isolated from the upload path.

* DirectUrlImporter: plain http(s) media links, with SSRF protection: every hop (including
  redirects) is resolved and must be a public address; the connection is pinned to the
  checked IP so DNS rebinding cannot swap it afterwards.
* YouTubeImporter: optional yt-dlp based adapter. It only fetches media that yt-dlp can access
  without credentials; it never passes cookies, never bypasses DRM / age / sign-in gates.
  The user must confirm they have the right to use the content. If it fails, the UI tells
  the user why and suggests uploading a file they have the rights to.
"""
from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
from pathlib import Path
from typing import Callable
from urllib.parse import urljoin, urlparse

from ..importer import max_bytes
from ..media import tool
from .base import Canceled

Progress = Callable[[float | None, str], None]


class ImportRefused(Exception):
    """User-facing reason why a remote import cannot proceed."""


def _check_host(host: str, port: int) -> str:
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as e:
        raise ImportRefused(f"หาโดเมน {host} ไม่เจอ") from e
    ips = {i[4][0] for i in infos}
    for ip in ips:
        a = ipaddress.ip_address(ip.split("%")[0])
        if (a.is_private or a.is_loopback or a.is_link_local or a.is_multicast or a.is_reserved
                or a.is_unspecified or (a.version == 6 and a.ipv4_mapped and not a.ipv4_mapped.is_global)):
            raise ImportRefused("URL นี้ชี้ไปยังที่อยู่ภายในเครือข่าย/เครื่องนี้ ซึ่งไม่อนุญาตเพื่อความปลอดภัย")
    return sorted(ips)[0]


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._ip = ip

    def connect(self):
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port, timeout=timeout)
        self._ip = ip

    def connect(self):
        self.sock = socket.create_connection((self._ip, self.port), self.timeout)


def fetch_url(url: str, dst: Path, progress: Progress, canceled: Callable[[], bool]) -> dict:
    limit = max_bytes()
    for _hop in range(6):
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            raise ImportRefused("รองรับเฉพาะลิงก์ http/https")
        if u.username or u.password:
            raise ImportRefused("ไม่รองรับ URL ที่ฝังชื่อผู้ใช้/รหัสผ่าน")
        port = u.port or (443 if u.scheme == "https" else 80)
        if port not in (80, 443, 8080, 8443):
            raise ImportRefused("ไม่อนุญาตพอร์ตนี้")
        ip = _check_host(u.hostname, port)
        Conn = _PinnedHTTPS if u.scheme == "https" else _PinnedHTTP
        con = Conn(u.hostname, ip, port, 30)
        path = (u.path or "/") + (f"?{u.query}" if u.query else "")
        con.request("GET", path, headers={"User-Agent": "YoungSing/0.1", "Accept": "audio/*,video/*,*/*;q=0.5"})
        r = con.getresponse()
        if r.status in (301, 302, 303, 307, 308):
            loc = r.getheader("Location")
            con.close()
            if not loc:
                raise ImportRefused("เซิร์ฟเวอร์ redirect โดยไม่มีปลายทาง")
            url = urljoin(url, loc)  # re-validated on the next loop
            continue
        if r.status != 200:
            raise ImportRefused(f"ดาวน์โหลดไม่ได้ (HTTP {r.status})")
        ctype = (r.getheader("Content-Type") or "").split(";")[0].strip().lower()
        if ctype.startswith("text/html"):
            raise ImportRefused("ลิงก์นี้เป็นหน้าเว็บ ไม่ใช่ไฟล์เสียง/วิดีโอโดยตรง กรุณาใช้ลิงก์ไฟล์ หรืออัปโหลดไฟล์แทน")
        total = int(r.getheader("Content-Length") or 0) or None
        if total and total > limit:
            raise ImportRefused("ไฟล์ใหญ่เกินขนาดที่อนุญาต")
        got = 0
        with open(dst, "wb") as f:
            while True:
                if canceled():
                    raise Canceled()
                chunk = r.read(1 << 18)
                if not chunk:
                    break
                got += len(chunk)
                if got > limit:
                    raise ImportRefused("ไฟล์ใหญ่เกินขนาดที่อนุญาต")
                f.write(chunk)
                progress(got / total if total else None, f"ดาวน์โหลด {got / 1024**2:.1f} MB")
        con.close()
        name = Path(u.path).name or "download"
        return {"final_url": url, "filename": name, "content_type": ctype, "bytes": got}
    raise ImportRefused("redirect หลายชั้นเกินไป")


YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
                 "www.youtu.be"}


def youtube_available() -> tuple[bool, str]:
    try:
        import yt_dlp  # noqa: F401

        return True, ""
    except ImportError:
        return False, "ยังไม่ได้ติดตั้ง yt-dlp (ตัวเสริม) — ติดตั้งด้วย scripts\\install.ps1 -WithYouTube"


def is_youtube(url: str) -> bool:
    try:
        return (urlparse(url).hostname or "").lower() in YOUTUBE_HOSTS
    except ValueError:
        return False


_REASONS = [
    ("drm", "วิดีโอนี้มีการป้องกัน DRM จึงนำเข้าไม่ได้"),
    ("sign in to confirm your age", "วิดีโอนี้จำกัดอายุ ต้องลงชื่อเข้าใช้ ระบบไม่หลบเลี่ยงข้อจำกัดนี้"),
    ("sign in to confirm", "YouTube ขอให้ลงชื่อเข้าใช้/ยืนยันตัวตน ระบบไม่ใช้บัญชีหรือคุกกี้ของผู้ใช้"),
    ("private video", "วิดีโอนี้เป็นแบบส่วนตัว"),
    ("members-only", "วิดีโอนี้สำหรับสมาชิกช่องเท่านั้น"),
    ("not available in your country", "วิดีโอนี้ไม่เปิดให้ใช้ในประเทศของคุณ"),
    ("video unavailable", "ไม่พบวิดีโอหรือถูกลบแล้ว"),
    ("premieres in", "วิดีโอนี้ยังไม่เผยแพร่"),
    ("live event", "ไม่รองรับการถ่ายทอดสด"),
    ("unable to download webpage", "เชื่อมต่อ YouTube ไม่ได้ (ตรวจสอบอินเทอร์เน็ต)"),
    ("http error 403", "YouTube ปฏิเสธการดาวน์โหลด (403)"),
]


def youtube_fetch(url: str, workdir: Path, keep_video: bool, progress: Progress, canceled: Callable[[], bool]) -> dict:
    ok, why = youtube_available()
    if not ok:
        raise ImportRefused(why)
    if not is_youtube(url):
        raise ImportRefused("ไม่ใช่ลิงก์ YouTube")
    import yt_dlp

    def hook(d):
        if canceled():
            raise Canceled()
        if d.get("status") == "downloading":
            tot = d.get("total_bytes") or d.get("total_bytes_estimate")
            got = d.get("downloaded_bytes") or 0
            progress(got / tot if tot else None, f"ดาวน์โหลดจาก YouTube {got / 1024**2:.1f} MB")

    workdir.mkdir(parents=True, exist_ok=True)
    opts = {
        "format": "best[ext=mp4][acodec!=none][vcodec!=none]/best" if keep_video else "bestaudio/best",
        "outtmpl": str(workdir / "media.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "progress_hooks": [hook],
        "max_filesize": max_bytes(),
        "ffmpeg_location": str(Path(tool("ffmpeg")).parent),
        "cookiefile": None,
        "allow_unplayable_formats": False,  # never fetch DRM formats
        "socket_timeout": 30,
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=True)
    except Canceled:
        raise
    except Exception as e:  # yt_dlp.utils.DownloadError and friends
        msg = str(e).lower()
        for key, text in _REASONS:
            if key in msg:
                raise ImportRefused(text + " — แนะนำให้อัปโหลดไฟล์ที่คุณมีสิทธิ์ใช้แทน") from e
        raise ImportRefused(f"นำเข้าจาก YouTube ไม่สำเร็จ: {str(e)[:200]} — แนะนำให้อัปโหลดไฟล์ที่คุณมีสิทธิ์ใช้แทน") from e
    files = [p for p in workdir.iterdir() if p.is_file() and not p.name.endswith(".part")]
    if not files:
        raise ImportRefused("ไม่ได้รับไฟล์จาก YouTube")
    return {"path": files[0], "title": info.get("title") or "", "uploader": info.get("uploader") or "",
            "webpage_url": info.get("webpage_url") or url, "license": info.get("license") or "",
            "duration": info.get("duration"), "id": info.get("id")}
