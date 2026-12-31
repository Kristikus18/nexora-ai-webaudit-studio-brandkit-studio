'use strict';
/* Browser tests: node test/e2e.js [--shots]. Needs Playwright with Chromium. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');
const { chromium } = require('playwright');
const noSandbox = process.getuid?.() === 0; // Chromium's sandbox refuses to run as root
const engine = require('../js/engine.js');
const { createServer } = require('../server/server.js');
const { auditUrl } = require('../server/audit.js');
const { render } = require('../server/render.js');
const http = require('node:http');
const { site, listen } = require('./site.js');
const shots = process.argv.includes('--shots');
const ROOT = path.join(__dirname, '..');

(async () => {
  const s = site(), api = createServer({ allowPrivate: true });
  const base = await listen(s), root = await listen(api);
  const browser = await chromium.launch();
  const step = async (name, fn) => { await fn(); console.log('ok   ' + name); };
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const axe = async (label) => { await page.evaluate(fs.readFileSync(require.resolve('axe-core'), 'utf8')); const v = await page.evaluate(() => axe.run({ preload: false }).then((r) => r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target).join(' ')}`))); assert.deepEqual(v, [], label); };

    await step('live audit through the UI', async () => {
      await page.goto(root); await page.waitForFunction(() => document.activeElement.id === 'url');
      await axe('start screen');
      await page.fill('#url', base + '/'); await page.check('#links'); await page.click('#run');
      await page.waitForFunction(() => /^Finished/.test(document.querySelector('#status').textContent));
      assert.match(await page.innerText('#findings'), /noindex directive/); assert.match(await page.innerText('#findings'), /links? broken|checked links? broken/);
      await axe('report'); if (shots) await page.screenshot({ path: path.join(ROOT, 'docs/report.png') });
    });
    await step('repeat audit shows the change since last time', async () => {
      await page.click('#run'); await page.waitForFunction(() => /Same score as/.test(document.querySelector('#delta').textContent));
    });
    await step('crawl, page switcher and duplicate titles', async () => {
      await page.selectOption('#max', '10'); await page.uncheck('#links'); await page.click('#run');
      await page.waitForFunction(() => /^Finished. 4 pages audited, 1 skipped/.test(document.querySelector('#status').textContent));
      assert.match(await page.innerText('#site'), /2 pages share the title/);
      await page.selectOption('#pages', '1'); assert.equal(await page.innerText('#page-title'), 'Shared title of two pages');
    });
    await step('category and status filters', async () => {
      await page.click('#cats button:has-text("Accessibility")'); await page.click('#tabs button:has-text("Passed")');
      assert.ok(await page.locator('.finding.pass').count() > 3); assert.equal(await page.locator('.finding.fail').count(), 0);
    });
    await step('exports download with real content', async () => {
      for (const [f, re] of [['html', /<!doctype html>/], ['csv', /"Page","Category"/], ['md', /# Website audit/], ['json', /"tool"/]]) {
        const [d] = await Promise.all([page.waitForEvent('download'), page.click(`[data-format=${f}]`)]); assert.match(fs.readFileSync(await d.path(), 'utf8'), re, f); }
    });
    await step('PDF: the report opens the print dialog and prints with styles', async () => {
      await page.evaluate(() => { window.printed = 0; new MutationObserver((m) => m.forEach((x) => x.addedNodes.forEach((n) => { if (n.id === 'print-frame') { const load = n.onload; n.onload = () => { n.contentWindow.print = () => { window.printed++; }; load(); }; } }))).observe(document.body, { childList: true }); });
      await page.click('[data-format=pdf]'); await page.waitForFunction(() => window.printed === 1);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#print-frame').contentDocument.querySelector('li')).borderLeftWidth), '5px');
    });
    await step('errors are explained', async () => {
      await page.fill('#url', 'http://127.0.0.1:1'); await page.click('#run'); await page.waitForSelector('#status.error'); assert.match(await page.innerText('#status'), /refused the connection/);
    });
    await step('offline file mode, sample, and mobile layout', async () => {
      await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href); assert.ok(await page.isHidden('#url')); assert.equal(await page.evaluate(() => document.activeElement.id), 'source');
      await page.click('#sample'); assert.match(await page.innerText('#status'), /^Source audited/); assert.ok(Number(await page.innerText('#score')) < 50);
      await page.setViewportSize({ width: 375, height: 800 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll'); await axe('mobile');
      if (shots) await page.screenshot({ path: path.join(ROOT, 'docs/mobile.png') });
    });
    await step('dark mode has sufficient contrast', async () => { await page.emulateMedia({ colorScheme: 'dark' }); await page.setViewportSize({ width: 1280, height: 900 }); await axe('dark'); });
    await step('browser and Node give identical findings', async () => {
      const html = await page.inputValue('#source');
      const strip = (r) => r.findings.map((f) => [f.id, f.status, f.detail]);
      const inBrowser = await page.evaluate((h) => WebAuditEngine.audit(new DOMParser().parseFromString(h, 'text/html'), { bytes: 1 }), html);
      assert.deepEqual(strip(inBrowser), strip(engine.audit(new JSDOM(html).window.document, { bytes: 1 })));
    });
    await step('rendered audit sees client-side content and measures contrast', async () => {
      const o = { allowPrivate: true, delay: 0, noSandbox };
      const find = (r, id) => r.findings.find((f) => f.id === id);
      const [src] = (await auditUrl(base + '/spa', o)).reports, [dom] = (await auditUrl(base + '/spa', { ...o, render: true })).reports;
      assert.equal(find(src, 'img-alt').status, 'na'); assert.equal(find(dom, 'img-alt').status, 'fail');
      const [home] = (await auditUrl(base + '/', { ...o, render: true })).reports; assert.equal(find(home, 'axe-color-contrast').status, 'fail'); assert.deepEqual(home.notes, []);
    });
    await step('switched-off protection is visible on the page', async () => {
      for (const [settings, flags] of [[{}, []], [{ allowPrivate: true, useProxy: true, noSandbox: true }, ['--allow-private', '--use-proxy', '--no-sandbox']]]) {
        const other = createServer(settings), at = await listen(other);
        try {
          await page.goto(at); await page.waitForFunction(() => document.activeElement.id === 'url');
          assert.equal(await page.isVisible('#risks'), flags.length > 0); assert.deepEqual(await page.locator('#risk-list code').allInnerTexts(), flags);
          for (const colorScheme of ['light', 'dark']) { await page.emulateMedia({ colorScheme }); await axe('risks ' + colorScheme); }
          if (process.env.SHOT && flags.length) await page.screenshot({ path: process.env.SHOT });
        } finally { other.closeAllConnections(); other.close(); }
      }
    });
    await step('a rendered page cannot reach the local network', async () => {
      const hits = [], inside = http.createServer((q, r) => { hits.push(q.url); r.end('x'); }), at = new URL(await listen(inside));
      const outside = http.createServer((q, r) => {
        if (q.url === '/redirect') { r.writeHead(302, { Location: at.origin + '/redirected' }); return r.end(); }
        r.setHeader('Content-Type', 'text/html');
        r.end(`<!doctype html><title>Hostile</title><img src="${at.origin}/direct"><img src="/redirect"><iframe src="/redirect"></iframe><script>new WebSocket("ws://${at.host}/socket")</script>`);
      }), from = new URL(await listen(outside));
      try {
        const page = await render(from.href, { noSandbox, permit: (h, p) => h === from.hostname && p === Number(from.port) });
        assert.match(page.html, /Hostile/); assert.deepEqual(hits, []);
        await render(from.href, { noSandbox, allowPrivate: true }); // the same page does reach it when the user allows that
        for (const p of ['/direct', '/redirected', '/socket']) assert.ok(hits.includes(p), p);
      } finally { for (const x of [inside, outside]) { x.closeAllConnections(); x.close(); } }
    });
    assert.deepEqual(errors, []);
    console.log('All browser tests passed');
  } finally { await browser.close(); for (const x of [s, api]) { x.closeAllConnections(); x.close(); } }
})().catch((e) => { console.error('FAIL ' + e.stack); process.exit(1); });
