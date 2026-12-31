(function () {
  'use strict';
  const engine = globalThis.WebAuditEngine, R = globalThis.WebAuditReport;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined)); return n; };
  const SAMPLE = '<!doctype html>\n<html>\n<head>\n<title>Home</title>\n<meta name="robots" content="noindex">\n<meta name="viewport" content="width=device-width, user-scalable=no">\n<link rel="canonical" href="/">\n</head>\n<body>\n<h1>Design for independent businesses</h1>\n<h3>Our work</h3>\n<img src="logo.png">\n<a href="/work"><img src="work.jpg" alt=""></a>\n<a href="/more">Read more</a>\n<button><svg aria-hidden="true"></svg></button>\n<form action="http://example.com/send"><input type="email" placeholder="Email"><input type="submit"></form>\n</body>\n</html>';
  const STORE = 'webaudit.history.v1';
  let reports = [], current = 0, status = 'open', category = null, controller = null, live = false;

  function say(message, error) { $('status').textContent = message; $('status').classList.toggle('error', !!error); }

  // ------------------------------------------------------------- history
  function history() { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } }
  function remember(report) {
    if (!report.url) return null;
    const h = history(), before = h[report.url] || null;
    h[report.url] = { date: report.date, score: report.score, findings: report.findings.map(({ id, status: s, title }) => ({ id, status: s, title })) };
    const keep = Object.entries(h).sort((a, b) => (a[1].date < b[1].date ? 1 : -1)).slice(0, 100);
    try { localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(keep))); } catch { /* storage is optional */ }
    return before;
  }

  // -------------------------------------------------------------- render
  const wanted = { open: ['fail', 'warn'], fail: ['fail'], warn: ['warn'], pass: ['pass'], other: ['info', 'na'] };

  function finding(f) {
    const head = el('summary', {}, el('span', { className: 'tag', textContent: R.LABEL[f.status] }), el('strong', { textContent: f.title }), el('span', { className: 'd', textContent: f.detail }));
    const more = el('div', { className: 'more' }, el('p', { textContent: f.fix }), el('p', { className: 'meta', textContent: `${f.severity[0].toUpperCase() + f.severity.slice(1)} priority${f.wcag ? `, WCAG ${f.wcag}` : ''}` }));
    f.evidence.forEach((e) => more.append(el('pre', { textContent: e })));
    if (f.evidenceTotal > f.evidence.length) more.append(el('p', { className: 'meta', textContent: `and ${f.evidenceTotal - f.evidence.length} more` }));
    return el('details', { className: 'finding ' + f.status, open: f.status === 'fail' && ['critical', 'high'].includes(f.severity) }, head, more);
  }

  function renderSite() {
    const box = $('site'); box.hidden = true; box.replaceChildren();
    if (reports.length < 2) return;
    const s = engine.site(reports);
    box.hidden = false;
    box.append(el('p', { textContent: `${s.pages} pages, average score ${s.score ?? 'n/a'}.` }));
    for (const [label, groups] of [['title', s.duplicateTitles], ['description', s.duplicateDescriptions]]) groups.forEach((g) => box.append(el('p', { textContent: `${g.urls.length} pages share the ${label} "${g.value.slice(0, 90)}"` })));
  }

  function render() {
    const r = reports[current];
    $('intro').hidden = true; $('report').hidden = false;
    $('score').textContent = r.score ?? 'n/a';
    $('page-title').textContent = r.facts.title || r.url || 'Untitled page';
    $('page-meta').textContent = [r.url, `${r.facts.words} words`, r.timeMs !== undefined ? `loaded in ${r.timeMs} ms` : null].filter(Boolean).join(', ') + (r.notes || []).map((n) => '. ' + n).join('');
    const d = r.change;
    $('delta').textContent = d ? `${d.scoreDelta === 0 ? 'Same score as' : `${Math.abs(d.scoreDelta)} points ${d.scoreDelta > 0 ? 'better' : 'worse'} than`} the audit on ${d.date.slice(0, 10)}.${d.regressed.length ? ` New problems: ${d.regressed.map((f) => f.title).join(', ')}.` : ''}` : '';
    $('cats').replaceChildren(...Object.entries(engine.CATEGORIES).map(([id, label]) => {
      const bar = el('i', {}); bar.style.setProperty('--v', (r.categories[id] || 0) + '%');
      const b = el('button', { type: 'button' }, label, el('span', { textContent: r.categories[id] ?? 'n/a' }), bar);
      b.setAttribute('aria-pressed', String(category === id));
      b.onclick = () => { category = category === id ? null : id; render(); };
      return el('li', {}, b);
    }));
    const inCat = r.findings.filter((f) => !category || f.category === category);
    const n = (k) => inCat.filter((f) => wanted[k].includes(f.status)).length;
    $('tabs').replaceChildren(...[['open', 'All open'], ['fail', 'To fix'], ['warn', 'To review'], ['pass', 'Passed'], ['other', 'Notes and untested']].map(([k, label]) => {
      const b = el('button', { type: 'button', textContent: `${label} ${n(k)}` });
      b.setAttribute('aria-pressed', String(status === k)); b.onclick = () => { status = k; render(); }; return b;
    }));
    const list = R.sort(inCat.filter((f) => wanted[status].includes(f.status)));
    $('findings').replaceChildren(...(list.length ? list.map(finding) : [el('p', { className: 'empty', textContent: status === 'open' || status === 'fail' ? 'Nothing to change here.' : 'No checks with this status.' })]));
    $('pages-box').hidden = reports.length < 2;
    if (reports.length > 1) $('pages').replaceChildren(...reports.map((x, i) => el('option', { value: i, textContent: `${x.score}  ${new URL(x.url).pathname}`, selected: i === current })));
    renderSite();
  }

  function add(report) {
    const before = remember(report);
    if (before) report.change = { ...engine.compare(before, report), date: before.date };
    reports.push(report); render();
  }
  function reset() { reports = []; current = 0; status = 'open'; category = null; $('report').hidden = true; }

  // --------------------------------------------------------------- audits
  function auditSource() {
    const html = $('source').value;
    if (!html.trim()) return say('Paste HTML source or choose a file first.', true);
    if (html.length > 5e6) return say('The source is larger than 5 MB.', true);
    reset();
    add(engine.audit(new DOMParser().parseFromString(html, 'text/html'), { bytes: new Blob([html]).size }));
    say('Source audited. Checks that need a live server response were skipped.');
  }

  async function auditUrl() {
    let url = $('url').value.trim();
    if (!url) { $('url').focus(); return say('Enter a page address.', true); }
    if (!/^[a-z][a-z\d+.-]*:\/\//i.test(url)) url = 'https://' + url;
    $('url').value = url;
    reset(); controller = new AbortController(); $('run').textContent = 'Stop';
    say(`Loading ${url}`);
    let failed = null, skipped = 0;
    try {
      const res = await fetch('/api/audit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ url, maxPages: Number($('max').value), checkLinks: $('links').checked, render: $('render').checked }) });
      if (!res.ok) throw new Error((await res.json()).error);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n'); buffer = lines.pop();
        for (const line of lines) {
          const e = JSON.parse(line);
          if (e.type === 'progress') say(`Checking ${e.url}${e.max > 1 ? ` (page ${e.done + 1}, up to ${e.max})` : ''}`);
          else if (e.type === 'report') add(e.report);
          else if (e.type === 'error') failed = e.error;
          else if (e.type === 'done') skipped = e.skipped;
        }
      }
      if (failed) say(failed, true);
      else say(`Finished. ${reports.length} ${reports.length === 1 ? 'page' : 'pages'} audited${skipped ? `, ${skipped} skipped` : ''}.`);
    } catch (e) {
      if (e.name === 'AbortError') say(`Stopped. ${reports.length} ${reports.length === 1 ? 'page' : 'pages'} audited.`);
      else say(e instanceof TypeError ? 'The local server is not answering. Start it again with npm start.' : e.message, true);
    } finally { controller = null; $('run').textContent = 'Run audit'; }
  }

  // -------------------------------------------------------------- exports
  function save(name, data, type) { const a = el('a', { href: URL.createObjectURL(new Blob([data], { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
  function exportAs(format) {
    const data = reports.length === 1 ? reports[0] : reports;
    const host = reports[0].url ? new URL(reports[0].url).hostname : 'page';
    const name = `webaudit-${host}-${reports[0].date.slice(0, 10)}`;
    if (format === 'html') save(name + '.html', R.toHTML(data), 'text/html');
    if (format === 'csv') save(name + '.csv', R.toCSV(data), 'text/csv');
    if (format === 'md') save(name + '.md', R.toMarkdown(data), 'text/markdown');
    if (format === 'json') save(name + '.json', R.toJSON(data), 'application/json');
    if (format === 'pdf') {
      document.getElementById('print-frame')?.remove();
      const frame = el('iframe', { id: 'print-frame', title: 'Report for printing' });
      frame.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-9999px';
      frame.onload = () => { frame.contentWindow.focus(); frame.contentWindow.print(); };
      frame.srcdoc = R.toHTML(data, { title: name });
      document.body.append(frame);
      say('Choose "Save as PDF" in the print window.');
    }
  }

  // --------------------------------------------------------------- events
  function showPaste(open) { $('paste').hidden = !open; $('toggle-paste').setAttribute('aria-expanded', String(open)); }
  async function readFile(file) {
    if (!file) return;
    if (file.size > 5e6) return say('The file is larger than 5 MB.', true);
    $('source').value = await file.text(); auditSource();
  }
  $('form').onsubmit = (e) => { e.preventDefault(); if (controller) controller.abort(); else if (live) auditUrl(); else say('Live audits need the local server. Audit HTML source instead.', true); };
  $('toggle-paste').onclick = () => { showPaste($('paste').hidden); if (!$('paste').hidden) $('source').focus(); };
  $('run-source').onclick = auditSource;
  $('sample').onclick = () => { $('source').value = SAMPLE; auditSource(); };
  $('choose').onclick = () => $('file').click();
  $('file').onchange = () => { readFile($('file').files[0]); $('file').value = ''; };
  $('source').ondragover = (e) => e.preventDefault();
  $('source').ondrop = (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); readFile(e.dataTransfer.files[0]); } };
  $('pages').onchange = () => { current = Number($('pages').value); render(); };
  $('exports').onclick = (e) => { const f = e.target.dataset.format; if (f) exportAs(f); };

  const counts = Object.entries(engine.CATEGORIES).map(([id, label]) => `${label.toLowerCase()} (${engine.RULES.filter((r) => r.cat === id).length})`);
  $('intro-rules').textContent = `${engine.RULES.length} checks in four groups: ${counts.join(', ')}.`;
  // Without the server only source audits work, so the address form disappears instead of looking broken.
  const offline = () => { $('offline').hidden = false; $('form').hidden = $('options').hidden = true; $('headline').textContent = 'Paste the page you want to check'; showPaste(true); $('source').focus(); };
  const showRisks = (risks) => {
    $('risks').hidden = !risks.length;
    $('risk-list').replaceChildren(...risks.map((x) => { const li = document.createElement('li'), code = document.createElement('code'); code.textContent = x.flag; li.append(code, ' ' + x.text); return li; }));
  };
  if (location.protocol === 'file:') offline();
  else fetch('/api/info').then((r) => (r.ok ? r.json() : Promise.reject())).then((i) => { live = true; showRisks(i.risks || []); if (!i.render) $('render-label').hidden = true; $('url').focus(); }).catch(offline);
})();
