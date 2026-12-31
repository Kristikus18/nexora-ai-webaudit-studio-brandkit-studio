/* Turns an audit report into shareable files. Works in the browser and in Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.WebAuditReport = factory(root.WebAuditEngine);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (engine) {
  'use strict';
  const LABEL = { fail: 'Fix', warn: 'Review', pass: 'Pass', info: 'Note', na: 'Not tested' };
  const ORDER = { fail: 0, warn: 1, info: 2, pass: 3, na: 4 };
  const SEV = { critical: 0, high: 1, medium: 2, low: 3 };
  const NOTE = 'Automated checks find only some problems. This report is not a WCAG conformance statement, a Lighthouse result or a ranking forecast.';

  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sort = (f) => f.slice().sort((a, b) => ORDER[a.status] - ORDER[b.status] || SEV[a.severity] - SEV[b.severity]);
  const pages = (r) => (Array.isArray(r) ? r : [r]);
  const name = (r) => r.url || 'Pasted HTML';
  const show = (n) => (n === null || n === undefined ? 'n/a' : n);

  function csvCell(v) {
    let s = String(v === null || v === undefined ? '' : v);
    // Spreadsheets run cells that start with these characters as formulas.
    if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCSV(input) {
    const rows = [['Page', 'Category', 'Check', 'Status', 'Severity', 'WCAG', 'Details', 'How to fix', 'Evidence']];
    for (const r of pages(input)) for (const f of sort(r.findings)) rows.push([name(r), engine.CATEGORIES[f.category], f.title, LABEL[f.status], f.severity, f.wcag, f.detail, f.fix, f.evidence.join('\n')]);
    return '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  const toJSON = (input) => JSON.stringify(input, null, 2);

  function toMarkdown(input) {
    const cell = (s) => String(s || '').replace(/[\\|]/g, '\\$&').replace(/</g, '&lt;').replace(/\s+/g, ' ');
    const out = ['# Website audit', ''];
    for (const r of pages(input)) {
      out.push(`## ${name(r)}`, '', `Score **${show(r.score)}** of 100. ${r.counts.fail} to fix, ${r.counts.warn} to review, ${r.counts.pass} passed. ${r.date.slice(0, 10)}, WebAudit Studio ${r.version}, ${r.mode} audit.`, '');
      const open = sort(r.findings).filter((f) => f.status === 'fail' || f.status === 'warn');
      if (open.length) {
        out.push('| Status | Severity | Check | Details | How to fix |', '|---|---|---|---|---|');
        open.forEach((f) => out.push(`| ${LABEL[f.status]} | ${f.severity} | ${cell(f.title)}${f.wcag ? ` (WCAG ${f.wcag})` : ''} | ${cell(f.detail)} | ${cell(f.fix)} |`));
        out.push('');
      } else out.push('No open findings.', '');
    }
    out.push(NOTE, '');
    return out.join('\n');
  }

  function findingHTML(f) {
    const more = f.evidenceTotal - f.evidence.length;
    return `<li class="${f.status}"><div class="h"><strong>${esc(f.title)}</strong><span>${LABEL[f.status]}${f.status === 'fail' || f.status === 'warn' ? ', ' + f.severity : ''}${f.wcag ? ', WCAG ' + esc(f.wcag) : ''}</span></div><p>${esc(f.detail)}</p>`
      + (f.status === 'fail' || f.status === 'warn' ? `<p class="fix">${esc(f.fix)}</p>${f.evidence.map((e) => `<pre>${esc(e)}</pre>`).join('')}${more > 0 ? `<p>and ${more} more</p>` : ''}` : '') + '</li>';
  }

  function toHTML(input, options) {
    const list = pages(input), o = options || {};
    const s = list.length > 1 ? engine.site(list) : null;
    const dup = (label, groups) => groups.map((g) => `<li class="warn"><div class="h"><strong>${label}</strong><span>Review</span></div><p>${esc(g.value)}</p>${g.urls.map((u) => `<pre>${esc(u)}</pre>`).join('')}</li>`).join('');
    const body = list.map((r) => {
      const f = sort(r.findings), open = f.filter((x) => x.status === 'fail' || x.status === 'warn'), rest = f.filter((x) => !open.includes(x));
      return `<section><h2>${esc(name(r))}</h2><p class="score"><b>${show(r.score)}</b> of 100. ${r.counts.fail} to fix, ${r.counts.warn} to review, ${r.counts.pass} passed.</p>
<table><tr>${Object.keys(engine.CATEGORIES).map((k) => `<th scope="col">${engine.CATEGORIES[k]}</th>`).join('')}</tr><tr>${Object.keys(engine.CATEGORIES).map((k) => `<td>${show(r.categories[k])}</td>`).join('')}</tr></table>
<h3>What to change</h3><ul>${open.map(findingHTML).join('') || '<li class="pass"><p>No open findings.</p></li>'}</ul>
<h3>Passed, notes and untested checks</h3><ul>${rest.map(findingHTML).join('')}</ul></section>`;
    }).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(o.title || 'Website audit report')}</title><style>
body{font:15px/1.5 system-ui,sans-serif;color:#14282b;max-width:820px;margin:0 auto;padding:32px 20px}h1{font-size:30px;margin:0}h2{font-size:21px;margin:36px 0 4px;overflow-wrap:anywhere}h3{font-size:16px;margin:26px 0 8px}ul{list-style:none;padding:0;margin:0}li{border-left:5px solid #aebcbd;padding:8px 14px;margin:0 0 10px;break-inside:avoid}li.fail{border-color:#b3261e}li.warn{border-color:#b06a00}li.pass{border-color:#1b7a5a}.h{display:flex;justify-content:space-between;gap:12px}p{margin:3px 0}.fix{color:#45595c}.score b{font-size:34px}pre{background:#eef3f3;padding:7px 9px;margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}table{border-collapse:collapse;margin:10px 0;width:100%}th,td{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid #d3dedf}td{font-weight:700;font-size:18px}footer{margin-top:36px;color:#45595c}@media print{body{padding:0}section{break-after:page}section:last-of-type{break-after:auto}}
</style></head><body><h1>${esc(o.title || 'Website audit report')}</h1><p>${esc(list[0].date.slice(0, 10))}. WebAudit Studio ${esc(list[0].version)}, ${esc(list[0].mode)} audit${s ? `, ${s.pages} pages, average score ${show(s.score)}` : ''}.</p>
${s && (s.duplicateTitles.length || s.duplicateDescriptions.length) ? `<h2>Across the site</h2><ul>${dup('Same title on several pages', s.duplicateTitles)}${dup('Same description on several pages', s.duplicateDescriptions)}</ul>` : ''}${body}<footer>${NOTE}</footer></body></html>`;
  }

  return { LABEL, NOTE, sort, toCSV, toJSON, toMarkdown, toHTML, csvCell };
});
