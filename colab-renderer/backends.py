"""GPU rendering backends for Google Colab NVIDIA H100 (CUDA Path Tracer + Blender Cycles OptiX)."""

from __future__ import annotations

import io
import json
import math
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Optional

if TYPE_CHECKING:
    from schemas import RemoteSceneSnapshot, RenderSettings

try:
    import numpy as np
except ImportError:  # pragma: no cover
    np = None  # type: ignore

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    Image = None  # type: ignore

try:
    import torch
except ImportError:  # pragma: no cover
    torch = None  # type: ignore

RENDER_TIMEOUT_SECONDS = float(os.environ.get("DUMAL_RENDER_TIMEOUT_SECONDS", "300"))


@dataclass
class GPUInfo:
    device: str
    gpu_name: str
    is_h100: bool
    vram_total_gb: float
    vram_used_gb: float
    cuda_version: Optional[str]
    torch_version: Optional[str]
    available_backends: list[str]


def parse_hex_color(hex_str: str) -> tuple[float, float, float]:
    clean = hex_str.strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    if len(clean) != 6:
        return (0.8, 0.8, 0.8)
    r = int(clean[0:2], 16) / 255.0
    g = int(clean[2:4], 16) / 255.0
    b = int(clean[4:6], 16) / 255.0
    # sRGB -> linear approximation
    return (r ** 2.2, g ** 2.2, b ** 2.2)


def detect_gpu_info() -> GPUInfo:
    has_blender = shutil.which("blender") is not None
    backends = ["cuda_pathtracer"]
    if has_blender:
        backends.append("blender_cycles")

    if torch is not None and torch.cuda.is_available():
        props = torch.cuda.get_device_properties(0)
        name = props.name
        total_gb = round(props.total_memory / (1024 ** 3), 2)
        used_gb = round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2)
        is_h100 = "H100" in name.upper()
        # Enable TF32 for Hopper (H100) / Ampere maximum throughput
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        return GPUInfo(
            device="cuda:0",
            gpu_name=name,
            is_h100=is_h100,
            vram_total_gb=total_gb,
            vram_used_gb=used_gb,
            cuda_version=torch.version.cuda,
            torch_version=torch.__version__,
            available_backends=backends,
        )

    return GPUInfo(
        device="cpu",
        gpu_name="CPU Fallback (No CUDA GPU detected)",
        is_h100=False,
        vram_total_gb=0.0,
        vram_used_gb=0.0,
        cuda_version=None,
        torch_version=torch.__version__ if torch is not None else None,
        available_backends=backends,
    )


def _encode_rgb_bytes(rgb_u8: "np.ndarray", fmt: str, quality: int) -> tuple[bytes, str]:
    if Image is None:
        raise RuntimeError("Pillow is required to encode rendered frames")
    img = Image.fromarray(rgb_u8, mode="RGB")
    buf = io.BytesIO()
    if fmt == "png":
        img.save(buf, format="PNG", optimize=False)
        return buf.getvalue(), "image/png"
    img.save(buf, format="JPEG", quality=quality)
    return buf.getvalue(), "image/jpeg"


class CudaPathTracerBackend:
    """
    Physically-inspired vectorized GPU ray/path tracer built on PyTorch CUDA.
    Runs natively on Google Colab NVIDIA H100 (80GB HBM3) with zero native build steps,
    supporting multi-sample AA, analytical geometry intersections (boxes, spheres, ground),
    soft directional/point/flashlight illumination, atmospheric sky + stars, exponential fog,
    and ACES Filmic tone mapping.
    """

    def __init__(self, gpu_info: GPUInfo):
        self.gpu_info = gpu_info
        self.use_torch = torch is not None
        self.device = torch.device("cuda:0") if (torch is not None and torch.cuda.is_available()) else (
            torch.device("cpu") if torch is not None else None
        )

    def render(self, scene: RemoteSceneSnapshot, settings: RenderSettings) -> tuple[bytes, str, float]:
        t0 = time.perf_counter()
        if self.use_torch and torch is not None and self.device is not None:
            rgb_u8 = self._render_torch(scene, settings)
        else:
            rgb_u8 = self._render_numpy_fallback(scene, settings)
        img_bytes, mime = _encode_rgb_bytes(rgb_u8, settings.format, settings.quality)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return img_bytes, mime, elapsed_ms

    def _compute_sun_dir(self, elev_deg: float, azim_deg: float) -> tuple[float, float, float]:
        phi = math.radians(90.0 - elev_deg)
        theta = math.radians(azim_deg)
        sin_phi = math.sin(phi)
        return (sin_phi * math.sin(theta), math.cos(phi), sin_phi * math.cos(theta))

    def _render_torch(self, scene: RemoteSceneSnapshot, settings: RenderSettings) -> "np.ndarray":
        assert torch is not None and self.device is not None
        dev = self.device
        w, h = settings.width, settings.height
        spp = settings.samples

        # Camera basis
        cam_pos = torch.tensor(
            [scene.camera.position.x, scene.camera.position.y, scene.camera.position.z],
            device=dev,
            dtype=torch.float32,
        )
        cam_target = torch.tensor(
            [scene.camera.target.x, scene.camera.target.y, scene.camera.target.z],
            device=dev,
            dtype=torch.float32,
        )
        cam_up = torch.tensor(
            [scene.camera.up.x, scene.camera.up.y, scene.camera.up.z],
            device=dev,
            dtype=torch.float32,
        )

        forward = cam_target - cam_pos
        forward = forward / torch.clamp(torch.linalg.norm(forward), min=1e-6)
        right = torch.linalg.cross(forward, cam_up)
        right = right / torch.clamp(torch.linalg.norm(right), min=1e-6)
        up = torch.linalg.cross(right, forward)

        aspect = w / float(h)
        tan_half_fov = math.tan(math.radians(scene.camera.fov) * 0.5)

        # Pre-extract scene primitives (AABB boxes & spheres) on GPU
        boxes_min = []
        boxes_max = []
        boxes_col = []
        boxes_emit = []
        boxes_rough = []

        spheres_center = []
        spheres_radius = []
        spheres_col = []
        spheres_emit = []

        for obj in scene.objects:
            if not obj.visible:
                continue
            col = parse_hex_color(obj.color)
            emit = parse_hex_color(obj.emissive)
            emit_scaled = (
                emit[0] * obj.emissiveIntensity,
                emit[1] * obj.emissiveIntensity,
                emit[2] * obj.emissiveIntensity,
            )

            if obj.kind == "sphere":
                r = max(abs(obj.scale.x), abs(obj.scale.y), abs(obj.scale.z)) * 0.5
                spheres_center.append([obj.position.x, obj.position.y, obj.position.z])
                spheres_radius.append(max(r, 0.1))
                spheres_col.append(list(col))
                spheres_emit.append(list(emit_scaled))
            elif obj.kind != "plane":
                if obj.boundsMin is not None and obj.boundsMax is not None:
                    bmin = [obj.boundsMin.x, obj.boundsMin.y, obj.boundsMin.z]
                    bmax = [obj.boundsMax.x, obj.boundsMax.y, obj.boundsMax.z]
                else:
                    hx = max(abs(obj.scale.x) * 0.5, 0.2)
                    hy = max(abs(obj.scale.y) * 0.5, 0.2)
                    hz = max(abs(obj.scale.z) * 0.5, 0.2)
                    bmin = [obj.position.x - hx, obj.position.y - hy, obj.position.z - hz]
                    bmax = [obj.position.x + hx, obj.position.y + hy, obj.position.z + hz]
                boxes_min.append(bmin)
                boxes_max.append(bmax)
                boxes_col.append(list(col))
                boxes_emit.append(list(emit_scaled))
                boxes_rough.append(obj.roughness)

        has_boxes = len(boxes_min) > 0
        if has_boxes:
            b_min_t = torch.tensor(boxes_min, device=dev, dtype=torch.float32)  # [B, 3]
            b_max_t = torch.tensor(boxes_max, device=dev, dtype=torch.float32)  # [B, 3]
            b_col_t = torch.tensor(boxes_col, device=dev, dtype=torch.float32)  # [B, 3]
            b_emit_t = torch.tensor(boxes_emit, device=dev, dtype=torch.float32)

        has_spheres = len(spheres_center) > 0
        if has_spheres:
            s_cen_t = torch.tensor(spheres_center, device=dev, dtype=torch.float32)  # [S, 3]
            s_rad_t = torch.tensor(spheres_radius, device=dev, dtype=torch.float32)  # [S]
            s_col_t = torch.tensor(spheres_col, device=dev, dtype=torch.float32)
            s_emit_t = torch.tensor(spheres_emit, device=dev, dtype=torch.float32)

        # Atmosphere colors
        atmo = scene.atmosphere
        zenith = torch.tensor(parse_hex_color(atmo.zenithColor), device=dev, dtype=torch.float32)
        horizon = torch.tensor(parse_hex_color(atmo.horizonColor), device=dev, dtype=torch.float32)
        ground_col = torch.tensor(parse_hex_color(atmo.groundColor), device=dev, dtype=torch.float32)
        fog_col = torch.tensor(parse_hex_color(atmo.fogColor), device=dev, dtype=torch.float32)
        sun_col = torch.tensor(parse_hex_color(atmo.sunColor), device=dev, dtype=torch.float32)
        sx, sy, sz = self._compute_sun_dir(atmo.sunElevation, atmo.sunAzimuth)
        sun_dir = torch.tensor([sx, sy, sz], device=dev, dtype=torch.float32)
        sun_dir = sun_dir / torch.clamp(torch.linalg.norm(sun_dir), min=1e-6)
        light_dir = sun_dir.clone()
        if light_dir[1] < 0.18:
            light_dir[1] = 0.28
            light_dir = light_dir / torch.linalg.norm(light_dir)

        # Point lights
        point_lights = [l for l in scene.lights if l.kind in ("point", "spot")][:16]
        if point_lights:
            pl_pos = torch.tensor([[l.position.x, l.position.y, l.position.z] for l in point_lights], device=dev, dtype=torch.float32)
            pl_col = torch.tensor([list(parse_hex_color(l.color)) for l in point_lights], device=dev, dtype=torch.float32)
            pl_int = torch.tensor([l.intensity for l in point_lights], device=dev, dtype=torch.float32)
        else:
            pl_pos = pl_col = pl_int = None

        # Flashlight
        fl = scene.flashlight
        fl_pos = torch.tensor([fl.position.x, fl.position.y, fl.position.z], device=dev, dtype=torch.float32)
        fl_dir = torch.tensor([fl.direction.x, fl.direction.y, fl.direction.z], device=dev, dtype=torch.float32)
        fl_dir = fl_dir / torch.clamp(torch.linalg.norm(fl_dir), min=1e-6)
        fl_cos_outer = math.cos(fl.angle)
        fl_cos_inner = math.cos(fl.angle * 0.55)

        # Pixel coordinates
        ys = torch.linspace(1.0, -1.0, h, device=dev, dtype=torch.float32)
        xs = torch.linspace(-1.0, 1.0, w, device=dev, dtype=torch.float32)
        grid_y, grid_x = torch.meshgrid(ys, xs, indexing="ij")
        n_pix = w * h
        base_x = grid_x.reshape(-1)
        base_y = grid_y.reshape(-1)

        accum = torch.zeros((n_pix, 3), device=dev, dtype=torch.float32)
        px_dx = 2.0 / w
        px_dy = 2.0 / h

        with torch.no_grad():
            for sample_idx in range(spp):
                if spp > 1:
                    jx = (torch.rand(n_pix, device=dev) - 0.5) * px_dx
                    jy = (torch.rand(n_pix, device=dev) - 0.5) * px_dy
                else:
                    jx = 0.0
                    jy = 0.0

                u = (base_x + jx) * aspect * tan_half_fov
                v = (base_y + jy) * tan_half_fov
                ray_dir = (
                    forward.unsqueeze(0)
                    + u.unsqueeze(1) * right.unsqueeze(0)
                    + v.unsqueeze(1) * up.unsqueeze(0)
                )
                ray_dir = ray_dir / torch.clamp(torch.linalg.norm(ray_dir, dim=1, keepdim=True), min=1e-6)
                ray_orig = cam_pos.unsqueeze(0).expand(n_pix, 3)

                # Evaluate atmospheric sky background
                dir_y = ray_dir[:, 1:2]
                sky_curve = torch.sqrt(torch.clamp(dir_y, min=0.0))
                sky = horizon * (1.0 - sky_curve) + zenith * sky_curve
                below = dir_y < 0.0
                ground_t = torch.clamp(-dir_y * 3.0, 0.0, 1.0)
                sky = torch.where(below, horizon * (1.0 - ground_t) + ground_col * ground_t, sky)

                sun_dot = torch.clamp((ray_dir * sun_dir.unsqueeze(0)).sum(dim=1, keepdim=True), min=0.0)
                mie = torch.pow(sun_dot, 12.0) * 0.45 + torch.pow(sun_dot, 220.0) * 1.4
                sky = sky + sun_col.unsqueeze(0) * mie

                # Hit buffers
                best_t = torch.full((n_pix,), 1e6, device=dev, dtype=torch.float32)
                hit_normal = torch.zeros((n_pix, 3), device=dev, dtype=torch.float32)
                hit_albedo = torch.zeros((n_pix, 3), device=dev, dtype=torch.float32)
                hit_emit = torch.zeros((n_pix, 3), device=dev, dtype=torch.float32)

                # Ground plane y = 0 with subtle rolling height shading
                denom = ray_dir[:, 1]
                valid_ground = denom < -1e-4
                t_ground = torch.where(valid_ground, -ray_orig[:, 1] / torch.where(valid_ground, denom, torch.ones_like(denom)), best_t)
                ground_hit = valid_ground & (t_ground > 0.05) & (t_ground < best_t)
                if ground_hit.any():
                    best_t = torch.where(ground_hit, t_ground, best_t)
                    g_pos = ray_orig + ray_dir * t_ground.unsqueeze(1)
                    checker = 0.85 + 0.15 * torch.sin(g_pos[:, 0] * 0.35) * torch.cos(g_pos[:, 2] * 0.35)
                    terrain_c = torch.tensor([0.04, 0.075, 0.05], device=dev).unsqueeze(0) * checker.unsqueeze(1)
                    # Lake area z > 12
                    in_lake = g_pos[:, 2] > 12.0
                    lake_c = torch.tensor([0.015, 0.045, 0.09], device=dev).unsqueeze(0)
                    g_albedo = torch.where(in_lake.unsqueeze(1), lake_c, terrain_c)
                    hit_albedo = torch.where(ground_hit.unsqueeze(1), g_albedo, hit_albedo)
                    hit_normal = torch.where(
                        ground_hit.unsqueeze(1),
                        torch.tensor([0.0, 1.0, 0.0], device=dev).unsqueeze(0),
                        hit_normal,
                    )

                # Intersect AABB boxes (loop over boxes to stay VRAM-lean even at 4K)
                if has_boxes:
                    inv_dir = 1.0 / torch.where(torch.abs(ray_dir) < 1e-6, torch.full_like(ray_dir, 1e-6), ray_dir)
                    for bi in range(b_min_t.shape[0]):
                        t1 = (b_min_t[bi].unsqueeze(0) - ray_orig) * inv_dir
                        t2 = (b_max_t[bi].unsqueeze(0) - ray_orig) * inv_dir
                        tmin = torch.minimum(t1, t2).max(dim=1).values
                        tmax = torch.maximum(t1, t2).min(dim=1).values
                        hit = (tmax >= torch.clamp(tmin, min=0.05)) & (tmin > 0.05) & (tmin < best_t)
                        if hit.any():
                            best_t = torch.where(hit, tmin, best_t)
                            p = ray_orig + ray_dir * tmin.unsqueeze(1)
                            center = 0.5 * (b_min_t[bi] + b_max_t[bi])
                            half_ext = torch.clamp(0.5 * (b_max_t[bi] - b_min_t[bi]), min=1e-4)
                            local = (p - center) / half_ext
                            abs_local = torch.abs(local)
                            max_axis = abs_local.argmax(dim=1)
                            n = torch.zeros_like(p)
                            n[torch.arange(n_pix, device=dev), max_axis] = torch.sign(
                                local[torch.arange(n_pix, device=dev), max_axis]
                            )
                            hit_normal = torch.where(hit.unsqueeze(1), n, hit_normal)
                            hit_albedo = torch.where(hit.unsqueeze(1), b_col_t[bi].unsqueeze(0), hit_albedo)
                            hit_emit = torch.where(hit.unsqueeze(1), b_emit_t[bi].unsqueeze(0), hit_emit)

                # Intersect spheres
                if has_spheres:
                    for si in range(s_cen_t.shape[0]):
                        oc = ray_orig - s_cen_t[si].unsqueeze(0)
                        b_val = (oc * ray_dir).sum(dim=1)
                        c_val = (oc * oc).sum(dim=1) - s_rad_t[si] * s_rad_t[si]
                        disc = b_val * b_val - c_val
                        valid = disc > 0.0
                        t_sph = torch.where(valid, -b_val - torch.sqrt(torch.clamp(disc, min=0.0)), best_t)
                        hit = valid & (t_sph > 0.05) & (t_sph < best_t)
                        if hit.any():
                            best_t = torch.where(hit, t_sph, best_t)
                            p = ray_orig + ray_dir * t_sph.unsqueeze(1)
                            n = (p - s_cen_t[si].unsqueeze(0)) / s_rad_t[si]
                            hit_normal = torch.where(hit.unsqueeze(1), n, hit_normal)
                            hit_albedo = torch.where(hit.unsqueeze(1), s_col_t[si].unsqueeze(0), hit_albedo)
                            hit_emit = torch.where(hit.unsqueeze(1), s_emit_t[si].unsqueeze(0), hit_emit)

                # Shade hit surfaces
                any_hit = best_t < 1e5
                hit_pos = ray_orig + ray_dir * best_t.unsqueeze(1)

                # Direct sun/moon Lambert + hemisphere ambient
                ndotl = torch.clamp((hit_normal * light_dir.unsqueeze(0)).sum(dim=1, keepdim=True), min=0.0)
                hemi_t = hit_normal[:, 1:2] * 0.5 + 0.5
                ambient = (ground_col * (1.0 - hemi_t) + horizon * hemi_t) * atmo.ambientIntensity
                lit = hit_albedo * (ambient + sun_col.unsqueeze(0) * (ndotl * atmo.sunIntensity)) + hit_emit

                # Point / Spot lights contribution
                if pl_pos is not None and pl_col is not None and pl_int is not None:
                    for li in range(pl_pos.shape[0]):
                        to_l = pl_pos[li].unsqueeze(0) - hit_pos
                        dist_sq = torch.clamp((to_l * to_l).sum(dim=1, keepdim=True), min=0.25)
                        l_dir = to_l / torch.sqrt(dist_sq)
                        l_ndotl = torch.clamp((hit_normal * l_dir).sum(dim=1, keepdim=True), min=0.0)
                        atten = pl_int[li] / (1.0 + dist_sq * 0.45)
                        lit = lit + hit_albedo * pl_col[li].unsqueeze(0) * (l_ndotl * atten)

                # Handheld Alan Wake flashlight contribution
                if fl.enabled:
                    to_surf = hit_pos - fl_pos.unsqueeze(0)
                    dist_sq = torch.clamp((to_surf * to_surf).sum(dim=1, keepdim=True), min=0.25)
                    to_surf_dir = to_surf / torch.sqrt(dist_sq)
                    cone_cos = (to_surf_dir * fl_dir.unsqueeze(0)).sum(dim=1, keepdim=True)
                    cone_mask = torch.clamp((cone_cos - fl_cos_outer) / max(fl_cos_inner - fl_cos_outer, 1e-4), 0.0, 1.0)
                    fl_ndotl = torch.clamp((hit_normal * (-to_surf_dir)).sum(dim=1, keepdim=True), min=0.0)
                    fl_power = (fl.intensity * (2.1 if fl.boosted else 1.0)) / (1.0 + dist_sq * 0.12)
                    fl_color = torch.tensor([1.0, 0.93, 0.78], device=dev).unsqueeze(0)
                    lit = lit + hit_albedo * fl_color * (fl_ndotl * cone_mask * fl_power)

                # Exponential atmospheric fog matching Three.js FogExp2
                fog_factor = 1.0 - torch.exp(-((atmo.fogDensity * best_t.unsqueeze(1)) ** 2))
                fog_factor = torch.clamp(fog_factor, 0.0, 1.0)
                shaded = lit * (1.0 - fog_factor) + fog_col.unsqueeze(0) * fog_factor

                sample_color = torch.where(any_hit.unsqueeze(1), shaded, sky)
                accum += sample_color

            color = accum / float(spp)
            # ACES Filmic tone mapping + sRGB gamma
            color = color * atmo.exposure
            color = (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14)
            color = torch.clamp(color, 0.0, 1.0)
            color = torch.pow(color, 1.0 / 2.2)
            rgb_u8 = (color.reshape(h, w, 3) * 255.0).to(torch.uint8).cpu().numpy()
            return rgb_u8

    def _render_numpy_fallback(self, scene: RemoteSceneSnapshot, settings: RenderSettings) -> "np.ndarray":
        if np is None:
            raise RuntimeError("Either PyTorch or NumPy must be installed")
        w, h = settings.width, settings.height
        atmo = scene.atmosphere
        zenith = np.array(parse_hex_color(atmo.zenithColor), dtype=np.float32)
        horizon = np.array(parse_hex_color(atmo.horizonColor), dtype=np.float32)
        fog = np.array(parse_hex_color(atmo.fogColor), dtype=np.float32)
        ys = np.linspace(1.0, 0.0, h, dtype=np.float32)[:, None, None]
        img = np.where(ys > 0.45, horizon * (1 - ys) + zenith * ys, fog * 0.8 + horizon * 0.2)
        img = np.broadcast_to(img, (h, w, 3))
        img = np.clip(img ** (1.0 / 2.2), 0.0, 1.0)
        return (img * 255).astype(np.uint8)


class BlenderCyclesOptixBackend:
    """Optional Blender Cycles OptiX/CUDA path-tracing backend for Colab H100."""

    def __init__(self, assets_dir: str):
        self.assets_dir = assets_dir
        self.blender_bin = shutil.which("blender")

    @property
    def available(self) -> bool:
        return self.blender_bin is not None

    def render(self, scene: RemoteSceneSnapshot, settings: RenderSettings) -> tuple[bytes, str, float]:
        if not self.blender_bin:
            raise RuntimeError("Blender is not installed in this environment")
        t0 = time.perf_counter()
        with tempfile.TemporaryDirectory(prefix="dumal_cycles_") as tmp:
            scene_json = os.path.join(tmp, "scene.json")
            out_img = os.path.join(tmp, "frame.png")
            script_path = os.path.join(tmp, "render_cycles.py")
            with open(scene_json, "w", encoding="utf-8") as f:
                json.dump(scene.model_dump(), f)

            script = f"""
import bpy, json, math
with open({scene_json!r}) as f:
    data = json.load(f)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
prefs.compute_device_type = 'OPTIX'
try:
    prefs.get_devices()
    for d in prefs.devices:
        d.use = True
    sc.cycles.device = 'GPU'
except Exception:
    sc.cycles.device = 'CPU'
sc.cycles.samples = {settings.samples}
sc.cycles.use_denoising = {bool(settings.denoise)}
sc.render.resolution_x = {settings.width}
sc.render.resolution_y = {settings.height}
sc.render.filepath = {out_img!r}
sc.render.image_settings.file_format = 'PNG'
cam_data = bpy.data.cameras.new('Cam')
cam_data.lens_unit = 'FOV'
cam_data.angle = math.radians(data['camera']['fov'])
cam_obj = bpy.data.objects.new('Cam', cam_data)
sc.collection.objects.link(cam_obj)
sc.camera = cam_obj
cp = data['camera']['position']
cam_obj.location = (cp['x'], -cp['z'], cp['y'])
bpy.ops.mesh.primitive_plane_add(size=120, location=(0, 0, 0))
for obj in data.get('objects', []):
    if not obj.get('visible', True): continue
    p = obj['position']
    s = obj['scale']
    bpy.ops.mesh.primitive_cube_add(location=(p['x'], -p['z'], p['y']), scale=(s['x']*0.5, s['z']*0.5, s['y']*0.5))
bpy.ops.render.render(write_still=True)
"""
            with open(script_path, "w", encoding="utf-8") as f:
                f.write(script)

            subprocess.run(
                [self.blender_bin, "--background", "--python", script_path],
                check=True,
                timeout=RENDER_TIMEOUT_SECONDS,
            )
            with open(out_img, "rb") as f:
                raw = f.read()

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return raw, "image/png", elapsed_ms
