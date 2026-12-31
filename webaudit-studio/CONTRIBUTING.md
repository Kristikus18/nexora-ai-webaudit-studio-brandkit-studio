# Contributing

```sh
npm install
npm test                            # unit and server tests
npx playwright install chromium
npm run test:e2e                    # browser tests
```

## Add a check

Add one entry to `RULES` in `js/engine.js`:

- `run(document, context)` returns `pass`, `warn`, `fail`, `info` or `na`.
- Return `na` when there is nothing to test. An empty page must not collect points.
- Use only DOM methods that exist in both browsers and jsdom.
- `fix` tells the reader what to change, in one or two sentences.

Add a test with a passing and a failing example. Prefer a missed problem over a false alarm, and use `warn` when a person has to decide.

Be respectful in issues and reviews. Do not include private data or content you may not share.
