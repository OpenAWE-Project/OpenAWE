"""Unit tests for the DuMalEngine Colab H100 Renderer."""

import base64
import json
import time
import unittest

from backends import detect_gpu_info, parse_hex_color


class TestColabRendererHelpers(unittest.TestCase):
    def test_parse_hex_color_linearizes(self) -> None:
        r, g, b = parse_hex_color("#ffffff")
        self.assertAlmostEqual(r, 1.0, places=4)
        self.assertAlmostEqual(g, 1.0, places=4)
        self.assertAlmostEqual(b, 1.0, places=4)

        r0, g0, b0 = parse_hex_color("#000000")
        self.assertEqual((r0, g0, b0), (0.0, 0.0, 0.0))

    def test_detect_gpu_info_returns_valid_backend(self) -> None:
        info = detect_gpu_info()
        self.assertIn("cuda_pathtracer", info.available_backends)
        self.assertIsInstance(info.is_h100, bool)


try:
    from fastapi.testclient import TestClient

    import server
    from server import app

    class TestColabFastAPIServer(unittest.TestCase):
        def setUp(self) -> None:
            self.client = TestClient(app)

        def test_health_endpoint(self) -> None:
            resp = self.client.get("/health")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["status"], "ok")
            self.assertIn("cuda_pathtracer", body["availableBackends"])

        def test_render_endpoint_returns_jpeg(self) -> None:
            payload = {
                "scene": {
                    "objects": [
                        {
                            "id": "box1",
                            "name": "TestBox",
                            "kind": "box",
                            "position": {"x": 0, "y": 1, "z": 0},
                            "scale": {"x": 2, "y": 2, "z": 2},
                            "color": "#ff8844",
                        }
                    ]
                },
                "settings": {"width": 160, "height": 90, "samples": 1, "format": "jpeg"},
            }
            resp = self.client.post("/render", json=payload)
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["width"], 160)
            self.assertEqual(body["height"], 90)
            raw = base64.b64decode(body["imageBase64"])
            self.assertGreater(len(raw), 200)

        def test_health_requires_bearer_token_when_configured(self) -> None:
            original = server.API_TOKEN
            server.API_TOKEN = "secret-token"
            try:
                self.assertEqual(self.client.get("/health").status_code, 401)
                self.assertEqual(
                    self.client.get("/health", headers={"Authorization": "Bearer wrong"}).status_code, 401
                )
                self.assertEqual(
                    self.client.get("/health", headers={"Authorization": "Bearer secret-token"}).status_code, 200
                )
            finally:
                server.API_TOKEN = original

        def test_render_rejects_oversized_bodies_with_413(self) -> None:
            original = server.MAX_BODY_BYTES
            server.MAX_BODY_BYTES = 1024
            try:
                resp = self.client.post("/render", json={"scene": {"extra": {"pad": "x" * 4096}}})
            finally:
                server.MAX_BODY_BYTES = original
            self.assertEqual(resp.status_code, 413)

        def test_render_rejects_too_many_scene_objects_with_422(self) -> None:
            objects = [{"id": str(i), "name": f"box{i}"} for i in range(2001)]
            resp = self.client.post("/render", json={"scene": {"objects": objects}})
            self.assertEqual(resp.status_code, 422)

        def test_render_enforces_wall_clock_timeout(self) -> None:
            original_timeout = server.RENDER_TIMEOUT_SECONDS
            server.RENDER_TIMEOUT_SECONDS = 0.05

            def slow_render(scene, settings):
                time.sleep(0.3)
                return b"", "image/png", 0.0

            server.cuda_backend.render = slow_render
            try:
                resp = self.client.post("/render", json={"scene": {}})
            finally:
                del server.cuda_backend.render
                server.RENDER_TIMEOUT_SECONDS = original_timeout
            self.assertEqual(resp.status_code, 504)
            self.assertIn("timed out", resp.json()["detail"])

        def test_upload_asset_rejects_oversized_files_with_413(self) -> None:
            original = server.MAX_BODY_BYTES
            server.MAX_BODY_BYTES = 1024
            try:
                resp = self.client.post("/upload-asset", files={"file": ("big.glb", b"\x00" * 4096)})
            finally:
                server.MAX_BODY_BYTES = original
            self.assertEqual(resp.status_code, 413)

        def test_websocket_stream_renders_frame(self) -> None:
            with self.client.websocket_connect("/ws/stream") as ws:
                self.assertEqual(json.loads(ws.receive_text())["type"], "hello")
                ws.send_text(
                    json.dumps(
                        {"type": "render", "scene": {}, "settings": {"width": 64, "height": 64, "samples": 1}}
                    )
                )
                msg = json.loads(ws.receive_text())
            self.assertEqual(msg["type"], "frame")
            self.assertEqual(msg["width"], 64)

except ImportError:
    pass


if __name__ == "__main__":
    unittest.main()
