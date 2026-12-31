'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const engine = require('../js/engine.js');
const report = require('../js/report.js');

const audit = (html, ctx) => engine.audit(new JSDOM(html).window.document, ctx);
const get = (html, id, ctx) => audit(html, ctx).findings.find((f) => f.id === id);
const status = (html, id, ctx) => get(html, id, ctx).status;

const GOOD = '<!doctype html><html lang="de-AT"><head><meta charset="utf-8"><title>Tischlerei Huber in Graz</title><meta name="description" content="Family joinery in Graz building kitchens, stairs and doors from Austrian oak and larch since 1974."><meta name="viewport" content="width=device-width"><link rel="canonical" href="https://huber.example/"><meta property="og:title" content="a"><meta property="og:description" content="a"><meta property="og:image" content="a"><meta property="og:url" content="a"></head><body><main><h1>Joinery</h1><h2>Kitchens</h2></main></body></html>';

test('a clean document scores 100', () => assert.equal(audit(GOOD).score, 100));

test('v0.1 regressions: an unusable page no longer looks perfect', () => {
  const r = audit('<!doctype html><html lang=en><title>T</title><meta name=description content=d><meta name=robots content=noindex><meta name=viewport content="user-scalable=no"><link rel=canonical href=/><h1>a</h1><a href=x></a><button></button>');
  assert.ok(r.score < 50, `score ${r.score}`);
  for (const id of ['indexable', 'zoom', 'link-name', 'button-name']) assert.equal(r.findings.find((f) => f.id === id).status, 'fail', id);
});
test('v0.1 regressions: submit buttons are not unlabelled fields; dangling aria-labelledby is not a label', () => {
  assert.equal(status('<form><input type=submit value=Send></form>', 'control-name'), 'na');
  assert.equal(status('<input aria-labelledby=nope>', 'control-name'), 'fail');
  assert.equal(status('<input aria-labelledby=nope>', 'aria'), 'fail');
});
test('field labels: for, wrapping, aria-label, title; placeholder does not count', () => {
  for (const h of ['<label for=a>N</label><input id=a>', '<label>N <input></label>', '<input aria-label=N>', '<input title=N>', '<span id=s>N</span><input aria-labelledby=s>']) assert.equal(status(h, 'control-name'), 'pass', h);
  assert.equal(status('<input placeholder=N>', 'control-name'), 'fail');
  assert.equal(status('<label for=b>N</label><input id=a>', 'control-name'), 'fail');
});
test('names come from image alt and svg title, not from hidden content', () => {
  assert.equal(status('<a href=/><img src=a alt=Home></a>', 'link-name'), 'pass');
  assert.equal(status('<button><svg><title>Close</title></svg></button>', 'button-name'), 'pass');
  assert.equal(status('<button><span aria-hidden=true>x</span></button>', 'button-name'), 'fail');
  assert.equal(status('<button value=Send></button>', 'button-name'), 'fail');
});
test('indexing directives in meta and header', () => {
  assert.equal(status('<meta name=robots content="noindex, follow">', 'indexable'), 'fail');
  assert.equal(status('<meta name=robots content="noimageindex, max-snippet:-1">', 'indexable'), 'pass');
  assert.equal(status('', 'indexable', { headers: { 'x-robots-tag': 'googlebot: noindex' } }), 'fail');
});
test('canonical rules', () => {
  const c = (h) => status(`<link rel=canonical href="${h}">`, 'canonical', { finalUrl: 'https://a.example/x' });
  assert.equal(c('https://a.example/x'), 'pass'); assert.equal(c('/x'), 'warn'); assert.equal(c('https://b.example/x'), 'warn'); assert.equal(c('https://a.example/y'), 'warn');
});
test('structured data, headings, language, zoom', () => {
  assert.equal(status('<script type="application/ld+json">{oops}</script>', 'structured-data'), 'fail');
  assert.match(get('<script type="application/ld+json">{"@graph":[{"@type":"Organization"}]}</script>', 'structured-data').detail, /Organization/);
  assert.equal(status('<h1>a</h1><h3>b</h3>', 'heading-order'), 'warn');
  assert.equal(status('<html lang="english_US">', 'lang'), 'fail');
  assert.equal(status('<meta name=viewport content="maximum-scale=5">', 'zoom'), 'pass');
});
test('live rules are "na" for pasted source and do not affect the score', () => {
  assert.equal(audit(GOOD).categories.security, null);
  assert.equal(status(GOOD, 'csp', { headers: {}, finalUrl: 'https://a.example/' }), 'warn');
});
test('compare reports improvements and regressions', () => {
  const d = engine.compare(audit('<html lang=en><img src=a>'), audit('<img src=a alt=b>'));
  assert.ok(d.fixed.some((f) => f.id === 'img-alt')); assert.ok(d.regressed.some((f) => f.id === 'lang'));
});
test('exports neutralise markup and spreadsheet formulas from the audited page', () => {
  const evil = audit('<html lang=en><title>=HYPERLINK("http://evil")</title><img src=x onerror="alert(1)"><h1></h1>');
  const html = report.toHTML(evil, { title: '<script>x</script>' });
  assert.ok(!/<script|<img/i.test(html)); assert.match(html, /&lt;img/);
  for (const s of ['=1+1', '+1', '-1', '@x', '\t=1', ' =1']) assert.equal(report.csvCell(s), `"'${s}"`);
  assert.match(report.toMarkdown(evil), /Score \*\*/); assert.equal(JSON.parse(report.toJSON(evil)).tool, 'WebAudit Studio');
});
test('every rule is documented and has a unique id', () => {
  assert.equal(new Set(engine.RULES.map((r) => r.id)).size, engine.RULES.length);
  for (const r of engine.RULES) assert.ok(r.title && r.fix.length > 10 && engine.WEIGHT[r.sev] && engine.CATEGORIES[r.cat], r.id);
});
