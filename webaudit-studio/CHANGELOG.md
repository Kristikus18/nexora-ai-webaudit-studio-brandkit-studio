# Changelog

## 0.2.0 (2026-12-31)

### Added
- Audits by address with redirects, response headers, `robots.txt`, sitemap and compression
- Site audits up to 50 pages, link checks, duplicate titles and descriptions
- Rendered audits with Chromium and axe-core
- Command line with baselines and a score limit for CI
- HTML, PDF, Markdown and JSON reports next to CSV
- Rendered pages run in Chromium's sandbox, and all their connections pass the same address checks
- Comparison with the previous audit, filters, dark mode, phone layout
- Warnings in the terminal and on the page for `--allow-private`, `--use-proxy` and `--no-sandbox`

### Changed
- 43 checks instead of 9, weighted by severity
- A failed critical check caps the score at 49

### Fixed
- Scripts held back by a consent tool or lazy loader were reported as delaying the page
- A page with `noindex`, blocked zoom, an unnamed link and an unnamed button scored 100%
- Submit buttons were reported as fields without a label
- `aria-labelledby` pointing to a missing id counted as a label
- Checks with nothing to test earned points

## 0.1.0
- Prototype: nine checks on pasted HTML
