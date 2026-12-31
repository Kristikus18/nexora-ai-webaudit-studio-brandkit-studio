"""Connections to local models and to official command-line tools.

NEXORA never sees a password, cookie or subscription token. For ChatGPT and
Claude it starts the vendor's own unmodified CLI, which the user installed and
signed in to. Each connection has one billing source and refuses to run when
that source is not the active one, so a request can never move to another
billing source on its own.
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

TURN_TIMEOUT = 600
MAX_OUTPUT = 4_000_000
SYSTEM = "You are one participant in a structured discussion. Answer with text only. Do not use tools."


class ProviderError(Exception):
    """An expected failure with a message meant for the user."""

    started = True  # False when no process was started, so nothing can have been spent


class Cancelled(ProviderError):
    def __init__(self):
        super().__init__("Stopped")


def before_start(error: ProviderError) -> ProviderError:
    error.started = False
    return error


def clean_env(**keep: str) -> dict:
    """Environment for a vendor CLI without inherited credentials or endpoints.

    ANTHROPIC_API_KEY, OPENAI_API_KEY and similar variables take priority over a
    subscription sign-in, which would silently turn included usage into billed usage.
    """
    config = {"CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_CODE_GIT_BASH_PATH"}
    drop = re.compile(r"^(ANTHROPIC_|CLAUDE|OPENAI_|CODEX_|AWS_BEARER_TOKEN_BEDROCK)", re.I)
    env = {k: v for k, v in os.environ.items() if k in config or not drop.match(k)}
    env.update(keep)
    return env


def run_cli(args: list, stdin: str, env: dict, cancel: threading.Event, timeout: float = TURN_TIMEOUT):
    """Run a CLI in an empty directory; return (exit code, stdout, stderr)."""
    with tempfile.TemporaryDirectory(prefix="nexora-", ignore_cleanup_errors=True) as cwd:
        if cancel.is_set():
            raise before_start(Cancelled())
        kwargs = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
        try:
            proc = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kwargs)
        except OSError as error:
            raise before_start(ProviderError(f"Could not start {Path(args[0]).name}: {error.strerror or error}")) from error
        result = {}

        def talk():
            try:
                result["out"], result["err"] = proc.communicate(stdin.encode("utf-8"))
            except (OSError, ValueError):
                pass

        thread = threading.Thread(target=talk, daemon=True)
        thread.start()
        waited = 0.0
        while thread.is_alive():
            if cancel.is_set() or waited >= timeout:
                kill_tree(proc)
                thread.join(5)
                if cancel.is_set():
                    raise Cancelled()
                raise ProviderError(f"No answer within {int(timeout / 60) or 1} min")
            thread.join(0.1)
            waited += 0.1
        out, err = result.get("out", b""), result.get("err", b"")
        if len(out) > MAX_OUTPUT:
            raise ProviderError("The answer is too large")
        return proc.returncode, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")


def kill_tree(proc: subprocess.Popen) -> None:
    """The CLIs are launchers with child processes, so stop the whole group."""
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, check=False)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


class Provider:
    id = label = billing = ""
    needs_model = False

    def status(self) -> dict:
        """{'ready': bool, 'detail': str, 'models': [...]}"""
        raise NotImplementedError

    def generate(self, prompt: str, model: str, cancel: threading.Event) -> dict:
        """{'text': str, 'model': str, 'tokens': {...}, 'cost': float | None, 'truncated': bool}"""
        raise NotImplementedError

    def describe(self) -> dict:
        try:
            status = self.status()
        except (ProviderError, OSError, subprocess.SubprocessError) as error:
            status = {"ready": False, "detail": str(error)}
        return {"id": self.id, "label": self.label, "billing": self.billing, "needsModel": self.needs_model, "models": [], **status}


class Ollama(Provider):
    id, label, needs_model = "ollama", "Ollama (local model)", True
    billing = "Free. Runs on this computer."

    def __init__(self, base: str = "http://127.0.0.1:11434", context: int = 16384):
        self.base, self.context = base, context
        # A system proxy must never see traffic meant for this computer.
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def status(self):
        try:
            with self.http.open(self.base + "/api/tags", timeout=2) as r:
                models = sorted(m["name"] for m in json.load(r).get("models", []))
        except (OSError, ValueError, KeyError, TypeError):
            return {"ready": False, "detail": "Ollama is not running. Install it from ollama.com and start it."}
        if not models:
            return {"ready": False, "detail": "No models installed. Run: ollama pull <model>"}
        return {"ready": True, "detail": f"{len(models)} models installed", "models": models}

    def generate(self, prompt, model, cancel):
        if not model:
            raise ProviderError("Choose an installed Ollama model")
        if cancel.is_set():
            raise Cancelled()
        # num_ctx is explicit because Ollama otherwise drops the start of long prompts without an error.
        body = {"model": model, "stream": True, "options": {"num_ctx": self.context},
                "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]}
        request = urllib.request.Request(self.base + "/api/chat", json.dumps(body).encode(), {"Content-Type": "application/json"})
        text, last = [], {}
        try:
            with self.http.open(request, timeout=TURN_TIMEOUT) as response:
                for line in response:  # leaving this block closes the connection, which stops generation
                    if cancel.is_set():
                        raise Cancelled()
                    last = json.loads(line)
                    if last.get("error"):
                        raise ProviderError(str(last["error"])[:300])
                    text.append(last.get("message", {}).get("content", ""))
        except urllib.error.HTTPError as error:
            try:
                message = json.load(error)["error"]
            except (ValueError, KeyError, TypeError):
                message = f"HTTP {error.code}"
            raise ProviderError(f"Ollama: {message}") from error
        except (OSError, ValueError) as error:
            raise ProviderError("The connection to Ollama was lost") from error
        used = last.get("prompt_eval_count", 0) + last.get("eval_count", 0)
        return {"text": "".join(text).strip(), "model": model, "cost": None,
                "tokens": {"input": last.get("prompt_eval_count"), "output": last.get("eval_count")},
                "truncated": last.get("done_reason") == "length" or used >= self.context}


class Codex(Provider):
    id, label = "codex", "ChatGPT plan (Codex CLI)"
    billing = "Uses your ChatGPT plan allowance. No API key. If your account holds ChatGPT credits, OpenAI may use them after the limit."
    # Discussion turns need no tools. Turning them off also stops text written by
    # another model from making Codex read local files.
    FEATURES_OFF = ("shell_tool", "unified_exec", "apps", "browser_use", "computer_use", "in_app_browser", "image_generation", "plugins", "hooks")

    def status(self):
        path = shutil.which("codex")
        if not path:
            return {"ready": False, "detail": "Codex CLI is not installed. Run: npm install -g @openai/codex"}
        done = subprocess.run([path, "login", "status"], capture_output=True, text=True, timeout=20, env=clean_env(), check=False)
        text = done.stdout + done.stderr
        if re.search(r"logged in using chatgpt", text, re.I):
            return {"ready": True, "detail": "Signed in with ChatGPT"}
        if re.search(r"api key", text, re.I):
            return {"ready": False, "detail": "Codex is signed in with an API key, which is billed separately. Run: codex logout, then codex login"}
        if re.search(r"logged in using", text, re.I):
            return {"ready": False, "detail": "Codex is not using a ChatGPT plan sign-in. Run: codex logout, then codex login"}
        return {"ready": False, "detail": "Not signed in. Run: codex login"}

    def generate(self, prompt, model, cancel):
        status = self.status()
        if not status["ready"]:
            raise ProviderError(status["detail"])
        args = [shutil.which("codex"), "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
                "--sandbox", "read-only", "--web-search", "disabled", "--no-read-memories", "--no-subagents"]
        for feature in self.FEATURES_OFF:
            args += ["--disable", feature]
        if model:
            args += ["--model", model]
        code, out, err = run_cli(args + ["-"], f"{SYSTEM}\n\n{prompt}", clean_env(), cancel)
        text, tokens, failure = "", {}, ""
        for line in out.splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            kind, item = event.get("type"), event.get("item") or {}
            if kind == "item.completed" and item.get("type") == "agent_message":
                text = item.get("text", "")  # the last message is the answer
            elif kind == "turn.completed":
                usage = event.get("usage") or {}
                tokens = {"input": usage.get("input_tokens"), "output": usage.get("output_tokens")}
            elif kind == "turn.failed":
                failure = (event.get("error") or {}).get("message", "")
            elif kind == "error":
                failure = failure or event.get("message", "")
        if code or not text.strip():
            if "unexpected argument" in err or "Unknown feature" in err:
                raise ProviderError("This Codex CLI version is not supported. Run: npm install -g @openai/codex@latest")
            errors = [line for line in err.splitlines() if line.startswith("Error")]
            raise ProviderError(f"Codex: {(failure or ' '.join(errors) or f'exit code {code}')[:400]}")
        return {"text": text.strip(), "model": model or "Codex default", "tokens": tokens, "cost": None, "truncated": False}


class _Claude(Provider):
    def _env(self) -> dict:
        raise NotImplementedError

    def _auth(self) -> dict:
        path = shutil.which("claude")
        if not path:
            raise ProviderError("Claude Code is not installed. Run: npm install -g @anthropic-ai/claude-code")
        done = subprocess.run([path, "auth", "status"], capture_output=True, text=True, timeout=20, env=self._env(), check=False)
        try:
            data = json.loads(done.stdout)
        except ValueError:
            data = None
        if not isinstance(data, dict):
            raise ProviderError("Could not read the Claude Code sign-in status. Update Claude Code and try again")
        return data

    def _run(self, prompt, model, cancel, extra=()):
        args = [shutil.which("claude"), "-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--safe-mode",
                "--no-session-persistence", "--system-prompt", SYSTEM, *extra]
        if model:
            args += ["--model", model]
        code, out, err = run_cli(args, prompt, self._env(), cancel)
        try:
            data = json.loads(out)
            if not isinstance(data, dict):
                raise ValueError
        except ValueError:
            raise ProviderError(f"Claude Code: {(err or out).strip()[:400] or f'exit code {code}'}") from None
        return data

    @staticmethod
    def _result(data, model):
        if data.get("is_error") or data.get("subtype") != "success" or not str(data.get("result") or "").strip():
            reason = "the budget limit was reached" if data.get("subtype") == "error_max_budget_usd" else data.get("result") or data.get("subtype") or "no answer"
            raise ProviderError(f"Claude Code: {str(reason)[:400]}")
        usage = data.get("usage") or {}
        used = sum(usage.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
        return {"text": data["result"].strip(), "model": model or next(iter(data.get("modelUsage") or {}), "Claude default"),
                "tokens": {"input": used, "output": usage.get("output_tokens")}, "truncated": data.get("stop_reason") == "max_tokens"}


class ClaudePlan(_Claude):
    id, label = "claude-plan", "Claude plan (Claude Code)"
    billing = "Uses your Claude plan limits. Turn off usage credits in Claude settings to rule out extra charges."

    def _env(self):
        token = os.environ.get("CLAUDE_CODE_OAUTH_TOKEN")
        return clean_env(**({"CLAUDE_CODE_OAUTH_TOKEN": token} if token else {}))

    def status(self):
        auth = self._auth()
        if not auth.get("loggedIn"):
            return {"ready": False, "detail": "Not signed in. Run: claude auth login"}
        if auth.get("apiProvider") != "firstParty" or auth.get("authMethod") not in ("claude.ai", "oauth_token"):
            return {"ready": False, "detail": "Claude Code is not using a Claude subscription. Run: claude auth login"}
        return {"ready": True, "detail": "Signed in with a Claude plan", "models": ["opus", "sonnet", "haiku"]}

    def generate(self, prompt, model, cancel):
        status = self.status()
        if not status["ready"]:
            raise ProviderError(status["detail"])
        return {**self._result(self._run(prompt, model, cancel), model), "cost": None}


class Ledger:
    """Remembers spending per calendar month, so that a restart does not reset the limit."""

    def __init__(self, path: Path, limit: float):
        self.path, self.limit, self.lock = path, limit, threading.Lock()

    def _read(self) -> dict:
        if not self.path.exists():
            return {}
        try:
            data = json.loads(self.path.read_text("utf-8"))
            # A negative total would raise the limit of that month.
            return {str(k): 0.0 if float(v) < 0 else float(v) for k, v in data.items()}
        except (OSError, ValueError, AttributeError, TypeError) as error:
            # Unknown spending counts as a spent budget.
            raise ProviderError(f"Cannot read the spending record {self.path}. Check or delete the file") from error

    @staticmethod
    def month() -> str:
        return _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m")

    def spent(self, month: str | None = None) -> float:
        return self._read().get(month or self.month(), 0.0)

    def add(self, amount: float, month: str) -> None:
        """`month` is required: a correction belongs to the month of its booking, even after midnight on the 1st."""
        data = self._read()
        data[month] = round(data.get(month, 0.0) + amount, 6)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temp = self.path.with_suffix(".tmp")
        temp.write_text(json.dumps(data, indent=1), "utf-8")
        temp.replace(self.path)


class ClaudeCredits(_Claude):
    id, label = "claude-credits", "Claude API credits"
    TURN_CAP = 0.50  # US dollars

    def __init__(self, ledger: Ledger):
        self.ledger = ledger
        self.billing = f"Uses API credits through ANTHROPIC_API_KEY. NEXORA stops at ${ledger.limit:.2f} per month. Keep auto-reload off in Claude Console."

    def _env(self):
        key = os.environ.get("ANTHROPIC_API_KEY")
        if not key:
            raise ProviderError("Set ANTHROPIC_API_KEY to a key from the Console organization linked to your plan, then restart NEXORA")
        return clean_env(ANTHROPIC_API_KEY=key)

    def status(self):
        auth = self._auth()
        if auth.get("authMethod") != "api_key" or auth.get("apiProvider") != "firstParty":
            return {"ready": False, "detail": "Claude Code did not select ANTHROPIC_API_KEY"}
        spent = self.ledger.spent()
        ready = spent < self.ledger.limit
        return {"ready": ready, "detail": f"${spent:.2f} of ${self.ledger.limit:.2f} used this month" + ("" if ready else ". Limit reached"), "models": ["opus", "sonnet", "haiku"]}

    def generate(self, prompt, model, cancel):
        while not self.ledger.lock.acquire(timeout=0.2):  # one paid request at a time, so that totals stay right
            if cancel.is_set():
                raise before_start(Cancelled())
        try:
            if cancel.is_set():
                raise before_start(Cancelled())
            status = self.status()
            if not status["ready"]:
                raise ProviderError(status["detail"])
            if cancel.is_set():  # the status check starts a process and can take a while
                raise before_start(Cancelled())
            month = self.ledger.month()
            cap = min(self.TURN_CAP, self.ledger.limit - self.ledger.spent(month))
            if cap < 0.0001:  # would be passed on as a budget of zero
                raise ProviderError("The monthly limit is reached")
            # Book the most this turn may cost, then correct it. A turn that is stopped
            # or crashes never reports its cost, so it stays booked at the maximum.
            self.ledger.add(cap, month)
            try:
                data = self._run(prompt, model, cancel, ("--max-budget-usd", f"{cap:.4f}"))
            except ProviderError as error:
                if not error.started:
                    self.ledger.add(-cap, month)
                raise
            cost = data.get("total_cost_usd")
            if isinstance(cost, bool) or not isinstance(cost, (int, float)) or cost < 0:
                raise ProviderError(f"Claude Code reported no cost, so ${cap:.2f} was counted")
            self.ledger.add(cost - cap, month)
            return {**self._result(data, model), "cost": cost}
        finally:
            self.ledger.lock.release()
