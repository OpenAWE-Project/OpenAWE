"""Unit tests for the DuMalEngine Colab H100 Renderer."""

import base64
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

except ImportError:
    pass


if __name__ == "__main__":
    unittest.main()
