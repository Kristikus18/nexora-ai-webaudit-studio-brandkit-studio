'use strict';
const { JSDOM, VirtualConsole } = require('jsdom');
const engine = require('../js/engine.js');
const { fetchUrl, decode, checkUrl, isPrivateAddress, FetchError } = require('./fetch.js');
const { parseRobots, check } = require('./robots.js');
const renderer = require('./render.js');

const MAX_PAGES = 50, MAX_LINKS = 60;
const parse = (html, url) => new JSDOM(html, { url, virtualConsole: new VirtualConsole() }); // scripts never run

function auditHtml(html, context = {}) {
  const dom = parse(html, context.finalUrl || 'about:blank');
  try { return engine.audit(dom.window.document, { bytes: Buffer.byteLength(html), ...context }); } finally { dom.window.close(); }
}

async function siteFiles(origin, options) {
  let robots = { groups: [], sitemaps: [] }, found = false;
  try {
    const r = await fetchUrl(origin + '/robots.txt', { ...options, maxBytes: 500_000 });
    if (r.status === 200 && !/^\s*</.test(r.body.toString('utf8', 0, 200))) { robots = parseRobots(r.body.toString('utf8')); found = true; }
  } catch { /* a missing robots.txt means everything is allowed */ }
  let sitemap = { found: robots.sitemaps.length > 0, url: robots.sitemaps[0] || null };
  if (!sitemap.found) {
    try {
      const r = await fetchUrl(origin + '/sitemap.xml', { ...options, maxBytes: 2000 });
      if (r.status === 200 && /<(urlset|sitemapindex)/i.test(r.body.toString('utf8'))) sitemap = { found: true, url: origin + '/sitemap.xml' };
    } catch { /* reported as missing */ }
  }
  return { robots, found, sitemap };
}

async function pool(items, size, work) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => { while (queue.length) await work(queue.shift()); }));
}

async function checkLinks(urls, options, cache) {
  const list = urls.slice(0, MAX_LINKS);
  await pool(list.filter((u) => !cache.has(u)), 6, async (url) => {
    try {
      let r = await fetchUrl(url, { ...options, method: 'HEAD', timeout: 8000 });
      if (r.status >= 400) r = await fetchUrl(url, { ...options, maxBytes: 0, timeout: 8000 }); // many servers mishandle HEAD
      cache.set(url, { url, status: r.status });
    } catch (e) { cache.set(url, { url, status: 0, error: e.message }); }
  });
  return list.map((u) => cache.get(u));
}

function linksOf(doc, base) {
  const out = new Set();
  for (const a of doc.querySelectorAll('a[href]')) {
    try { const u = new URL(a.getAttribute('href'), base); u.hash = ''; if (/^https?:$/.test(u.protocol)) out.add(u.href); } catch { /* invalid href */ }
  }
  return Array.from(out);
}

/**
 * Audits one URL, or follows same-origin links up to maxPages.
 * onEvent receives {type: 'progress' | 'report' | 'skipped', ...}.
 */
async function auditUrl(start, opts = {}, onEvent = () => {}) {
  const options = { allowPrivate: !!opts.allowPrivate, useProxy: !!opts.useProxy, noSandbox: !!opts.noSandbox, permit: opts.permit, signal: opts.signal };
  const maxPages = Math.min(Math.max(Number(opts.maxPages) || 1, 1), MAX_PAGES);
  const first = checkUrl(start, options);
  const queue = [first.href], seen = new Set(queue), done = new Set(), cache = new Map(), reports = [], skipped = [];
  let origin = null, files = null;
  const skip = (url, reason) => { skipped.push({ url, reason }); onEvent({ type: 'skipped', url, reason }); };

  while (queue.length && reports.length < maxPages) {
    options.signal?.throwIfAborted();
    const url = queue.shift();
    const initial = !origin;
    if (!initial && !check(files.robots, 'webauditstudio', new URL(url).pathname + new URL(url).search).allowed) { skip(url, 'Blocked by robots.txt'); continue; }
    onEvent({ type: 'progress', url, done: reports.length, max: maxPages });
    let page;
    try { page = await fetchUrl(url, options); } catch (e) { if (initial || options.signal?.aborted) throw e; skip(url, e.message); continue; }
    const final = new URL(page.finalUrl); final.hash = '';
    if (initial) { origin = final.origin; files = await siteFiles(origin, options); }
    else if (final.origin !== origin) { skip(url, 'Redirects to another site'); continue; }
    if (done.has(final.href)) continue;
    done.add(final.href); seen.add(final.href);
    const type = page.headers['content-type'] || '';
    if (type && !/html/i.test(type)) { if (initial) throw new FetchError('NOT_HTML', `This address returns ${type.split(';')[0]}, not a web page`); skip(url, 'Not HTML'); continue; }

    let html = decode(page.body, type), axe = null, renderError = null;
    const bytes = page.body.length;
    if (opts.render) {
      try { ({ html, axe } = await renderer.render(final.href, options)); } catch (e) { if (options.signal?.aborted) throw e; renderError = e.message.split('\n')[0]; }
    }
    const dom = parse(html, final.href);
    try {
      const doc = dom.window.document;
      const links = linksOf(doc, doc.baseURI);
      const verdict = check(files.robots, 'googlebot', final.pathname + final.search);
      let report = engine.audit(doc, {
        url, finalUrl: final.href, status: page.status, headers: page.headers, redirects: page.redirects, bytes,
        robots: { found: files.found, ...verdict }, sitemap: files.sitemap, rendered: Boolean(axe),
        isPrivateHost: /^(localhost|\[::1\])$/.test(final.hostname) || (/^[\d.]+$/.test(final.hostname) && isPrivateAddress(final.hostname)),
        links: opts.checkLinks ? await checkLinks(links, options, cache) : null,
      });
      report.timeMs = page.timeMs;
      report.notes = [];
      if (page.truncated) report.notes.push('The page is larger than 5 MB. Only the first 5 MB were audited.');
      if (opts.checkLinks && links.length > MAX_LINKS) report.notes.push(`The page has ${links.length} links. The first ${MAX_LINKS} were checked.`);
      if (renderError) report.notes.push(`The browser could not render this page, so its source was audited instead: ${renderError}`);
      if (axe) report = engine.extend(report, renderer.axeFindings(axe, report.findings));
      reports.push(report);
      onEvent({ type: 'report', report });
      for (const l of links) if (maxPages > 1 && !seen.has(l) && new URL(l).origin === origin && !/\.(pdf|zip|jpe?g|png|gif|webp|svg|mp4|mp3|docx?|xlsx?|css|js|xml)$/i.test(new URL(l).pathname)) { seen.add(l); queue.push(l); }
    } finally { dom.window.close(); }
    if (queue.length && reports.length < maxPages) await new Promise((r) => setTimeout(r, opts.delay ?? 250));
  }
  return { reports, skipped };
}

module.exports = { auditUrl, auditHtml, MAX_PAGES };
