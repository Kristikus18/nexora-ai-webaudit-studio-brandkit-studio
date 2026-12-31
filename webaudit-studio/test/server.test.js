'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const http = require('node:http');
const { execFile } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { fetchUrl, checkUrl, isPrivateAddress, decode } = require('../server/fetch.js');
const { parseRobots, check } = require('../server/robots.js');
const { auditUrl } = require('../server/audit.js');
const { createServer } = require('../server/server.js');
const { openGateway } = require('../server/gateway.js');
const { site, listen } = require('./site.js');

const local = { allowPrivate: true, delay: 0 };
let s, base;
test.before(async () => { s = site(); base = await listen(s); });
test.after(() => { s.closeAllConnections(); s.close(); });

test('private and special addresses are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '224.0.0.1']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
});
test('unsafe URLs are refused in every spelling', () => {
  for (const u of ['http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://localhost/', 'http://a.localhost/', 'http://localhost./', 'http://printer.local/', 'http://metadata.google.internal/', 'https://example.com:22/', 'ftp://example.com/', 'file:///etc/passwd', 'http://a:b@example.com/', 'nonsense']) assert.throws(() => checkUrl(u), undefined, u);
  assert.equal(checkUrl('https://example.com/a').href, 'https://example.com/a');
});
test('a public name that resolves to a private address is refused', async (t) => {
  t.mock.method(dns, 'lookup', (h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]));
  await assert.rejects(fetchUrl('http://rebind.example/'), /private address/);
});
test('a redirect into the private network is refused', async (t) => {
  const real = http.request;
  t.mock.method(http, 'request', (url, opts, cb) => real(base + '/redirect-target', { ...opts, lookup: undefined }, (res) => { res.statusCode = 302; res.headers.location = 'http://169.254.169.254/latest/meta-data/'; cb(res); }));
  await assert.rejects(fetchUrl('http://public.example/'), /169\.254\.169\.254 is a private address/);
});
test('redirects are followed, counted and limited', async () => {
  const r = await fetchUrl(base + '/hop', local);
  assert.equal(r.finalUrl, base + '/about'); assert.equal(r.redirects.length, 2);
  await assert.rejects(fetchUrl(base + '/loop', local), /redirects/);
});
test('body limit applies after decompression', async () => {
  const r = await fetchUrl(base + '/bomb', local);
  assert.equal(r.truncated, true); assert.equal(r.body.length, 5_000_000);
});
test('charset from the header is respected', async () => { const r = await fetchUrl(base + '/latin', local); assert.match(decode(r.body, r.headers['content-type']), /Café/); });

test('robots.txt: longest match, wildcards, groups', () => {
  const r = parseRobots('User-agent: a\nUser-agent: b\nDisallow: /x\nAllow: /x/ok\n\nUser-agent: *\nDisallow: /*.pdf$\nDisallow:\nSitemap: https://e/s.xml');
  assert.equal(check(r, 'b', '/x/1').allowed, false); assert.equal(check(r, 'b', '/x/ok').allowed, true);
  assert.equal(check(r, 'z', '/a.pdf').allowed, false); assert.equal(check(r, 'z', '/a.pdf?x').allowed, true); assert.equal(check(r, 'a', '/a.pdf').allowed, true);
  assert.deepEqual(r.sitemaps, ['https://e/s.xml']);
  const evil = parseRobots('User-agent: *\nDisallow: /' + '*a'.repeat(3000) + '$'); const t = Date.now(); check(evil, 'z', '/' + 'a'.repeat(5000) + 'b'); assert.ok(Date.now() - t < 500);
});

test('single page audit uses response data', async () => {
  const { reports: [r] } = await auditUrl(base + '/', { ...local, checkLinks: true });
  const f = Object.fromEntries(r.findings.map((x) => [x.id, x]));
  assert.equal(f.indexable.status, 'fail'); assert.equal(f.nosniff.status, 'pass'); assert.equal(f.csp.status, 'warn'); assert.equal(f.sitemap.status, 'pass'); assert.equal(f.https.status, 'info'); assert.equal(f.compression.status, 'pass');
  assert.equal(f['broken-links'].status, 'fail'); assert.ok(f['broken-links'].evidence.some((e) => e.includes('/gone')));
});
test('crawl stays on site, obeys robots.txt and skips files', async () => {
  const { reports, skipped } = await auditUrl(base + '/', { ...local, maxPages: 10 });
  assert.deepEqual(reports.map((r) => new URL(r.url).pathname), ['/', '/about', '/twin', '/gone']);
  assert.deepEqual(skipped.map((x) => x.reason), ['Blocked by robots.txt']);
  assert.equal(require('../js/engine.js').site(reports).duplicateTitles[0].urls.length, 2);
});
test('non-HTML and unreachable targets give readable errors', async () => {
  await assert.rejects(auditUrl(base + '/json', local), /not a web page/);
  await assert.rejects(auditUrl('http://127.0.0.1:1/', local), /refused the connection/);
});

test('local API rejects other hosts, other origins and wrong types', async () => {
  const api = createServer({ allowPrivate: true }); const root = await listen(api); const port = new URL(root).port;
  const post = (headers, body = JSON.stringify({ url: base + '/about' })) => new Promise((ok, no) => { const q = http.request(root + '/api/audit', { method: 'POST', headers }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ok({ status: r.statusCode, body: b })); }); q.on('error', no); q.end(body); });
  const good = { Origin: root, 'Content-Type': 'application/json' };
  try {
    assert.equal((await post({ ...good, Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await post({ ...good, 'Content-Type': 'text/plain' })).status, 403);
    assert.equal((await post({ ...good, Host: 'evil.example' })).status, 403);
    assert.equal((await post(good, '[')).status, 400); assert.equal((await post(good, 'null')).status, 400);
    assert.equal((await post({ ...good, Origin: `http://localhost:${port}`, Host: `localhost:${port}` })).status, 200);
    const lines = (await post(good)).body.trim().split('\n').map(JSON.parse);
    assert.deepEqual(lines.map((l) => l.type), ['progress', 'report', 'done']);
    for (const p of ['/package.json', '/js/../package.json', '/%2e%2e/etc/passwd']) assert.equal((await fetch(root + p)).status, 404, p);
  } finally { api.closeAllConnections(); api.close(); }
});

test('CLI writes reports, compares and sets exit codes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webaudit-'));
  const run = (...args) => new Promise((ok) => execFile(process.execPath, [path.join(__dirname, '../bin/webaudit.js'), ...args], (e, out, err) => ok({ code: e ? e.code : 0, out, err })));
  try {
    const json = path.join(dir, 'a.json');
    const a = await run(base + '/about', '--allow-private', '--out', json, '--out', path.join(dir, 'a.html'), '--fail-under', '99');
    assert.equal(a.code, 1, a.err); assert.ok(fs.existsSync(path.join(dir, 'a.html')));
    const b = await run(base + '/about', '--allow-private', '--baseline', json); assert.equal(b.code, 0); assert.match(b.out, /score \+0/);
    assert.equal((await run('http://127.0.0.1/')).code, 2); assert.equal((await run('x.html', '--fail-under', 'abc')).code, 2);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('the rendering gateway refuses private targets and passes permitted ones', async () => {
  const at = new URL(base), gate = await openGateway({ permit: (h, p) => h === at.hostname && p === Number(at.port) });
  const proxy = new URL(gate.address);
  const plain = (path) => new Promise((ok, no) => http.get({ host: proxy.hostname, port: proxy.port, path }, (r) => { r.resume(); r.on('end', () => ok(r.statusCode)); }).on('error', no));
  const tunnel = (path) => new Promise((ok, no) => { const q = http.request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path }); q.on('connect', (r, sock) => { sock.destroy(); ok(r.statusCode); }); q.on('error', no); q.end(); });
  const lookup = dns.lookup;
  try {
    assert.equal(await plain(base + '/about'), 200); assert.equal(await tunnel(at.host), 200);
    for (const u of ['http://127.0.0.1:80/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://localhost/', 'http://example.com:22/', '/about']) assert.equal(await plain(u), 403, u);
    for (const h of ['127.0.0.1:443', '10.0.0.1:443', '[::1]:443', 'router.local:443', 'example.com:25', 'nonsense:x']) assert.equal(await tunnel(h), 403, h);
    dns.lookup = (h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]); // a public name that points inside
    assert.equal(await plain('http://rebind.example/'), 502);
    await assert.rejects(tunnel('rebind.example:443'));
  } finally { dns.lookup = lookup; await gate.close(); }
});

test('--use-proxy without a proxy is refused instead of skipping the checks', async () => {
  const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'], saved = names.map((n) => process.env[n]);
  names.forEach((n) => delete process.env[n]);
  try { await assert.rejects(fetchUrl('http://example.com/', { useProxy: true }), { code: 'PROXY' }); } finally { names.forEach((n, i) => { if (saved[i] !== undefined) process.env[n] = saved[i]; }); }
});

test('page text cannot control the terminal', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'webaudit-')), 'x.html');
  fs.writeFileSync(file, '<title>\u001b]0;owned\u0007\u001b[2J</title><html lang="\u001b[31mzz">');
  try {
    const out = await new Promise((ok) => execFile(process.execPath, [path.join(__dirname, '../bin/webaudit.js'), file], (e, a, b) => ok(a + b)));
    assert.match(out, /Score/); assert.doesNotMatch(out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  } finally { fs.rmSync(path.dirname(file), { recursive: true }); }
});

test('page text cannot break a Markdown table', () => {
  const report = require('../js/report.js'), { auditHtml } = require('../server/audit.js');
  const r = auditHtml('<title>x</title>'); r.findings[0] = { ...r.findings[0], status: 'fail', detail: 'a \\| b | c' };
  assert.ok(report.toMarkdown(r).includes('a \\\\\\| b \\| c'));
});

test('options that switch protection off are announced, one by one and together', async () => {
  const { activeRisks } = require('../server/risks.js'), page = path.join(__dirname, '../index.html');
  const all = { allowPrivate: true, useProxy: true, noSandbox: true };
  assert.deepEqual(activeRisks({}), []); assert.deepEqual(activeRisks(all).map((r) => r.flag), ['--allow-private', '--use-proxy', '--no-sandbox']);
  const cli = (...args) => new Promise((ok) => execFile(process.execPath, [path.join(__dirname, '../bin/webaudit.js'), page, ...args], (e, out, err) => ok({ out, err })));
  const [safe, ...risky] = await Promise.all([cli(), cli('--allow-private'), cli('--use-proxy'), cli('--no-sandbox'), cli('--allow-private', '--use-proxy', '--no-sandbox')]);
  assert.doesNotMatch(safe.err, /WARNING/); assert.deepEqual(risky.map((r) => r.err.match(/WARNING --/g)?.length), [1, 1, 1, 3]);
  assert.ok(risky.every((r) => !/WARNING/.test(r.out)), 'warnings stay out of the result');
  for (const [settings, count] of [[{}, 0], [all, 3]]) {
    const api = createServer(settings), root = await listen(api);
    try { assert.equal((await (await fetch(root + '/api/info')).json()).risks.length, count); } finally { api.closeAllConnections(); api.close(); }
  }
});

test('only scripts that the browser runs count as delaying the page', () => {
  const { auditHtml } = require('../server/audit.js');
  const status = (tag) => auditHtml(`<!doctype html><html lang="en"><head><title>Scripts</title>${tag}</head><body></body></html>`).findings.find((f) => f.id === 'blocking-scripts').status;
  for (const a of ['', 'type=""', 'type="text/javascript"', 'type="Application/JavaScript"', 'type=" text/javascript "']) assert.equal(status(`<script src="a.js" ${a}></script>`), 'warn', a);
  for (const a of ['async', 'defer', 'type="module"', 'nomodule', 'type="text/plain"', 'type="o/js-lzls"', 'type="text/javascript-blocked"', 'type="application/json"']) assert.equal(status(`<script src="a.js" ${a}></script>`), 'pass', a);
});
