# WebAudit Studio

Audit a web page, a whole site or an HTML file for search visibility, accessibility, page quality and security headers. It runs on your own computer, in the browser or on the command line. No account, no paid API, no tracking.

![Audit report with score, categories and findings](docs/report.png)

## Start

You need [Node.js](https://nodejs.org/) 22.22.2 or newer. Download a [release](https://github.com/Kristikus18/nexora-ai-webaudit-studio-brandkit-studio/releases) or clone the repository, then run this in the `webaudit-studio` folder:

```sh
npm install
npm start
```

Open the address it prints, enter a page address and run the audit.

To test contrast and pages built with JavaScript, install Chromium once: `npx playwright install chromium`.

Without Node.js you can still open `index.html` and audit pasted HTML source.

## What it does

- **43 checks in four groups.** Each finding shows the markup that caused it and how to fix it.
- **Site audits.** Follows links on the same site, up to 50 pages, obeys `robots.txt`, and finds duplicate titles and descriptions.
- **Rendered audits.** Loads the page in Chromium, then adds [axe-core](https://github.com/dequelabs/axe-core) results such as colour contrast.
- **Link checks.** Tests up to 60 links per page.
- **Progress over time.** Compares each audit with the previous one for the same address.
- **Reports** in HTML, PDF (through the print dialog), CSV, Markdown and JSON.

## Command line

```sh
node bin/webaudit.js https://example.com --pages 10 --links --out report.html
node bin/webaudit.js https://example.com --render --baseline last.json --fail-under 80
node bin/webaudit.js page.html
```

`node bin/webaudit.js --help` lists every option. The exit code is 1 when a page scores below `--fail-under`, so a build can stop on a regression. WebAudit is not published on npm, so do not run `npx webaudit` outside this folder; check out this repository in the build instead:

```yaml
- run: node webaudit-studio/bin/webaudit.js http://localhost:3000 --allow-private --fail-under 85
```

## The score

Each check carries 10, 5, 3 or 1 points for critical, high, medium or low severity. A warning earns half. Checks that do not apply are left out. If a critical check fails, the score cannot exceed 49: a page that search engines may not index should not look healthy because small things are right.

The score is a way to order your work. It is not a Lighthouse score or a ranking forecast.

## Limits

- Automated checks find only part of all accessibility problems. A report is not a WCAG conformance statement. Test important pages with a keyboard and a screen reader.
- Accessible names are computed with a simplified version of the W3C algorithm. Source audits do not see CSS.
- Title and description lengths are display guidelines.
- It does not measure Core Web Vitals.
- Some sites refuse automated requests. Audit only sites you are allowed to test.

## Safety

The server listens on `127.0.0.1` and answers only its own page. Private network addresses are blocked, also after redirects and DNS changes, and also for everything a page loads in a rendered audit. Rendered audits use Chromium's sandbox. It does not start as root; `--no-sandbox` turns it off, for disposable containers only. To audit a development site, start with `npm start -- --allow-private`. See [SECURITY.md](SECURITY.md).

### Options that switch protection off

WebAudit warns about each of these at the start, and on the page for as long as the server runs.

| Option | Risk | Use it for |
|---|---|---|
| `--allow-private` | Audited pages can reach your computer and local network | Your own development sites |
| `--use-proxy` | Addresses are checked by name only, so a page may reach private systems behind the proxy | Networks that require a proxy with its own rules |
| `--no-sandbox` | A malicious page could take over your user account | Disposable containers without data or credentials |

## Project layout

| Path | Purpose |
|---|---|
| `js/engine.js` | The checks. A pure function that runs in the browser and in Node.js |
| `js/report.js` | Report formats |
| `js/app.js`, `index.html` | Interface |
| `server/` | Safe fetching, warnings, `robots.txt`, crawling, rendering, local server |
| `bin/webaudit.js` | Command line |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Ideas for next steps: Core Web Vitals from a local trace, checks for multilingual sites, translated reports.

[MIT](LICENSE). The Sofia Sans typeface uses the [SIL Open Font License](fonts/OFL.txt).
