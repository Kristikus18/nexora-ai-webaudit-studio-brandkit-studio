#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const engine = require('../js/engine.js');
const report = require('../js/report.js');
const { auditUrl, auditHtml } = require('../server/audit.js');
const { warnRisks } = require('../server/risks.js');

const HELP = `webaudit <url | file.html> [options]

  --pages <n>         Follow same-origin links, up to n pages (max 50)
  --links             Check that links on each page work
  --render            Load pages in Chromium and add axe-core checks
  --out <file>        Write a report; the extension picks the format
                      (.html, .md, .csv, .json). Repeat for several files
  --baseline <file>   Compare with an earlier .json report
  --fail-under <n>    Exit with code 1 if any page scores below n
  --allow-private     Allow localhost and private network addresses.
                      Audited pages can then reach your network too
  --use-proxy         Use HTTP_PROXY / HTTPS_PROXY from the environment.
                      Private addresses are then checked by name only
  --no-sandbox        Render without Chromium's sandbox. A malicious page
                      could take over your account. Only for containers
  --help, --version

Exit codes: 0 finished, 1 score below --fail-under, 2 audit could not run`;

const WRITERS = { '.html': report.toHTML, '.md': report.toMarkdown, '.csv': report.toCSV, '.json': report.toJSON };

// Page text may hold escape sequences that would control the terminal.
const plain = (s) => String(s).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ');
const print = (s) => console.log(plain(s));

async function main() {
  const { values: o, positionals } = parseArgs({ allowPositionals: true, options: {
    pages: { type: 'string', default: '1' }, links: { type: 'boolean' }, render: { type: 'boolean' }, out: { type: 'string', multiple: true, default: [] }, baseline: { type: 'string' },
    'fail-under': { type: 'string' }, 'allow-private': { type: 'boolean' }, 'use-proxy': { type: 'boolean' }, 'no-sandbox': { type: 'boolean' }, help: { type: 'boolean' }, version: { type: 'boolean' } } });
  if (o.version) return console.log(engine.VERSION);
  if (o.help || positionals.length !== 1) { console.log(HELP); if (!o.help) process.exitCode = 2; return; }
  for (const f of o.out) if (!WRITERS[path.extname(f)]) throw new Error(`Unknown report format: ${f}`);
  const limit = o['fail-under'] === undefined ? null : Number(o['fail-under']);
  if (limit !== null && !(limit >= 0 && limit <= 100)) throw new Error('--fail-under needs a number from 0 to 100');
  const baseline = o.baseline ? [].concat(JSON.parse(fs.readFileSync(o.baseline, 'utf8'))) : null;

  const target = positionals[0], risky = { allowPrivate: o['allow-private'], useProxy: o['use-proxy'], noSandbox: o['no-sandbox'] };
  warnRisks(risky);
  let reports;
  if (/^https?:\/\//i.test(target)) {
    ({ reports } = await auditUrl(target, { maxPages: o.pages, checkLinks: o.links, render: o.render, ...risky }, (e) => {
      if (e.type === 'progress') process.stderr.write(`Auditing ${e.url}\n`);
      if (e.type === 'skipped') process.stderr.write(plain(`Skipped ${e.url}: ${e.reason}`) + '\n');
    }));
  } else {
    if (o.render || o.links || Number(o.pages) > 1) throw new Error('--render, --links and --pages need a URL');
    reports = [auditHtml(fs.readFileSync(target, 'utf8'))];
  }

  for (const r of reports) {
    print(`\n${r.url || target}\nScore ${r.score}/100   ${Object.entries(engine.CATEGORIES).map(([k, n]) => `${n} ${r.categories[k] ?? 'n/a'}`).join('   ')}`);
    for (const f of report.sort(r.findings)) if (f.status === 'fail' || f.status === 'warn') print(`  ${report.LABEL[f.status].padEnd(7)}${f.severity.padEnd(9)}${f.title}: ${f.detail}`);
    (r.notes || []).forEach((n) => print('  Note   ' + n));
    const before = baseline && baseline.find((b) => b.url === r.url);
    if (before) { const d = engine.compare(before, r); print(`  Since ${before.date.slice(0, 10)}: score ${d.scoreDelta >= 0 ? '+' : ''}${d.scoreDelta}, improved: ${d.fixed.map((f) => f.title).join(', ') || 'none'}, worse: ${d.regressed.map((f) => f.title).join(', ') || 'none'}`); }
  }
  for (const f of o.out) { fs.writeFileSync(f, WRITERS[path.extname(f)](reports.length === 1 ? reports[0] : reports)); console.log(`\nSaved ${f}`); }
  if (limit !== null && reports.some((r) => r.score < limit)) { console.error(`\nBelow the required score of ${limit}`); process.exitCode = 1; }
}
main().catch((e) => { console.error(plain('webaudit: ' + e.message)); process.exitCode = 2; });
