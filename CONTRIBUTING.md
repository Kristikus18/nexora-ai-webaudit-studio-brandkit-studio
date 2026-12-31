# Contributing

```sh
python -m unittest discover -s tests         # server and connections
node --test tests/orchestrator.test.js       # discussion logic
pip install playwright && playwright install chromium
python tests/e2e.py                          # browser tests
```

All tests use stand-ins from `tests/fakes.py`. They need no account and cost nothing. If Codex CLI is installed, one test checks our flags against it while signed out.

## Add a connection

Subclass `Provider` in `providers.py` and register it in `server.py`.

- Use only interfaces the provider documents, and link the document in `docs/PROVIDERS.md`.
- State in `billing` what the connection uses. If it can cost money, leave it off by default and add a limit.
- Refuse to run when the billing source is not the expected one.
- Test the refusal, not only the success.

The server uses only the Python standard library. Please keep it that way.

Be respectful in issues and reviews. Do not paste keys or private prompts.
