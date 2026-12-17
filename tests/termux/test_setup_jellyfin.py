#!/usr/bin/env python3
"""Regression test for Jellyfin's plain-text health response."""
from __future__ import annotations

import importlib.util
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread


ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("setup_jellyfin", ROOT / "scripts/setup-jellyfin.py")
assert spec and spec.loader
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 - BaseHTTPRequestHandler API
        if self.path == "/health":
            body = b"Healthy"
            content_type = "text/plain"
        elif self.path == "/missing":
            body = b"Not Found"
            content_type = "text/plain"
            self.send_response(404)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        elif self.path == "/unavailable":
            body = b"temporarily unavailable"
            content_type = "text/plain"
            self.send_response(503)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        else:
            body = json.dumps({"ServerName": "Cinematic"}).encode()
            content_type = "application/json"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
thread = Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    client = module.Jellyfin(f"http://127.0.0.1:{server.server_port}")
    assert client.request("GET", "/health") == (200, "Healthy")
    assert client.request("GET", "/startup") == (200, {"ServerName": "Cinematic"})
    assert client.request("GET", "/unavailable") == (503, "temporarily unavailable")
    assert client.request("GET", "/missing") == (404, "Not Found")

    class StartupSequence:
        def __init__(self, responses):
            self.responses = iter(responses)
            self.paths = []

        def request(self, _method, path):
            self.paths.append(path)
            return next(self.responses)

    assert module.startup_configuration(
        StartupSequence([(404, "Not Found"), (404, "Not Found"), (200, {"ServerName": "Cinematic"})]),
        delay=0,
    ) == (200, {"ServerName": "Cinematic"})
    assert module.startup_configuration(
        StartupSequence([(404, "Not Found")] * 5), delay=0
    ) == (404, "Not Found")
    startup = StartupSequence([
        (200, {"Name": "device"}),
        (404, "Not Found"),
        (200, {"ServerName": "Cinematic"}),
    ])
    assert module.wait_startup(startup, delay=0) == (200, {"ServerName": "Cinematic"})
    assert startup.paths == ["/Startup/User", "/Startup/Configuration", "/Startup/Configuration"]
finally:
    server.shutdown()
    server.server_close()
    thread.join()

print("Jellyfin response parsing tests: passed")
