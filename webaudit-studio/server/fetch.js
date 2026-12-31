'use strict';
/*
 * Fetches public web pages without becoming a tunnel into the local network.
 * Every hop is checked: scheme, credentials, port, and every address the host
 * resolves to. The checked address is the one the socket connects to, so a DNS
 * answer that changes between check and use cannot redirect the request.
 */
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const { VERSION } = require('../js/engine.js');

const USER_AGENT = `WebAuditStudio/${VERSION}`;
const LIMITS = { bytes: 5_000_000, timeout: 15_000, redirects: 5 };
const PORTS = new Set(['', '80', '443', '8080', '8443']);

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
// Only 2000::/3 is globally routable IPv6; tunnelling and documentation ranges inside it are excluded too.
for (const [a, p] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) blocked.addSubnet(a, p, 'ipv6');
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

class FetchError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  if (net.isIPv6(ip)) return !globalV6.check(ip, 'ipv6') || blocked.check(ip, 'ipv6');
  return true;
}

function checkUrl(value, { allowPrivate = false } = {}) {
  let url;
  try { url = new URL(value); } catch { throw new FetchError('BAD_URL', 'Enter a full address such as https://example.com'); }
  if (!/^https?:$/.test(url.protocol)) throw new FetchError('BAD_URL', 'Only http and https addresses can be audited');
  if (url.username || url.password) throw new FetchError('BAD_URL', 'Remove the user name and password from the address');
  if (!allowPrivate) {
    if (!PORTS.has(url.port)) throw new FetchError('BLOCKED', `Port ${url.port} is not allowed. Start with --allow-private to audit development servers`);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if ((net.isIP(host) && isPrivateAddress(host)) || /(^|\.)(localhost|local|internal|home\.arpa)\.?$/i.test(host)) throw privateError(host);
  }
  return url;
}

const privateError = (host) => new FetchError('BLOCKED', `${host} is a private address. Start with --allow-private to audit local sites`);

/** dns.lookup replacement that refuses private results. */
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return callback(new FetchError('DNS', `Could not find ${hostname}`));
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) return callback(privateError(hostname));
    return options.all ? callback(null, list) : callback(null, list[0].address, list[0].family);
  });
}

/** For callers that open their own connections (the rendered mode). */
async function assertPublicHost(value, options) {
  const url = checkUrl(value, options);
  if (options.allowPrivate || options.useProxy) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(host)) await new Promise((ok, no) => safeLookup(host, { all: true }, (e) => (e ? no(e) : ok())));
}

/** Without a proxy, --use-proxy would connect directly and skip the address checks. */
function assertProxy() {
  if (!['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].some((k) => process.env[k])) throw new FetchError('PROXY', '--use-proxy needs HTTP_PROXY or HTTPS_PROXY in the environment');
}

function requestOnce(url, { method = 'GET', allowPrivate, useProxy, signal, maxBytes = LIMITS.bytes, headers }) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const opts = { method, signal, headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,*/*;q=0.5', 'Accept-Encoding': 'gzip, br', ...headers } };
    // Behind a proxy the proxy resolves names, so address pinning cannot apply.
    if (useProxy) opts.agent = new mod.Agent({ proxyEnv: process.env });
    else if (!allowPrivate) opts.lookup = safeLookup;
    const req = mod.request(url, opts, (res) => {
      const enc = (res.headers['content-encoding'] || '').toLowerCase();
      const flat = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]));
      const base = { status: res.statusCode, headers: flat };
      if (method === 'HEAD' || (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) || maxBytes === 0) { res.destroy(); return resolve({ ...base, body: Buffer.alloc(0), truncated: false }); }
      let stream = res;
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = []; let size = 0, done = false;
      const finish = (truncated) => { if (!done) { done = true; resolve({ ...base, body: Buffer.concat(chunks), truncated }); } };
      // The limit applies to decompressed bytes, so a compression bomb stops here too.
      stream.on('data', (c) => { if (done) return; size += c.length; if (size > maxBytes) { chunks.push(c.subarray(0, c.length - (size - maxBytes))); finish(true); req.destroy(); } else chunks.push(c); });
      stream.on('end', () => finish(false));
      stream.on('error', (e) => { if (!done) reject(new FetchError('NETWORK', e.message)); });
      res.on('error', (e) => { if (!done) reject(new FetchError('NETWORK', e.message)); });
    });
    req.on('error', reject);
    req.end();
  });
}

const readable = (e, url) => {
  if (e instanceof FetchError) return e;
  if (e.cause instanceof FetchError) return e.cause;
  if (e.name === 'AbortError' || e.name === 'TimeoutError' || e.code === 'ABORT_ERR') return new FetchError('TIMEOUT', `${url.host} did not answer in time, or the audit was stopped`);
  const text = { ECONNREFUSED: 'refused the connection', ECONNRESET: 'closed the connection', CERT_HAS_EXPIRED: 'has an expired certificate', DEPTH_ZERO_SELF_SIGNED_CERT: 'uses a self-signed certificate', ERR_TLS_CERT_ALTNAME_INVALID: 'has a certificate for a different host' }[e.code];
  return new FetchError(e.code || 'NETWORK', text ? `${url.host} ${text}` : `Could not load ${url.host}: ${e.message}`);
};

async function fetchUrl(value, options = {}) {
  if (options.useProxy) assertProxy();
  const started = performance.now();
  const timeout = AbortSignal.timeout(options.timeout || LIMITS.timeout);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let url = checkUrl(value, options);
  const redirects = [];
  for (;;) {
    let res;
    try { res = await requestOnce(url, { ...options, signal }); } catch (e) { throw readable(e, url); }
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      if (redirects.length >= LIMITS.redirects) throw new FetchError('REDIRECTS', `More than ${LIMITS.redirects} redirects`);
      redirects.push({ status: res.status, from: url.href });
      let next;
      try { next = new URL(res.headers.location, url); } catch { throw new FetchError('REDIRECTS', 'The site redirects to an invalid address'); }
      url = checkUrl(next.href, options);
      continue;
    }
    return { ...res, url: value, finalUrl: url.href, redirects, timeMs: Math.round(performance.now() - started) };
  }
}

function decode(body, contentType) {
  const pick = (contentType || '').match(/charset=["']?([\w-]+)/i) || body.subarray(0, 2048).toString('latin1').match(/<meta[^>]+charset=["']?([\w-]+)/i);
  try { return new TextDecoder(pick ? pick[1] : 'utf-8').decode(body); } catch { return new TextDecoder().decode(body); }
}

module.exports = { fetchUrl, checkUrl, safeLookup, assertPublicHost, isPrivateAddress, decode, FetchError, USER_AGENT };
