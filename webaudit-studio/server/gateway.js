'use strict';
/*
 * A small proxy on 127.0.0.1 that carries all traffic of the rendering browser.
 * Checking requests inside the browser is not enough: redirects and WebSockets
 * bypass request interception, and Chromium resolves names a second time. Here
 * every connection passes the rules of fetch.js, and the checked address is the
 * one that is connected to.
 */
const http = require('node:http');
const net = require('node:net');
const { checkUrl, safeLookup } = require('./fetch.js');

const HOP = ['connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const TIMEOUT = 20_000;

/** permit(host, port) is for tests only: it lets one local fixture act as a public site. */
async function openGateway({ permit = () => false } = {}) {
  const sockets = new Set();
  const track = (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => s.destroy()); s.setTimeout(TIMEOUT, () => s.destroy()); return s; };
  const target = (value) => {
    const url = new URL(value), host = url.hostname.replace(/^\[|\]$/g, ''), port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    if (permit(host, port)) return { url, host, port };
    checkUrl(value);
    return { url, host, port, lookup: safeLookup };
  };

  const server = http.createServer((req, res) => {
    const refuse = (code) => { if (!res.headersSent) res.writeHead(code); res.end(); };
    let to;
    try { to = target(req.url); if (to.url.protocol !== 'http:') throw new Error('Only http'); } catch { return refuse(403); }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.includes(k)));
    const out = http.request({ host: to.host, port: to.port, lookup: to.lookup, method: req.method, path: to.url.pathname + to.url.search, headers: { ...headers, host: to.url.host }, agent: false, timeout: TIMEOUT }, (r) => {
      res.writeHead(r.statusCode, Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.includes(k))));
      r.on('error', () => res.destroy());
      r.pipe(res);
    });
    out.on('timeout', () => out.destroy());
    out.on('error', () => refuse(502));
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  server.on('connection', track);
  server.on('connect', (req, client, head) => {
    let to;
    try { to = target('https://' + req.url); } catch { return client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); }
    const remote = track(net.connect({ host: to.host, port: to.port, lookup: to.lookup }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      remote.write(head);
      remote.pipe(client).pipe(remote);
    }));
    remote.on('close', () => client.destroy());
    client.on('close', () => remote.destroy());
  });
  server.on('clientError', (e, socket) => socket.destroy());
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return {
    address: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((ok) => { server.close(ok); for (const s of sockets) s.destroy(); }),
  };
}

module.exports = { openGateway };
