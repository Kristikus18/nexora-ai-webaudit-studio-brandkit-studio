'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { VERSION } = require('../js/engine.js');
const { auditUrl, MAX_PAGES } = require('./audit.js');
const renderer = require('./render.js');
const { activeRisks, warnRisks } = require('./risks.js');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const STATIC = new Map([['/', 'index.html']]);
for (const dir of ['js', 'css', 'fonts']) for (const f of fs.readdirSync(path.join(ROOT, dir))) if (TYPES[path.extname(f)]) STATIC.set(`/${dir}/${f}`, `${dir}/${f}`);
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const MAX_RUNNING = 2;

function createServer(settings = {}) {
  let running = 0;
  const server = http.createServer(async (req, res) => {
    const json = (code, data) => { res.writeHead(code, { ...HEADERS, 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    const port = server.address().port;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // A foreign Host header means DNS rebinding; a foreign Origin means another website is calling.
    if (!hosts.includes(req.headers.host)) return json(403, { error: 'Unknown host' });
    if (req.method === 'GET' && req.url === '/api/info') return json(200, { version: VERSION, render: renderer.available(), risks: activeRisks(settings), maxPages: MAX_PAGES });
    if (req.method === 'GET' || req.method === 'HEAD') {
      const file = STATIC.get(req.url.split('?')[0]);
      if (!file) return json(404, { error: 'Not found' });
      res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[path.extname(file)] });
      return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(path.join(ROOT, file)));
    }
    if (req.method !== 'POST' || req.url !== '/api/audit') return json(404, { error: 'Not found' });
    if (!hosts.some((h) => req.headers.origin === `http://${h}`) || !/^application\/json/.test(req.headers['content-type'] || '')) return json(403, { error: 'Requests must come from the WebAudit page' });
    let raw = '', body;
    for await (const c of req) { raw += c; if (raw.length > 10_000) { json(413, { error: 'Request too large' }); return req.destroy(); } }
    try { body = JSON.parse(raw); } catch { return json(400, { error: 'Invalid JSON' }); }
    if (!body || typeof body.url !== 'string') return json(400, { error: 'Enter an address' });
    if (running >= MAX_RUNNING) return json(429, { error: 'Two audits are already running. Wait for one to finish' });
    running++;
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson' });
    const send = (e) => { if (!res.destroyed) res.write(JSON.stringify(e) + '\n'); };
    try {
      const { skipped } = await auditUrl(body.url, { maxPages: body.maxPages, checkLinks: body.checkLinks === true, render: body.render === true, allowPrivate: settings.allowPrivate, useProxy: settings.useProxy, noSandbox: settings.noSandbox, signal: abort.signal }, send);
      send({ type: 'done', skipped: skipped.length });
    } catch (e) { send({ type: 'error', error: e.message }); } finally { running--; res.end(); }
  });
  return server;
}

if (require.main === module) {
  const { values } = require('node:util').parseArgs({ options: { port: { type: 'string', default: '8766' }, 'allow-private': { type: 'boolean' }, 'use-proxy': { type: 'boolean' }, 'no-sandbox': { type: 'boolean' } } });
  const settings = { allowPrivate: values['allow-private'], useProxy: values['use-proxy'], noSandbox: values['no-sandbox'] };
  createServer(settings).listen(Number(values.port), '127.0.0.1', function () {
    console.log(`WebAudit Studio: http://127.0.0.1:${this.address().port}`);
    warnRisks(settings);
  });
}
module.exports = { createServer };
