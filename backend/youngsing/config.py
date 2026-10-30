"""Configuration loading.

Order: built-in defaults <- config.toml (project root) <- environment variables (YS_*).
config.example.toml documents every key. No secrets are shipped; the admin PIN is
generated on first start and stored in data/secrets.json if not configured.
"""
from __future__ import annotations

import json
import os
import secrets
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


@dataclass
class Config:
    host: str = "127.0.0.1"
    port: int = 8765
    https_port: int = 8443  # LAN mode: second, HTTPS listener so phones can use the microphone
    https_enabled: bool = True
    lan_mode: bool = False
    trust_localhost_admin: bool = True
    data_dir: Path = ROOT / "data"
    max_upload_mb: int = 2048
    min_free_gb: float = 2.0
    admin_pin: str = ""
    device: str = "auto"  # auto | cuda | cpu
    separation_model_fast: str = "htdemucs"
    separation_model_quality: str = "htdemucs_ft"
    whisper_model_gpu: str = "large-v3-turbo"
    whisper_model_cpu: str = "small"
    youtube_enabled: bool = True
    ffmpeg_path: str = ""
    ffprobe_path: str = ""
    frontend_dist: Path = ROOT / "frontend" / "dist"
    extra: dict = field(default_factory=dict)

    @property
    def db_path(self) -> Path:
        return self.data_dir / "db" / "youngsing.db"

    def dir(self, name: str) -> Path:
        p = self.data_dir / name
        p.mkdir(parents=True, exist_ok=True)
        return p


def _load() -> Config:
    cfg = Config()
    path = Path(os.environ.get("YS_CONFIG", ROOT / "config.toml"))
    raw: dict = {}
    if path.exists():
        with open(path, "rb") as f:
            raw = tomllib.load(f)
    flat: dict = {}
    for section in raw.values() if isinstance(raw, dict) else []:
        if isinstance(section, dict):
            flat.update(section)
    for k, v in flat.items():
        if hasattr(cfg, k):
            cur = getattr(cfg, k)
            if isinstance(cur, Path):
                v = Path(v)
                if not v.is_absolute():
                    v = ROOT / v
            setattr(cfg, k, v)
        else:
            cfg.extra[k] = v
    env_map = {"YS_HOST": "host", "YS_PORT": "port", "YS_DATA_DIR": "data_dir", "YS_DEVICE": "device",
               "YS_LAN": "lan_mode", "YS_HTTPS_PORT": "https_port"}
    for env, key in env_map.items():
        if env in os.environ:
            val: object = os.environ[env]
            if key in ("port", "https_port"):
                val = int(val)  # type: ignore[arg-type]
            elif key == "data_dir":
                val = Path(val)  # type: ignore[arg-type]
            elif key == "lan_mode":
                val = str(val).lower() in ("1", "true", "yes")
            setattr(cfg, key, val)
    if cfg.lan_mode and cfg.host == "127.0.0.1":
        cfg.host = "0.0.0.0"
    cfg.data_dir.mkdir(parents=True, exist_ok=True)
    if not cfg.admin_pin:
        sec = cfg.data_dir / "secrets.json"
        data = json.loads(sec.read_text("utf-8")) if sec.exists() else {}
        if not data.get("admin_pin"):
            data["admin_pin"] = f"{secrets.randbelow(10**6):06d}"
            sec.write_text(json.dumps(data), "utf-8")
        cfg.admin_pin = data["admin_pin"]
    return cfg


config = _load()
