"""Zero-dependency local static server + DeepSeek /api/chat proxy.

Run from the repository root:
    python server.py

Environment variables (or .env in the same directory):
    DEEPSEEK_API_KEY       Optional default DeepSeek API key
    DEEPSEEK_API_BASE      Default upstream base (https://api.deepseek.com)
    DEEPSEEK_MODEL         Default model (deepseek-chat)
    ALLOW_CUSTOM_API_BASE  Allow client X-Api-Base header (default: true)
    HOST                   Bind host (default: 127.0.0.1)
    PORT                   Bind port (default: 8765)
"""

from __future__ import annotations

import ipaddress
import json
import os
import socket
import urllib.error
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any


DEFAULT_API_BASE = "https://api.deepseek.com"
DEFAULT_MODEL = "deepseek-chat"
MAX_BODY_BYTES = 2 * 1024 * 1024  # 2 MB cap on chat payloads


def load_env(env_path: str | Path) -> dict[str, str]:
    """Parse KEY=VALUE pairs from a .env file without external packages."""
    path = Path(env_path)
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key:
            out[key] = val
    return out


def _is_disallowed_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return (
        (not ip.is_global)
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


class _UpstreamRedirectError(Exception):
    pass


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise _UpstreamRedirectError(f"Blocked HTTP {code} redirect from upstream")


_NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def validate_api_base(url: str, allow_custom: bool = True) -> str:
    """Validate a client-supplied X-Api-Base URL against SSRF & plaintext leaks."""
    if not allow_custom:
        raise PermissionError("自定义 API Base URL 已被服务端禁用")

    cleaned = (url or "").strip().rstrip("/")
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise ValueError("自定义 API Base URL 必须使用 https://")
    if parsed.username or parsed.password:
        raise ValueError("API Base URL 不能包含认证凭据")

    host = parsed.hostname.lower().strip(".")
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
        raise ValueError("不允许访问本地或内网地址")

    # Direct IP literal check first
    try:
        if _is_disallowed_ip(host):
            raise ValueError("不允许访问私网或回环 IP 地址")
    except ValueError as err:
        # Distinguish "not an IP literal" from our own rejection error
        if "不允许访问" in str(err):
            raise
        # Resolve hostname and verify every returned IP is globally routable
        try:
            infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise ValueError(f"无法解析自定义 API 域名: {host}") from exc
        if not infos:
            raise ValueError(f"无法解析自定义 API 域名: {host}")
        for info in infos:
            addr = info[4][0]
            if _is_disallowed_ip(addr):
                raise ValueError("自定义 API 域名解析到了不允许的内网地址")

    return cleaned


def _build_completions_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


class PaperCanvasHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".json": "application/json; charset=utf-8",
    }

    def __init__(self, *args: Any, directory: str, app_config: dict[str, Any], **kwargs: Any):
        self.app_config = app_config
        super().__init__(*args, directory=directory, **kwargs)

    def log_message(self, format: str, *args: Any) -> None:
        if not self.app_config.get("quiet", False):
            super().log_message(format, *args)

    def end_headers(self) -> None:
        if self.path.startswith(("/pi05-canvas/", "/api/")):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, status: int, data: dict[str, Any]) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _send_error_json(self, status: int, code: str, message: str) -> None:
        self._send_json(status, {"error": {"code": code, "message": message}})

    def _is_hidden_path(self) -> bool:
        raw_path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        for seg in raw_path.replace("\\", "/").split("/"):
            if seg.startswith(".") and seg not in ("", ".", ".."):
                return True
        return False

    def do_HEAD(self) -> None:
        if self._is_hidden_path():
            self.send_error(404, "Not Found")
            return
        super().do_HEAD()

    def do_GET(self) -> None:
        if self._is_hidden_path():
            self.send_error(404, "Not Found")
            return
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "hasServerKey": bool(self.app_config.get("api_key")),
                    "defaultModel": self.app_config.get("default_model", DEFAULT_MODEL),
                    "allowCustomBase": bool(self.app_config.get("allow_custom_base", True)),
                },
            )
            return
        super().do_GET()

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/chat":
            self._send_error_json(404, "not_found", "Unknown endpoint")
            return
        self._handle_chat()

    def _handle_chat(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_error_json(400, "invalid_content_length", "Invalid Content-Length")
            return
        if length <= 0 or length > MAX_BODY_BYTES:
            self._send_error_json(400, "invalid_payload_size", "请求体为空或超过大小限制")
            return

        raw_body = self.rfile.read(length)
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_error_json(400, "invalid_json", "请求体不是合法 JSON")
            return

        if not isinstance(payload, dict) or not isinstance(payload.get("messages"), list):
            self._send_error_json(400, "invalid_request", "请求体缺少 messages 数组")
            return

        client_key = (self.headers.get("X-Api-Key") or "").strip()
        client_base = (self.headers.get("X-Api-Base") or "").strip()
        server_key = (self.app_config.get("api_key") or "").strip()
        default_base = (self.app_config.get("default_api_base") or DEFAULT_API_BASE).strip()
        allow_custom = bool(self.app_config.get("allow_custom_base", True))

        if client_base:
            if not client_key:
                self._send_error_json(
                    400,
                    "key_required_for_custom_base",
                    "使用自定义 Base URL 时必须同时填写你自己的 API Key",
                )
                return
            try:
                target_base = validate_api_base(client_base, allow_custom=allow_custom)
            except PermissionError as err:
                self._send_error_json(403, "custom_base_disabled", str(err))
                return
            except ValueError as err:
                self._send_error_json(400, "invalid_api_base", str(err))
                return
            api_key = client_key
        else:
            target_base = default_base
            api_key = client_key or server_key

        if not api_key:
            self._send_error_json(
                401,
                "missing_api_key",
                "尚未配置 DeepSeek API Key，请在右上角「设置」中填写或配置 DEEPSEEK_API_KEY",
            )
            return

        upstream_payload: dict[str, Any] = {
            "model": payload.get("model") or self.app_config.get("default_model", DEFAULT_MODEL),
            "messages": payload["messages"],
            "stream": bool(payload.get("stream", False)),
        }
        for opt_key in ("temperature", "max_tokens", "top_p", "response_format"):
            if opt_key in payload and payload[opt_key] is not None:
                upstream_payload[opt_key] = payload[opt_key]

        target_url = _build_completions_url(target_base)
        req_bytes = json.dumps(upstream_payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            target_url,
            data=req_bytes,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
                "Accept": "text/event-stream" if upstream_payload["stream"] else "application/json",
                "User-Agent": "paper-canvas-v2/1.0",
            },
            method="POST",
        )

        try:
            with _NO_REDIRECT_OPENER.open(req, timeout=120) as resp:
                if upstream_payload["stream"]:
                    self.send_response(resp.status)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("X-Accel-Buffering", "no")
                    self.end_headers()
                    while True:
                        line = resp.readline()
                        if not line:
                            break
                        self.wfile.write(line)
                        self.wfile.flush()
                else:
                    data = resp.read()
                    self.send_response(resp.status)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
        except _UpstreamRedirectError:
            self._send_error_json(502, "upstream_redirect_blocked", "安全策略拦截了上游重定向响应")
        except urllib.error.HTTPError as err:
            raw_err = err.read().decode("utf-8", errors="replace")
            msg = raw_err[:400]
            try:
                parsed_err = json.loads(raw_err)
                if isinstance(parsed_err, dict):
                    e_obj = parsed_err.get("error")
                    if isinstance(e_obj, dict) and e_obj.get("message"):
                        msg = str(e_obj["message"])
                    elif isinstance(e_obj, str):
                        msg = e_obj
            except json.JSONDecodeError:
                pass
            code = "upstream_auth_error" if err.code in (401, 403) else (
                "rate_limited" if err.code == 429 else "upstream_error"
            )
            self._send_error_json(err.code, code, msg)
        except urllib.error.URLError as err:
            self._send_error_json(502, "upstream_unreachable", f"无法连接模型服务：{err.reason}")
        except (TimeoutError, socket.timeout):
            self._send_error_json(504, "upstream_timeout", "模型响应超时，请重试")
        except BrokenPipeError:
            pass


def build_config(root_dir: str | Path) -> dict[str, Any]:
    dotenv = load_env(Path(root_dir) / ".env")
    get = lambda k, d="": os.environ.get(k, dotenv.get(k, d))
    return {
        "api_key": get("DEEPSEEK_API_KEY", "").strip(),
        "default_api_base": get("DEEPSEEK_API_BASE", DEFAULT_API_BASE).strip() or DEFAULT_API_BASE,
        "default_model": get("DEEPSEEK_MODEL", DEFAULT_MODEL).strip() or DEFAULT_MODEL,
        "allow_custom_base": get("ALLOW_CUSTOM_API_BASE", "true").strip().lower() not in ("0", "false", "no"),
        "quiet": False,
    }


def create_server(
    host: str,
    port: int,
    root_dir: str | Path,
    config: dict[str, Any] | None = None,
) -> ThreadingHTTPServer:
    cfg = dict(build_config(root_dir) if config is None else config)
    cfg.setdefault("quiet", config is not None)
    handler = partial(PaperCanvasHandler, directory=str(root_dir), app_config=cfg)
    return ThreadingHTTPServer((host, port), handler)


def main() -> None:
    root_dir = Path(__file__).resolve().parent
    dotenv = load_env(root_dir / ".env")
    host = os.environ.get("HOST", dotenv.get("HOST", "127.0.0.1"))
    port = int(os.environ.get("PORT", dotenv.get("PORT", "8765")))
    cfg = build_config(root_dir)
    cfg["quiet"] = False
    srv = create_server(host, port, root_dir, cfg)
    key_state = "已加载服务端 DEEPSEEK_API_KEY" if cfg["api_key"] else "未设置服务端 Key（可在页面设置中填写）"
    print(f"Paper Canvas v2 server running at http://{host}:{port}/pi05-canvas/ ({key_state})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
