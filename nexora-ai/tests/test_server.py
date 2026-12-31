import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent)]
import providers as p  # noqa: E402
import server  # noqa: E402
from fakes import FakeCLIs, FakeOllama  # noqa: E402

SECRETS = {"OPENAI_API_KEY": "sk-billed", "CODEX_API_KEY": "sk-billed", "ANTHROPIC_API_KEY": "sk-ant-billed", "ANTHROPIC_AUTH_TOKEN": "t", "ANTHROPIC_BASE_URL": "http://evil", "CLAUDE_CODE_USE_BEDROCK": "1"}


@unittest.skipIf(os.name == "nt", "the fake CLIs are POSIX scripts")
class CLIProviders(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cli = FakeCLIs(self.tmp.name)
        patch = mock.patch.dict(os.environ, {"PATH": self.tmp.name + os.pathsep + os.environ["PATH"], **SECRETS})
        patch.start()
        self.addCleanup(patch.stop)
        self.never = threading.Event()

    def credits(self, limit=1.0):
        return p.ClaudeCredits(p.Ledger(Path(self.tmp.name) / "x" / "ledger.json", limit))

    def test_codex_uses_plan_without_api_credentials(self):
        r = p.Codex().generate("Привіт 'quoted' $HOME", "", self.never)
        self.assertEqual((r["text"], r["tokens"]), ("Answer from codex", {"input": 10, "output": 5}))
        call = self.cli.calls()[0]
        self.assertEqual(call["env"], {})
        self.assertIn("Привіт 'quoted' $HOME", call["prompt"])
        self.assertEqual(call["cwd"], [], "runs in an empty directory")
        self.assertEqual(call["args"][call["args"].index("--sandbox") + 1], "read-only")
        self.assertIn("shell_tool", call["args"])
        self.assertNotIn("Привіт", " ".join(call["args"]), "prompts stay out of the process list")

    def test_codex_refuses_any_other_sign_in(self):
        for text in ("Logged in using an API key - sk-***", "Logged in using access token", "Not logged in"):
            self.cli.set(codex_login=text)
            with self.assertRaises(p.ProviderError):
                p.Codex().generate("x", "", self.never)
        self.assertEqual(self.cli.calls(), [])

    def test_codex_limit_message_reaches_the_user(self):
        self.cli.set(fail="You've hit your usage limit.")
        with self.assertRaisesRegex(p.ProviderError, "usage limit"):
            p.Codex().generate("x", "", self.never)

    def test_claude_plan_never_sees_an_api_key(self):
        r = p.ClaudePlan().generate("x", "opus", self.never)
        self.assertIsNone(r["cost"])
        call = self.cli.calls()[0]
        self.assertEqual(call["env"], {})
        self.assertEqual(call["args"][call["args"].index("--tools") + 1], "")

    def test_claude_plan_refuses_console_login(self):
        self.cli.set(claude_login="console")
        self.assertFalse(p.ClaudePlan().describe()["ready"])
        with self.assertRaises(p.ProviderError):
            p.ClaudePlan().generate("x", "", self.never)
        self.assertEqual(self.cli.calls(), [])

    def test_credits_are_capped_and_recorded(self):
        c = self.credits(0.05)
        self.assertEqual(c.generate("x", "", self.never)["cost"], 0.02)
        call = self.cli.calls()[0]
        self.assertEqual(call["env"], {"ANTHROPIC_API_KEY": "sk-ant-billed"})
        self.assertEqual(call["args"][call["args"].index("--max-budget-usd") + 1], "0.0500")
        self.cli.set(cost=0.03)
        c.generate("x", "", self.never)
        self.assertAlmostEqual(self.credits(0.05).ledger.spent(), 0.05, msg="survives a restart")
        with self.assertRaisesRegex(p.ProviderError, "Limit reached"):
            c.generate("x", "", self.never)
        self.assertEqual(len(self.cli.calls()), 2)

    def test_credits_count_the_maximum_when_cost_is_unknown(self):
        c = self.credits(1.0)
        self.cli.set(cost=None)
        with self.assertRaisesRegex(p.ProviderError, "no cost"):
            c.generate("x", "", self.never)
        self.assertAlmostEqual(c.ledger.spent(), 0.5)

    def test_failed_paid_turn_still_counts(self):
        c = self.credits(1.0)
        self.cli.set(fail="Overloaded", cost=0.01)
        with self.assertRaisesRegex(p.ProviderError, "Overloaded"):
            c.generate("x", "", self.never)
        self.assertAlmostEqual(c.ledger.spent(), 0.01)

    def test_damaged_ledger_blocks_spending(self):
        c = self.credits(1.0)
        c.ledger.path.parent.mkdir()
        c.ledger.path.write_text("{oops")
        self.assertFalse(c.describe()["ready"])
        with self.assertRaises(p.ProviderError):
            c.generate("x", "", self.never)
        self.assertEqual(self.cli.calls(), [])

    def test_cancel_kills_the_process(self):
        self.cli.set(sleep=30)
        cancel, began = threading.Event(), time.time()
        threading.Timer(0.8, cancel.set).start()
        with self.assertRaises(p.Cancelled):
            p.Codex().generate("x", "", cancel)
        self.assertLess(time.time() - began, 6)
        pid = self.cli.calls()[0]["pid"]
        time.sleep(0.2)
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)

    def test_missing_cli_is_explained(self):
        with mock.patch.dict(os.environ, {"PATH": "/nonexistent"}):
            self.assertIn("npm install", p.Codex().describe()["detail"])
            self.assertIn("npm install", p.ClaudePlan().describe()["detail"])


class Billing(unittest.TestCase):
    """Booking rules. No process is started, so these tests run on every system."""

    PAID = {"result": "Answer", "subtype": "success", "total_cost_usd": 0.1}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.c = p.ClaudeCredits(p.Ledger(Path(tmp.name) / "ledger.json", 5))
        self.cancel, self.now = threading.Event(), "2026-12"
        for target, name, value in ((self.c, "status", lambda: {"ready": True}), (p.Ledger, "month", lambda: self.now), (self.c, "_env", dict),
                                    (p.shutil, "which", lambda name: name)):
            patch = mock.patch.object(target, name, side_effect=value)
            setattr(self, name, patch.start())
            self.addCleanup(patch.stop)

    def record(self):
        return self.c.ledger._read()

    def test_cancelled_before_the_start_books_nothing(self):
        self.cancel.set()
        with mock.patch.object(self.c, "_run") as run, self.assertRaises(p.Cancelled):
            self.c.generate("x", "", self.cancel)
        run.assert_not_called()
        self.status.assert_not_called()
        self.assertEqual(self.record(), {})

    def test_cancelled_during_the_status_check_books_nothing(self):
        self.status.side_effect = lambda: self.cancel.set() or {"ready": True}
        with mock.patch.object(self.c, "_run") as run, self.assertRaises(p.Cancelled):
            self.c.generate("x", "", self.cancel)
        run.assert_not_called()
        self.assertEqual(self.record(), {})

    def test_cancelled_after_booking_starts_no_process_and_returns_the_booking(self):
        add = self.c.ledger.add
        with mock.patch.object(self.c.ledger, "add", side_effect=lambda *a: (add(*a), self.cancel.set())), \
                mock.patch.object(p.subprocess, "Popen") as popen, self.assertRaises(p.Cancelled):
            self.c.generate("x", "", self.cancel)
        popen.assert_not_called()
        self.assertEqual(self.record(), {"2026-12": 0.0})

    def test_a_cli_that_cannot_start_returns_the_booking(self):
        with mock.patch.object(p.subprocess, "Popen", side_effect=OSError(8, "Exec format error")), self.assertRaisesRegex(p.ProviderError, "Could not start"):
            self.c.generate("x", "", self.cancel)
        self.assertEqual(self.record(), {"2026-12": 0.0})

    def test_waiting_turn_can_be_cancelled(self):
        result = []

        def turn():
            try:
                self.c.generate("x", "", self.cancel)
            except p.Cancelled:
                result.append("cancelled")
        with self.c.ledger.lock, mock.patch.object(self.c, "_run") as run:
            thread = threading.Thread(target=turn)
            thread.start()
            self.cancel.set()
            thread.join(3)
            self.assertEqual(result, ["cancelled"], "does not wait for the other turn")
            run.assert_not_called()
        self.assertTrue(self.c.ledger.lock.acquire(timeout=1), "the lock is free again")
        self.c.ledger.lock.release()

    def test_turn_across_a_month_boundary_stays_in_one_month(self):
        def run(*_):
            self.now = "2027-01"
            return self.PAID
        with mock.patch.object(self.c, "_run", side_effect=run):
            self.c.generate("x", "", self.cancel)
        self.assertEqual(self.record(), {"2026-12": 0.1})
        self.assertEqual(self.c.ledger.spent(), 0.0)

    def test_stopped_turn_across_a_month_boundary_keeps_its_booking(self):
        def run(*_):
            self.now = "2027-01"
            raise p.Cancelled()
        with mock.patch.object(self.c, "_run", side_effect=run), self.assertRaises(p.Cancelled):
            self.c.generate("x", "", self.cancel)
        self.assertEqual(self.record(), {"2026-12": 0.5})

    def test_negative_total_in_an_old_record_does_not_raise_the_limit(self):
        self.c.ledger.path.write_text('{"2026-12": -0.4}')
        self.assertEqual(self.c.ledger.spent(), 0.0)


class RealCodexContract(unittest.TestCase):
    """Checks our flags against the installed Codex CLI. Signed out, so nothing is sent to a model."""

    @unittest.skipUnless(shutil.which("codex"), "Codex CLI is not installed")
    def test_flags_are_accepted(self):
        with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, {"CODEX_HOME": home}):
            self.assertFalse(p.Codex().describe()["ready"])
            with mock.patch.object(p.Codex, "status", return_value={"ready": True}), self.assertRaisesRegex(p.ProviderError, "Not logged in"):
                p.Codex().generate("x", "", threading.Event())


class OllamaProvider(unittest.TestCase):
    def setUp(self):
        self.fake = FakeOllama()
        self.addCleanup(self.fake.close)
        self.o = p.Ollama(self.fake.url)

    def test_answer_and_context_size(self):
        r = self.o.generate("x", "tiny:1b", threading.Event())
        self.assertEqual((r["text"], r["truncated"]), ("Local answer", False))
        self.assertEqual(self.fake.requests[0]["options"]["num_ctx"], 16384)

    def test_truncation_is_reported(self):
        self.fake.done = "length"
        self.assertTrue(self.o.generate("x", "tiny:1b", threading.Event())["truncated"])

    def test_missing_model_message(self):
        with self.assertRaisesRegex(p.ProviderError, "model not found"):
            self.o.generate("x", "other", threading.Event())

    def test_cancel_closes_the_connection(self):
        self.fake.delay, self.fake.answer = 0.05, "word " * 200
        cancel = threading.Event()
        threading.Timer(0.3, cancel.set).start()
        with self.assertRaises(p.Cancelled):
            self.o.generate("x", "tiny:1b", cancel)
        self.assertTrue(self.fake.disconnected.wait(3), "generation stops on the Ollama side")

    def test_not_running(self):
        self.assertFalse(p.Ollama("http://127.0.0.1:1").describe()["ready"])


class LocalServer(unittest.TestCase):
    def setUp(self):
        self.fake = FakeOllama()
        self.app = server.App(0, [p.Ollama(self.fake.url)])
        threading.Thread(target=self.app.serve_forever, daemon=True).start()
        self.host = f"127.0.0.1:{self.app.server_port}"
        self.addCleanup(lambda: (self.app.shutdown(), self.app.server_close(), self.fake.close()))

    def call(self, method, path, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.app.server_port, timeout=10)
        base = {"Host": self.host, "Origin": f"http://{self.host}", "Content-Type": "application/json"}
        base.update({k.replace("_", "-"): v for k, v in headers.items()})
        c.request(method, path, json.dumps(body) if isinstance(body, dict) else body, {k: v for k, v in base.items() if v is not None})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, data, dict(r.getheaders())

    GOOD = {"runId": "run-12345", "provider": "ollama", "model": "tiny:1b", "prompt": "x"}

    def test_generates(self):
        code, data, _ = self.call("POST", "/api/generate", self.GOOD)
        self.assertEqual((code, json.loads(data)["text"]), (200, "Local answer"))

    def test_localhost_name_works(self):  # v0.1 answered 403 here
        h = f"localhost:{self.app.server_port}"
        self.assertEqual(self.call("POST", "/api/generate", self.GOOD, Host=h, Origin=f"http://{h}")[0], 200)

    def test_foreign_pages_are_refused(self):
        for h in ({"Origin": "https://evil.example"}, {"Origin": None}, {"Origin": "null"}, {"Host": "evil.example"}):
            self.assertEqual(self.call("POST", "/api/generate", self.GOOD, **h)[0], 403, h)
        self.assertEqual(self.call("POST", "/api/generate", self.GOOD, Content_Type="text/plain")[0], 415)
        self.assertEqual(self.call("GET", "/api/providers", Host="evil.example")[0], 403)
        self.assertEqual(self.fake.requests, [])

    def test_bad_input(self):
        for change in ({"runId": "x"}, {"provider": "claude-plan"}, {"prompt": ""}, {"prompt": 5}, {"model": "--dangerous"}, {"model": "a b"}, {"model": 5}):
            self.assertEqual(self.call("POST", "/api/generate", {**self.GOOD, **change})[0], 400, change)
        for body in ("[]", "{", "null"):
            self.assertEqual(self.call("POST", "/api/generate", body)[0], 400, body)

    def test_large_request_gets_an_answer(self):  # not a reset connection
        for size in (1_100_000, 8_000_000):
            self.assertEqual(self.call("POST", "/api/generate", {**self.GOOD, "prompt": "x" * size})[0], 413)

    def test_static_files_are_an_allowlist(self):
        code, _, headers = self.call("GET", "/")
        self.assertEqual((code, headers["X-Frame-Options"]), (200, "DENY"))
        for path in ("/server.py", "/js/../server.py", "/%2e%2e/server.py", "/js/"):
            self.assertEqual(self.call("GET", path)[0], 404, path)

    def test_cancel(self):
        self.fake.delay, self.fake.answer = 0.05, "word " * 200
        out = []
        t = threading.Thread(target=lambda: out.append(self.call("POST", "/api/generate", self.GOOD)))
        t.start()
        time.sleep(0.4)
        self.assertEqual(self.call("POST", "/api/generate", self.GOOD)[0], 409, "same run twice")
        self.assertTrue(json.loads(self.call("POST", "/api/cancel", {"runId": "run-12345"})[1])["stopped"])
        t.join(5)
        self.assertEqual(out[0][0], 409)
        self.assertEqual(self.app.runs, {})


class CommandLine(unittest.TestCase):
    def test_paid_and_plan_connections_are_off_by_default(self):
        made = {}
        with mock.patch.object(server, "App", side_effect=lambda port, items: made.update(ids=[i.id for i in items]) or (_ for _ in ()).throw(OSError(98, "in use"))), mock.patch("sys.stderr"):
            self.assertEqual(server.main([]), 1)
            self.assertEqual(made["ids"], ["ollama", "codex"])
            server.main(["--claude-credits", "5", "--claude-plan"])
            self.assertEqual(made["ids"], ["ollama", "codex", "claude-credits", "claude-plan"])


if __name__ == "__main__":
    unittest.main()
