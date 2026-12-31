'use strict';
/* A small website used by the unit and browser tests. */
const http = require('node:http');
const zlib = require('node:zlib');
const page = (title, body, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width">${head}</head><body><main><h1>${title}</h1>${body}</main></body></html>`;
function site() {
  return http.createServer((req, res) => {
    const send = (code, body, headers = {}) => { res.writeHead(code, { 'Content-Type': 'text/html', ...headers }); res.end(req.method === 'HEAD' ? undefined : body); };
    switch (req.url) {
      case '/': return send(200, zlib.gzipSync(page('Fixture shop for audits', '<a href="/about">About us</a><a href="/twin#x">Twin</a><a href="/private/x">Private</a><a href="/gone">Gone</a><a href="/file.pdf">Brochure</a><p style="color:#aaa;background:#fff">Pale text</p>')), { 'Content-Encoding': 'gzip', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' });
      case '/about': return send(200, page('Shared title of two pages', '<a href="/">Home page</a>'));
      case '/twin': return send(200, page('Shared title of two pages', ''));
      case '/spa': return send(200, page('Client rendered page here', '<div id="r"></div><script>document.getElementById("r").innerHTML="<img src=x><h2>Added by script</h2>"</script>'));
      case '/hop': return send(302, '', { Location: '/hop2' });
      case '/hop2': return send(302, '', { Location: '/about' });
      case '/loop': return send(302, '', { Location: '/loop' });
      case '/latin': return send(200, Buffer.from('<title>Caf\xe9 in Vienna, Austria</title>', 'latin1'), { 'Content-Type': 'text/html; charset=iso-8859-1' });
      case '/bomb': return send(200, zlib.gzipSync(Buffer.alloc(30_000_000, 32)), { 'Content-Encoding': 'gzip' });
      case '/json': return send(200, '{}', { 'Content-Type': 'application/json' });
      case '/no-head': return req.method === 'HEAD' ? send(405, '') : send(200, 'ok');
      case '/robots.txt': return send(200, 'User-agent: *\nDisallow: /private/\nSitemap: http://example.com/s.xml', { 'Content-Type': 'text/plain' });
      default: return send(404, page('Not found', ''));
    }
  });
}
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
module.exports = { site, listen };
