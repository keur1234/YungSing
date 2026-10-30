"""FastAPI application.  Run with:  python -m youngsing.main  (see scripts/start.ps1)"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__, api_library, api_party, api_practice, api_studio, api_system, db, storage
from .config import config

log = logging.getLogger("youngsing.api")


def _setup_logging() -> None:
    h = RotatingFileHandler(storage.kind_dir("logs") / "api.log", maxBytes=5_000_000, backupCount=3, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logging.getLogger("youngsing").addHandler(h)
    logging.getLogger("youngsing").setLevel(logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    _setup_logging()
    applied = db.migrate()
    if applied:
        log.info("applied migrations: %s", applied)
    log.info("Young Sing %s API on %s:%s (data=%s)", __version__, config.host, config.port, config.data_dir)
    yield


app = FastAPI(title="Young Sing", version=__version__, lifespan=lifespan, docs_url="/api/docs", redoc_url=None)
app.include_router(api_system.router)
app.include_router(api_library.router)
app.include_router(api_studio.router)
app.include_router(api_party.router)
app.include_router(api_practice.router)


@app.websocket("/ws/party/{rid}")
async def ws_party(ws: WebSocket, rid: str):
    await api_party.ws_endpoint(ws, rid)


@app.exception_handler(HTTPException)
async def http_exc(_req: Request, exc: HTTPException):
    detail = exc.detail
    body = detail if isinstance(detail, dict) else {"message": str(detail)}
    return JSONResponse(body, status_code=exc.status_code)


@app.exception_handler(RequestValidationError)
async def val_exc(_req: Request, exc: RequestValidationError):
    return JSONResponse({"message": "ข้อมูลไม่ถูกต้อง", "errors": exc.errors()[:5]}, status_code=422)


@app.exception_handler(Exception)
async def any_exc(req: Request, exc: Exception):
    log.exception("unhandled error on %s", req.url.path)
    return JSONResponse({"message": f"เกิดข้อผิดพลาดภายใน: {type(exc).__name__}: {exc}"}, status_code=500)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    resp.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    return resp


# ---- built frontend (single-page app) ----
dist = config.frontend_dist
if (dist / "assets").exists():
    app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")


@app.get("/ca.crt", include_in_schema=False)
async def ca_cert():
    """Home CA certificate for phones (install once → no HTTPS warning). Public by design: it is not secret."""
    from fastapi.responses import Response

    from . import tls

    der = tls.ca_der()
    if not der:
        raise HTTPException(404, "ยังไม่ได้เปิด HTTPS (เริ่มโปรแกรมด้วย -Lan)")
    return Response(der, media_type="application/x-x509-ca-cert",
                    headers={"Content-Disposition": 'attachment; filename="YoungSing-Home-CA.crt"'})


@app.get("/{path:path}", include_in_schema=False)
async def spa(path: str):
    if path.startswith(("api/", "ws/")):
        raise HTTPException(404, "not found")
    f = (dist / path).resolve()
    if path and f.is_file() and f.is_relative_to(dist.resolve()):
        return FileResponse(f)
    index = dist / "index.html"
    if index.exists():
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"message": "ยังไม่ได้ build frontend — รัน scripts\\install.ps1 หรือ npm run build ใน frontend/"},
                        status_code=503)


def main() -> None:
    import asyncio

    import uvicorn

    from . import netinfo

    common = dict(host=config.host, log_level="info", proxy_headers=False, ws_ping_interval=20, ws_ping_timeout=20)
    servers = [uvicorn.Server(uvicorn.Config(app, port=config.port, **common))]
    if netinfo.https_active():
        try:
            from . import tls

            certfile, keyfile = tls.ensure_server_cert(netinfo.lan_ips())
            # second listener on the same app; lifespan already runs on the first one
            servers.append(uvicorn.Server(uvicorn.Config(app, port=config.https_port, ssl_certfile=str(certfile),
                                                         ssl_keyfile=str(keyfile), lifespan="off", **common)))
        except Exception as e:  # HTTPS is optional: never block the main server
            log.error("HTTPS listener disabled: %s", e)
            print(f"[!] เปิด HTTPS ไม่สำเร็จ ({e}) — มือถือจะใช้ไมค์ไม่ได้ แต่ส่วนอื่นใช้งานได้ปกติ")

    async def serve_all() -> None:
        await asyncio.gather(*(s.serve() for s in servers))

    asyncio.run(serve_all())


if __name__ == "__main__":
    main()
