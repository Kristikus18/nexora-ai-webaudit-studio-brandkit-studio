'use strict';
/* Optional: load the page in Chromium, then run axe-core on the rendered DOM. */
const { assertPublicHost, USER_AGENT } = require('./fetch.js');

function load() {
  try { return require('playwright'); } catch { return null; }
}

const SEVERITY = { critical: 'critical', serious: 'high', moderate: 'medium', minor: 'low' };
/** axe rules that repeat one of our own checks; reported only if ours found nothing. */
const SAME = {
  'image-alt': 'img-alt', label: 'control-name', 'select-name': 'control-name', 'button-name': 'button-name', 'input-button-name': 'button-name', 'input-image-alt': 'button-name',
  'link-name': 'link-name', 'html-has-lang': 'lang', 'html-lang-valid': 'lang', 'meta-viewport': 'zoom', 'heading-order': 'heading-order', 'empty-heading': 'heading-order',
  'frame-title': 'frame-title', 'landmark-one-main': 'landmark', 'landmark-no-duplicate-main': 'landmark', 'page-has-heading-one': 'h1', 'document-title': 'title', tabindex: 'tabindex',
  'aria-roles': 'aria', 'aria-valid-attr-value': 'aria', 'aria-hidden-focus': 'hidden-focus', 'duplicate-id-aria': 'duplicate-id', 'video-caption': 'media', 'no-autoplay-audio': 'media',
};

async function render(url, options) {
  const playwright = load();
  if (!playwright) throw new Error('Rendered audits need Playwright: npm install playwright && npx playwright install chromium');
  const proxy = options.useProxy && (process.env.HTTPS_PROXY || process.env.https_proxy);
  const browser = await playwright.chromium.launch(proxy ? { proxy: { server: proxy } } : {});
  const stop = () => browser.close().catch(() => {});
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, bypassCSP: true, extraHTTPHeaders: { 'X-Audit-Client': USER_AGENT } });
    const page = await context.newPage();
    // Subresources get the same address rules as the page itself.
    await context.route('**/*', async (route) => {
      try { await assertPublicHost(route.request().url(), options); await route.continue(); } catch { await route.abort('blockedbyclient').catch(() => {}); }
    });
    await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => {});
    const html = await page.content();
    await page.evaluate(require('axe-core').source);
    const axe = await page.evaluate(() => globalThis.axe.run(document, { resultTypes: ['violations', 'incomplete'] }));
    return { html, axe };
  } finally { options.signal?.removeEventListener('abort', stop); await stop(); }
}

function axeFindings(axe, findings) {
  const own = new Map(findings.map((f) => [f.id, f.status]));
  const wcag = (tags) => { const t = tags.find((x) => /^wcag\d{3,}$/.test(x)); return t ? `${t[4]}.${t[5]}.${t.slice(6)}` : null; };
  const convert = (v, status) => ({
    id: 'axe-' + v.id, category: 'a11y', severity: SEVERITY[v.impact] || 'medium', title: v.help, wcag: wcag(v.tags), status,
    detail: status === 'info' ? `axe-core could not decide for ${v.nodes.length} element(s); check by hand` : `${v.nodes.length} element(s) found by axe-core in the rendered page`,
    fix: `${v.description}. Details: ${v.helpUrl}`,
    evidence: v.nodes.slice(0, 8).map((n) => n.html.replace(/\s+/g, ' ').slice(0, 180)), evidenceTotal: v.nodes.length,
  });
  const fresh = (v) => !(SAME[v.id] && /^(fail|warn)$/.test(own.get(SAME[v.id])));
  return axe.violations.filter(fresh).map((v) => convert(v, 'fail')).concat(axe.incomplete.filter(fresh).map((v) => convert(v, 'info')));
}

module.exports = { render, axeFindings, available: () => Boolean(load()) };
