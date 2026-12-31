"""Browser test. Uses stand-ins for every model, so it needs no account and costs nothing.

    pip install playwright && playwright install chromium
    python tests/e2e.py [--shots] [--axe path/to/axe.min.js]
"""
import argparse
import os
import sys
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "tests")]
import providers as p  # noqa: E402
import server  # noqa: E402
from fakes import FakeCLIs, FakeOllama  # noqa: E402

args = argparse.ArgumentParser()
args.add_argument("--shots", action="store_true")
args.add_argument("--axe")
args = args.parse_args()

ANSWER = """Move the shop in **two steps**, not one weekend.

1. Export products and redirect the 40 pages that bring most visits.
2. Run both shops side by side for two weeks.

CLAIMS
- [AGREED] Old product addresses need permanent redirects.
- [DISPUTED] Two weeks of parallel running is enough. Subscription renewals happen monthly.
- [UNVERIFIED] Transaction fees will be lower. Compare three months of real orders."""
EVIL = '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>'

tmp = tempfile.TemporaryDirectory()
cli = FakeCLIs(tmp.name)
os.environ["PATH"] = tmp.name + os.pathsep + os.environ["PATH"]
os.environ["ANTHROPIC_API_KEY"] = "sk-ant-fake"
fake = FakeOllama()
fake.answer = ANSWER
cli.set(answer=ANSWER)
app = server.App(0, [p.Ollama(fake.url), p.Codex(), p.ClaudeCredits(p.Ledger(Path(tmp.name) / "ledger.json", 20))])
threading.Thread(target=app.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{app.server_port}"


def done(name):
    print("ok  ", name)


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, device_scale_factor=2 if args.shots else 1)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "502" not in m.text else None)
    page.on("dialog", lambda d: d.accept())
    status = lambda text: page.wait_for_function("t => document.querySelector('#status').textContent.includes(t)", arg=text)

    def axe(label):
        if args.axe:
            page.evaluate(Path(args.axe).read_text("utf-8"))
            bad = page.evaluate("() => axe.run({ preload: false }).then(r => r.violations.map(v => v.id + ': ' + v.nodes.map(n => n.target).join(' ')))")
            assert not bad, (label, bad)

    page.goto(url)
    page.wait_for_function("() => document.querySelectorAll('.agent select')[0].options.length === 4")
    for i, provider in enumerate(("codex", "claude-credits", "ollama")):
        page.locator(".agent").nth(i).locator("select").first.select_option(provider)
    assert page.locator(".agent").nth(2).locator("select").nth(1).input_value() == "tiny:1b"
    page.fill("#task", "Review my plan to move a small shop from WooCommerce to Shopify in one weekend.")
    axe("setup")
    if args.shots:
        page.screenshot(path=ROOT / "docs/setup.png")
    page.click("#start")
    status("All rounds are done")
    assert page.locator(".turn").count() == 6
    assert page.locator("#claims li").count() == 3 and page.locator("#claims b").first.inner_text() == "Disputed"
    assert "$0.040 API credits" in page.inner_text("#usage")
    assert "Move the shop" in cli.calls()[1]["prompt"], "the second agent reads the first answer"
    axe("session")
    if args.shots:
        page.screenshot(path=ROOT / "docs/session.png")
    done("three connections work through two rounds")

    for fmt, needle in (("md", "# NEXORA session"), ("json", '"format": "nexora-session"')):
        with page.expect_download() as d:
            page.click(f"[data-format={fmt}]")
        text = Path(d.value.path()).read_text("utf-8")
        assert needle in text
    page.click("#new")
    page.set_input_files("#file", {"name": "s.json", "mimeType": "application/json", "buffer": text.encode()})
    status("All rounds are done")
    assert page.locator(".turn").count() == 6
    page.reload()
    page.wait_for_selector("#saved:not([hidden])")
    page.select_option("#saved", index=1)
    assert page.locator(".turn").count() == 6
    done("export, import and reload keep the session")

    page.click("#new")
    cli.set(fail="You've hit your usage limit.")
    page.wait_for_function("() => document.querySelectorAll('.agent').length === 3")
    for i, provider in enumerate(("ollama", "codex", "manual")):
        page.locator(".agent").nth(i).locator("select").first.select_option(provider)
    page.fill("#task", "Second task")
    page.select_option("#rounds", "1")
    page.click("#start")
    status("usage limit")
    assert page.locator(".turn").count() == 1
    page.click("#manual")
    page.fill("#answer", EVIL)
    page.click("#submit")
    page.wait_for_function("() => document.querySelector('#relay-title').textContent.startsWith('Reviewer')")
    assert EVIL in page.input_value("#prompt")
    page.fill("#answer", "- [AGREED] done")
    page.click("#submit")
    status("Finished")
    assert page.evaluate("window.hacked") is None and page.locator(".answer img").count() == 0
    done("a failed turn keeps earlier answers and can be finished by hand; model HTML stays text")

    page.click("#undo")
    page.wait_for_selector("#relay:not([hidden])")
    assert page.locator(".turn").count() == 2
    page.click("#delete")
    page.wait_for_selector("#setup:not([hidden])")
    done("undo and delete")

    fake.delay, fake.answer = 0.05, "word " * 300
    fake.disconnected.clear()
    for i in range(3):
        page.locator(".agent").nth(i).locator("select").first.select_option("ollama")
    page.fill("#task", "Third task")
    page.click("#start")
    page.wait_for_timeout(500)
    page.click("#stop")
    status("Stopped")
    assert fake.disconnected.wait(3), "the model stops working"
    fake.delay, fake.answer = 0, "short"
    page.click("#resume")
    status("Finished")
    done("stop reaches the model and the session continues later")
    assert not errors, errors

    page.goto((ROOT / "index.html").as_uri())
    status("Only answers by hand")
    page.set_viewport_size({"width": 375, "height": 800})
    page.fill("#task", "Offline")
    axe("mobile setup")
    page.click("#start")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no horizontal scroll"
    axe("mobile session")
    page.emulate_media(color_scheme="dark")
    axe("dark")
    done("works from a file, on a phone and in dark mode")
    browser.close()
app.shutdown()
fake.close()
tmp.cleanup()
print("All browser tests passed")
