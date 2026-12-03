"""FastAPI + WebSocket remote GPU render server for DuMalEngine on Google Colab NVIDIA H100."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from backends import (
    RENDER_TIMEOUT_SECONDS,
    BlenderCyclesOptixBackend,
    CudaPathTracerBackend,
    detect_gpu_info,
)
from schemas import HealthResponse, RemoteSceneSnapshot, RenderRequest, RenderResponse, RenderSettings

API_TOKEN = os.environ.get("DUMAL_API_TOKEN", "").strip()
ASSETS_DIR = Path(os.environ.get("DUMAL_ASSETS_DIR", tempfile.mkdtemp(prefix="dumal_assets_")))
ASSETS_DIR.mkdir(parents=True, exist_ok=True)
MAX_BODY_BYTES = 16 * 1024 * 1024

gpu_info = detect_gpu_info()
cuda_backend = CudaPathTracerBackend(gpu_info)
blender_backend = BlenderCyclesOptixBackend(str(ASSETS_DIR))

app = FastAPI(
    title="DuMalEngine Colab H100 Renderer",
    version="0.1.0",
    description="Remote NVIDIA H100 GPU rendering server for DuMalEngine Three.js & MCP Agents",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class BodySizeLimitMiddleware:
    """Rejects HTTP request bodies larger than MAX_BODY_BYTES with a 413 before they are parsed."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        received = 0

        async def capped_receive() -> Receive:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_BODY_BYTES:
                    raise HTTPException(status_code=413, detail="Request body exceeds the 16 MB limit")
            return message

        await self.app(scope, capped_receive, send)


app.add_middleware(BodySizeLimitMiddleware)


def verify_token(authorization: Optional[str] = Header(default=None)) -> None:
    if not API_TOKEN:
        return
    expected = f"Bearer {API_TOKEN}"
    if authorization != expected:
        raise HTTPException(status_code=401, detail="Invalid or missing Bearer token")


def select_backend(requested: str):
    if requested == "blender_cycles":
        if not blender_backend.available:
            raise HTTPException(status_code=400, detail="blender_cycles backend is not installed on this runtime")
        return "blender_cycles", blender_backend
    return "cuda_pathtracer", cuda_backend


async def run_render(backend, scene: RemoteSceneSnapshot, settings: RenderSettings) -> tuple[bytes, str, float]:
    """Runs the blocking renderer off the event loop with a wall-clock timeout."""
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(backend.render, scene, settings),
            timeout=RENDER_TIMEOUT_SECONDS,
        )
    except (asyncio.TimeoutError, subprocess.TimeoutExpired) as exc:
        raise TimeoutError(f"Render timed out after {RENDER_TIMEOUT_SECONDS:.0f}s") from exc


@app.get("/health", response_model=HealthResponse, dependencies=[Depends(verify_token)])
def health() -> HealthResponse:
    info = detect_gpu_info()
    assets = sorted(p.name for p in ASSETS_DIR.iterdir() if p.is_file())
    return HealthResponse(
        device=info.device,
        gpuName=info.gpu_name,
        isH100=info.is_h100,
        vramTotalGb=info.vram_total_gb,
        vramUsedGb=info.vram_used_gb,
        cudaVersion=info.cuda_version,
        torchVersion=info.torch_version,
        availableBackends=info.available_backends,
        uploadedAssets=assets,
    )


@app.post("/render", response_model=RenderResponse, dependencies=[Depends(verify_token)])
async def render_frame(req: RenderRequest) -> RenderResponse:
    backend_name, backend = select_backend(req.settings.backend)
    try:
        img_bytes, mime, elapsed_ms = await run_render(backend, req.scene, req.settings)
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    return RenderResponse(
        imageBase64=base64.b64encode(img_bytes).decode("ascii"),
        mimeType=mime,
        width=req.settings.width,
        height=req.settings.height,
        samples=req.settings.samples,
        backend=backend_name,
        device=gpu_info.gpu_name,
        renderTimeMs=round(elapsed_ms, 2),
    )


@app.post("/upload-asset", dependencies=[Depends(verify_token)])
async def upload_asset(file: UploadFile = File(...)) -> dict[str, str | int]:
    safe_name = Path(file.filename or "asset.glb").name
    dest = ASSETS_DIR / safe_name
    content = await file.read()
    dest.write_bytes(content)
    return {"assetId": safe_name, "bytes": len(content), "status": "uploaded"}


@app.get("/assets", dependencies=[Depends(verify_token)])
def list_assets() -> dict[str, list[str]]:
    return {"assets": sorted(p.name for p in ASSETS_DIR.iterdir() if p.is_file())}


@app.websocket("/ws/stream")
async def websocket_stream(ws: WebSocket) -> None:
    token = ws.query_params.get("token", "")
    if API_TOKEN and token != API_TOKEN:
        await ws.close(code=4401)
        return

    await ws.accept()
    await ws.send_text(
        json.dumps(
            {
                "type": "hello",
                "gpuName": gpu_info.gpu_name,
                "isH100": gpu_info.is_h100,
                "device": gpu_info.device,
                "backends": gpu_info.available_backends,
            }
        )
    )

    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > MAX_BODY_BYTES:
                await ws.send_text(json.dumps({"type": "error", "message": "Scene exceeds the 16 MB limit"}))
                await ws.close(code=1009)
                return
            payload = json.loads(raw)
            msg_type = payload.get("type", "render")
            if msg_type == "ping":
                await ws.send_text(json.dumps({"type": "pong"}))
                continue

            scene = RemoteSceneSnapshot.model_validate(payload.get("scene", {}))
            settings = RenderSettings.model_validate(payload.get("settings", {}))
            backend_name, backend = select_backend(settings.backend)
            img_bytes, mime, elapsed_ms = await run_render(backend, scene, settings)

            await ws.send_text(
                json.dumps(
                    {
                        "type": "frame",
                        "imageBase64": base64.b64encode(img_bytes).decode("ascii"),
                        "mimeType": mime,
                        "width": settings.width,
                        "height": settings.height,
                        "samples": settings.samples,
                        "backend": backend_name,
                        "device": gpu_info.gpu_name,
                        "renderTimeMs": round(elapsed_ms, 2),
                    }
                )
            )
    except WebSocketDisconnect:
        return
    except Exception as exc:
        await ws.send_text(json.dumps({"type": "error", "message": str(exc)}))
        await ws.close(code=1011)


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8765"))
    uvicorn.run("server:app", host="0.0.0.0", port=port, log_level="info")
