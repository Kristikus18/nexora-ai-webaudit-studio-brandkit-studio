"""NEXORA local server. Standard library only.

    python server.py                       Ollama and ChatGPT plan
    python server.py --claude-credits 20   also Claude API credits, at most $20 a month
    python server.py --claude-plan         also Claude plan limits (read docs/PROVIDERS.md first)
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import providers as p

ROOT = Path(__file__).resolve().parent
MAX_BODY = 1_000_000
MAX_PROMPT = 400_000
MAX_DISCARD = 20_000_000
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".woff2": "font/woff2"}
FILES = {"/": ROOT / "index.html"}
for folder in ("css", "js", "fonts"):
    FILES.update({f"/{folder}/{f.name}": f for f in (ROOT / folder).glob("*") if f.suffix in TYPES})


class App(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port: int, providers: list):
        self.providers = {x.id: x for x in providers}
        self.runs: dict = {}
        self.lock = threading.Lock()
        super().__init__(("127.0.0.1", port), Handler)

    @property
    def hosts(self):
        return {f"127.0.0.1:{self.server_port}", f"localhost:{self.server_port}"}


class Handler(BaseHTTPRequestHandler):
    server: App
    server_version, sys_version = "NEXORA", ""

    def send(self, code: int, body: bytes, mime: str) -> None:
        self.send_response(code)
        for name, value in (("Content-Type", mime), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
                            ("X-Frame-Options", "DENY"), ("Referrer-Policy", "no-referrer")):
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def reply(self, code: int, data) -> None:
        self.send(code, json.dumps(data).encode(), "application/json")

    def do_GET(self):
        if self.headers.get("Host") not in self.server.hosts:  # DNS rebinding
            return self.reply(403, {"error": "Unknown host"})
        path = self.path.split("?")[0]
        if path == "/api/providers":
            items = list(self.server.providers.values())
            with ThreadPoolExecutor(len(items) or 1) as pool:
                return self.reply(200, list(pool.map(lambda x: x.describe(), items)))
        if path not in FILES:
            return self.reply(404, {"error": "Not found"})
        return self.send(200, FILES[path].read_bytes(), TYPES[FILES[path].suffix])

    do_HEAD = do_GET

    def discard(self, left: int) -> None:
        """Read a refused body, so that the client gets the answer and not a reset connection."""
        self.connection.settimeout(5)
        try:
            while left > 0 and (chunk := self.rfile.read(min(left, 65536))):
                left -= len(chunk)
        except OSError:
            pass

    def do_POST(self):
        if self.headers.get("Host") not in self.server.hosts or self.headers.get("Origin") not in {f"http://{h}" for h in self.server.hosts}:
            return self.reply(403, {"error": "Requests must come from the NEXORA page"})
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            return self.reply(415, {"error": "JSON required"})
        try:
            size = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.reply(411, {"error": "Content-Length required"})
        if not 0 < size <= MAX_BODY:
            self.close_connection = True
            self.discard(min(size, MAX_DISCARD))
            return self.reply(413, {"error": "Request too large"})
        try:
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict) or not re.fullmatch(r"[\w-]{8,64}", str(data.get("runId", ""))):
                raise ValueError
        except ValueError:
            return self.reply(400, {"error": "Invalid request"})
        if self.path == "/api/cancel":
            with self.server.lock:
                event = self.server.runs.get(data["runId"])
            if event:
                event.set()
            return self.reply(200, {"stopped": bool(event)})
        if self.path == "/api/generate":
            return self.generate(data)
        return self.reply(404, {"error": "Not found"})

    def generate(self, data: dict) -> None:
        provider, prompt, model = self.server.providers.get(data.get("provider")), data.get("prompt"), data.get("model") or ""
        if not provider:
            return self.reply(400, {"error": "This connection is not enabled"})
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT:
            return self.reply(400, {"error": "The prompt is empty or too long"})
        # The model name becomes a command-line argument: no leading dash, no spaces.
        if not isinstance(model, str) or (model and not re.fullmatch(r"[A-Za-z0-9][\w.:/@\[\]-]{0,127}", model)):
            return self.reply(400, {"error": "Invalid model name"})
        cancel = threading.Event()
        with self.server.lock:
            if data["runId"] in self.server.runs:
                return self.reply(409, {"error": "This turn is already running"})
            self.server.runs[data["runId"]] = cancel
        try:
            code, answer = 200, provider.generate(prompt, model, cancel)
            if not answer["text"]:
                code, answer = 502, {"error": "The model returned an empty answer"}
        except p.Cancelled as error:
            code, answer = 409, {"error": str(error)}
        except p.ProviderError as error:
            code, answer = 502, {"error": str(error)}
        finally:
            with self.server.lock:
                self.server.runs.pop(data["runId"], None)
        try:
            self.reply(code, answer)
        except (BrokenPipeError, ConnectionResetError):
            pass  # the page was closed

    def log_message(self, *args):  # prompts and paths stay out of the terminal
        pass


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="NEXORA AI local server")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--ollama-context", type=int, default=16384, metavar="TOKENS", help="context window for Ollama models (default 16384)")
    parser.add_argument("--claude-credits", type=float, metavar="USD", help="enable Claude API credits with this monthly limit in US dollars")
    parser.add_argument("--claude-plan", action="store_true", help="enable Claude plan limits through your own Claude Code sign-in; see docs/PROVIDERS.md")
    args = parser.parse_args(argv)
    chosen = [p.Ollama(context=args.ollama_context), p.Codex()]
    if args.claude_credits is not None:
        if not 0 < args.claude_credits <= 10_000:
            parser.error("--claude-credits needs a positive amount")
        chosen.append(p.ClaudeCredits(p.Ledger(Path.home() / ".nexora" / "claude-credits.json", args.claude_credits)))
    if args.claude_plan:
        chosen.append(p.ClaudePlan())
    try:
        app = App(args.port, chosen)
    except OSError as error:
        print(f"Port {args.port} is not available ({error.strerror}). Try --port {args.port + 1}", file=sys.stderr)
        return 1
    print(f"NEXORA AI: http://127.0.0.1:{app.server_port}")
    try:
        app.serve_forever()
    except KeyboardInterrupt:
        for event in list(app.runs.values()):
            event.set()
    return 0


if __name__ == "__main__":
    sys.exit(main())
