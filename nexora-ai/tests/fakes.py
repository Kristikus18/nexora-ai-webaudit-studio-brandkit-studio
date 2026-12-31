"""Stand-ins for Ollama, Codex CLI and Claude Code. They cost nothing and record how they were called."""
import json
import os
import stat
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CLI = r'''#!{python}
import json, os, sys, time
name, args = {name!r}, sys.argv[1:]
state = json.load(open({state!r}))
def log(prompt):
    with open({log!r}, "a") as f:
        f.write(json.dumps({{"name": name, "args": args, "prompt": prompt, "cwd": os.listdir("."), "pid": os.getpid(),
            "env": {{k: v for k, v in os.environ.items() if k.startswith(("ANTHROPIC", "OPENAI", "CODEX", "CLAUDE"))}}}}) + "\n")
if name == "codex" and args[:2] == ["login", "status"]:
    print(state["codex_login"], file=sys.stderr); sys.exit(0)
if name == "claude" and args[:2] == ["auth", "status"]:
    print(json.dumps({{"loggedIn": True, "apiProvider": "firstParty", "authMethod": "api_key" if os.environ.get("ANTHROPIC_API_KEY") else state["claude_login"]}})); sys.exit(0)
prompt = sys.stdin.read(); log(prompt)
time.sleep(state.get("sleep", 0))
answer = state.get("answer", "Answer from " + name)
if name == "codex":
    if state.get("fail"):
        print(json.dumps({{"type": "turn.failed", "error": {{"message": state["fail"]}}}})); sys.exit(1)
    print(json.dumps({{"type": "item.completed", "item": {{"type": "reasoning", "text": "hidden"}}}}))
    print(json.dumps({{"type": "item.completed", "item": {{"type": "agent_message", "text": answer}}}}))
    print(json.dumps({{"type": "turn.completed", "usage": {{"input_tokens": 10, "output_tokens": 5}}}}))
else:
    bad = state.get("fail")
    out = {{"type": "result", "subtype": "success", "is_error": bool(bad), "result": bad or answer, "usage": {{"input_tokens": 7, "output_tokens": 3}}, "modelUsage": {{"claude-test": {{}}}}, "stop_reason": "end_turn"}}
    if "cost" not in state or state["cost"] is not None: out["total_cost_usd"] = state.get("cost", 0.02)
    print(json.dumps(out)); sys.exit(1 if bad else 0)
'''


class FakeCLIs:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.log, self.state_file = self.folder / "calls.jsonl", self.folder / "state.json"
        for name in ("codex", "claude"):
            f = self.folder / name
            f.write_text(CLI.format(python=sys.executable, name=name, state=str(self.state_file), log=str(self.log)))
            f.chmod(f.stat().st_mode | stat.S_IXUSR)
        self.set()

    def set(self, **changes):
        self.state_file.write_text(json.dumps({"codex_login": "Logged in using ChatGPT", "claude_login": "claude.ai", **changes}))

    def calls(self):
        return [json.loads(x) for x in self.log.read_text().splitlines()] if self.log.exists() else []


class FakeOllama:
    def __init__(self):
        outer = self
        self.requests, self.answer, self.delay, self.done, self.disconnected = [], "Local answer", 0, "stop", threading.Event()

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                self.out(200, {"models": [{"name": "tiny:1b"}]})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.requests.append(body)
                if body["model"] != "tiny:1b":
                    return self.out(404, {"error": "model not found"})
                self.send_response(200)
                self.end_headers()
                try:
                    for word in outer.answer.split(" "):
                        self.line({"message": {"content": word + " "}, "done": False})
                        time.sleep(outer.delay)
                    self.line({"message": {"content": ""}, "done": True, "done_reason": outer.done, "prompt_eval_count": 20, "eval_count": 4})
                except OSError:
                    outer.disconnected.set()

            def line(self, data):
                self.wfile.write(json.dumps(data).encode() + b"\n")
                self.wfile.flush()

            def out(self, code, data):
                self.send_response(code)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def log_message(self, *a):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
