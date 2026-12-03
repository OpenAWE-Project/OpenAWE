"""Pydantic schemas shared between DuMalEngine Three.js, MCP Server, and Colab H100 Renderer."""

from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class Vec3(BaseModel):
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0


class CameraState(BaseModel):
    position: Vec3 = Field(default_factory=lambda: Vec3(x=12.0, y=6.5, z=16.0))
    target: Vec3 = Field(default_factory=lambda: Vec3(x=0.5, y=2.2, z=-1.5))
    up: Vec3 = Field(default_factory=lambda: Vec3(x=0.0, y=1.0, z=0.0))
    fov: float = 60.0
    near: float = 0.1
    far: float = 450.0


class AtmosphereState(BaseModel):
    presetId: str = "bright_falls_dusk"
    sunElevation: float = 6.0
    sunAzimuth: float = 225.0
    zenithColor: str = "#0b162a"
    horizonColor: str = "#364d68"
    groundColor: str = "#0c131d"
    fogColor: str = "#1b2b3d"
    fogDensity: float = 0.018
    sunColor: str = "#ffaa6b"
    sunIntensity: float = 1.65
    ambientIntensity: float = 0.55
    cloudiness: float = 0.55
    starIntensity: float = 0.45
    exposure: float = 1.12


class FlashlightState(BaseModel):
    enabled: bool = True
    boosted: bool = False
    position: Vec3 = Field(default_factory=lambda: Vec3(x=12.0, y=6.3, z=16.0))
    direction: Vec3 = Field(default_factory=lambda: Vec3(x=-0.5, y=-0.2, z=-0.8))
    intensity: float = 42.0
    angle: float = 0.58


class RemoteSceneObject(BaseModel):
    id: str
    name: str
    kind: Literal["box", "sphere", "cylinder", "cone", "plane", "mesh"] = "box"
    position: Vec3 = Field(default_factory=Vec3)
    rotation: Vec3 = Field(default_factory=Vec3)
    scale: Vec3 = Field(default_factory=lambda: Vec3(x=1.0, y=1.0, z=1.0))
    boundsMin: Optional[Vec3] = None
    boundsMax: Optional[Vec3] = None
    color: str = "#cbd5e1"
    emissive: str = "#000000"
    emissiveIntensity: float = 0.0
    roughness: float = 0.7
    metalness: float = 0.1
    assetId: Optional[str] = None
    visible: bool = True


class RemoteSceneLight(BaseModel):
    name: str
    kind: Literal["point", "spot", "directional"] = "point"
    position: Vec3 = Field(default_factory=Vec3)
    direction: Optional[Vec3] = None
    color: str = "#ffd580"
    intensity: float = 15.0
    distance: float = 30.0
    angle: float = 0.6


class RemoteSceneSnapshot(BaseModel):
    engine: str = "DuMalEngine"
    version: str = "0.1.0"
    timestamp: float = 0.0
    camera: CameraState = Field(default_factory=CameraState)
    atmosphere: AtmosphereState = Field(default_factory=AtmosphereState)
    flashlight: FlashlightState = Field(default_factory=FlashlightState)
    objects: list[RemoteSceneObject] = Field(default_factory=list, max_length=2000)
    lights: list[RemoteSceneLight] = Field(default_factory=list, max_length=2000)
    extra: dict[str, Any] = Field(default_factory=dict)


class RenderSettings(BaseModel):
    width: int = Field(default=960, ge=64, le=3840)
    height: int = Field(default=540, ge=64, le=2160)
    samples: int = Field(default=4, ge=1, le=256)
    maxBounces: int = Field(default=2, ge=1, le=8)
    backend: Literal["auto", "cuda_pathtracer", "blender_cycles"] = "auto"
    format: Literal["jpeg", "png"] = "jpeg"
    quality: int = Field(default=88, ge=20, le=100)
    denoise: bool = True


class RenderRequest(BaseModel):
    scene: RemoteSceneSnapshot
    settings: RenderSettings = Field(default_factory=RenderSettings)


class RenderResponse(BaseModel):
    imageBase64: str
    mimeType: str
    width: int
    height: int
    samples: int
    backend: str
    device: str
    renderTimeMs: float


class HealthResponse(BaseModel):
    status: str = "ok"
    engine: str = "DuMalEngine Colab H100 Renderer"
    version: str = "0.1.0"
    device: str
    gpuName: str
    isH100: bool
    vramTotalGb: float
    vramUsedGb: float
    cudaVersion: Optional[str]
    torchVersion: Optional[str]
    availableBackends: list[str]
    uploadedAssets: list[str]
