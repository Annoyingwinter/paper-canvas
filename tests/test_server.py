import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402


class MockUpstreamHandler(BaseHTTPRequestHandler):
    requests_log = []

    def log_message(self, format, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        payload = json.loads(raw.decode("utf-8"))
        self.__class__.requests_log.append(
            {
                "path": self.path,
                "auth": self.headers.get("Authorization"),
                "payload": payload,
            }
        )
        if payload.get("stream"):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.end_headers()
            chunks = [
                'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
                'data: {"choices":[{"delta":{"content":"世界"}}]}\n\n',
                "data: [DONE]\n\n",
            ]
            for c in chunks:
                self.wfile.write(c.encode("utf-8"))
                self.wfile.flush()
            return

        body = json.dumps(
            {
                "id": "cmpl-test",
                "choices": [{"message": {"role": "assistant", "content": "ok-json"}}],
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def http_json(url, method="GET", headers=None, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = dict(headers or {})
    if data is not None:
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, dict(resp.headers), raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        return e.code, dict(e.headers), raw


class TestServerProxy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.upstream = ThreadingHTTPServer(("127.0.0.1", 0), MockUpstreamHandler)
        cls.upstream_port = cls.upstream.server_address[1]
        cls.upstream_thread = threading.Thread(target=cls.upstream.serve_forever, daemon=True)
        cls.upstream_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.upstream.shutdown()
        cls.upstream.server_close()

    def setUp(self):
        MockUpstreamHandler.requests_log.clear()
        self.tmpdir = tempfile.TemporaryDirectory()
        (Path(self.tmpdir.name) / "hello.txt").write_text("hi-static", encoding="utf-8")
        self.servers = []

    def tearDown(self):
        for s in self.servers:
            s.shutdown()
            s.server_close()
        self.tmpdir.cleanup()

    def start_app(self, **cfg):
        config = {
            "api_key": "",
            "default_api_base": f"http://127.0.0.1:{self.upstream_port}",
            "default_model": "deepseek-chat",
            "allow_custom_base": True,
        }
        config.update(cfg)
        srv = server.create_server("127.0.0.1", 0, self.tmpdir.name, config)
        self.servers.append(srv)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        return f"http://127.0.0.1:{srv.server_address[1]}"

    def test_health_reports_server_key_presence(self):
        base_no_key = self.start_app(api_key="")
        status, _, raw = http_json(f"{base_no_key}/api/health")
        self.assertEqual(status, 200)
        data = json.loads(raw)
        self.assertTrue(data["ok"])
        self.assertFalse(data["hasServerKey"])
        self.assertEqual(data["defaultModel"], "deepseek-chat")

        base_with_key = self.start_app(api_key="sk-server-test")
        status2, _, raw2 = http_json(f"{base_with_key}/api/health")
        self.assertEqual(status2, 200)
        self.assertTrue(json.loads(raw2)["hasServerKey"])

    def test_rejects_client_base_without_client_key(self):
        base = self.start_app(api_key="sk-secret-server-key")
        status, _, raw = http_json(
            f"{base}/api/chat",
            method="POST",
            headers={"X-Api-Base": "https://api.deepseek.com"},
            body={"messages": [{"role": "user", "content": "hi"}]},
        )
        self.assertEqual(status, 400)
        err = json.loads(raw)["error"]
        self.assertEqual(err["code"], "key_required_for_custom_base")
        self.assertEqual(len(MockUpstreamHandler.requests_log), 0)

    def test_rejects_ssrf_and_non_https_bases(self):
        bad_urls = [
            "http://api.deepseek.com",
            "https://127.0.0.1",
            "https://localhost:8080",
            "https://169.254.169.254",
            "https://10.0.0.1",
            "https://[::1]",
            "ftp://api.deepseek.com",
        ]
        for u in bad_urls:
            with self.subTest(url=u):
                with self.assertRaises(ValueError):
                    server.validate_api_base(u, allow_custom=True)

        with self.assertRaises(PermissionError):
            server.validate_api_base("https://api.deepseek.com", allow_custom=False)

    def test_chat_forwards_json_and_sse_stream(self):
        base = self.start_app(api_key="sk-server-123")
        status, _, raw = http_json(
            f"{base}/api/chat",
            method="POST",
            body={"model": "deepseek-chat", "messages": [{"role": "user", "content": "ping"}], "stream": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["choices"][0]["message"]["content"], "ok-json")
        self.assertEqual(MockUpstreamHandler.requests_log[-1]["auth"], "Bearer sk-server-123")
        self.assertEqual(MockUpstreamHandler.requests_log[-1]["path"], "/chat/completions")

        status_s, hdrs_s, raw_s = http_json(
            f"{base}/api/chat",
            method="POST",
            headers={"X-Api-Key": "sk-client-override"},
            body={"messages": [{"role": "user", "content": "hi"}], "stream": True},
        )
        self.assertEqual(status_s, 200)
        self.assertIn("text/event-stream", hdrs_s.get("Content-Type", ""))
        self.assertIn("你好", raw_s)
        self.assertIn("世界", raw_s)
        self.assertIn("data: [DONE]", raw_s)
        self.assertEqual(MockUpstreamHandler.requests_log[-1]["auth"], "Bearer sk-client-override")

    def test_chat_returns_401_when_no_key(self):
        base = self.start_app(api_key="")
        status, _, raw = http_json(
            f"{base}/api/chat",
            method="POST",
            body={"messages": [{"role": "user", "content": "hi"}]},
        )
        self.assertEqual(status, 401)
        self.assertEqual(json.loads(raw)["error"]["code"], "missing_api_key")

    def test_load_env_parses_key_values_and_serves_static(self):
        env_path = Path(self.tmpdir.name) / ".env"
        env_path.write_text(
            '# comment line\n\nDEEPSEEK_API_KEY="sk-from-dotenv"\nALLOW_CUSTOM_API_BASE=false\n',
            encoding="utf-8",
        )
        parsed = server.load_env(env_path)
        self.assertEqual(parsed["DEEPSEEK_API_KEY"], "sk-from-dotenv")
        self.assertEqual(parsed["ALLOW_CUSTOM_API_BASE"], "false")

        base = self.start_app()
        status, _, raw = http_json(f"{base}/hello.txt")
        self.assertEqual(status, 200)
        self.assertEqual(raw, "hi-static")

    def test_blocks_dotfile_env_leak(self):
        env_path = Path(self.tmpdir.name) / ".env"
        env_path.write_text("DEEPSEEK_API_KEY=sk-top-secret\n", encoding="utf-8")
        base = self.start_app(api_key="sk-top-secret")
        for secret_path in ("/.env", "/.env.local", "/sub/.env"):
            with self.subTest(path=secret_path):
                status, _, raw = http_json(f"{base}{secret_path}")
                self.assertIn(status, (403, 404))
                self.assertNotIn("sk-top-secret", raw)

    def test_blocks_non_global_ips_and_upstream_redirects(self):
        # 100.100.100.200 (Alibaba Cloud metadata / CGNAT) has is_global=False
        for bad in ("https://100.100.100.200", "https://[::ffff:127.0.0.1]"):
            with self.subTest(url=bad):
                with self.assertRaises(ValueError):
                    server.validate_api_base(bad, allow_custom=True)

        # Upstream returning 307 redirect must NOT be followed
        class RedirectHandler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                if length:
                    self.rfile.read(length)
                self.send_response(307)
                self.send_header("Location", f"http://127.0.0.1:{TestServerProxy.upstream_port}/chat/completions")
                self.end_headers()

        redir_srv = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        self.servers.append(redir_srv)
        threading.Thread(target=redir_srv.serve_forever, daemon=True).start()
        base = self.start_app(
            api_key="sk-test",
            default_api_base=f"http://127.0.0.1:{redir_srv.server_address[1]}",
        )
        status, _, raw = http_json(
            f"{base}/api/chat",
            method="POST",
            body={"messages": [{"role": "user", "content": "hi"}]},
        )
        self.assertEqual(status, 502)
        self.assertEqual(json.loads(raw)["error"]["code"], "upstream_redirect_blocked")
        self.assertEqual(len(MockUpstreamHandler.requests_log), 0)


if __name__ == "__main__":
    unittest.main()
