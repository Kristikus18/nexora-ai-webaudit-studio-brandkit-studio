/*
 * WebAudit engine. Pure function of (Document, context): no network, no globals.
 * Runs unchanged in the browser (DOMParser) and in Node (jsdom).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WebAuditEngine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '0.2.0';
  const CATEGORIES = {
    seo: 'Search visibility',
    a11y: 'Accessibility',
    tech: 'Page quality',
    security: 'Security headers',
  };
  /** Points a rule carries. A warning costs half of them. */
  const WEIGHT = { critical: 10, high: 5, medium: 3, low: 1 };
  const MAX_EVIDENCE = 8;

  const text = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const attr = (el, name) => (el ? el.getAttribute(name) : null);
  const all = (doc, sel) => Array.from(doc.querySelectorAll(sel));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  function snippet(el) {
    const html = (el.outerHTML || '').replace(/\s+/g, ' ');
    return html.length > 180 ? html.slice(0, 177) + '…' : html;
  }

  const pass = (detail) => ({ status: 'pass', detail });
  const warn = (detail, els) => ({ status: 'warn', detail, els });
  const fail = (detail, els) => ({ status: 'fail', detail, els });
  const info = (detail, els) => ({ status: 'info', detail, els });
  const na = (detail) => ({ status: 'na', detail });

  /** Not exposed to assistive technology, judged from markup alone. */
  function isHidden(el) {
    for (let n = el; n && n.getAttribute; n = n.parentElement) {
      if (n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true') return true;
      if (/^(template|noscript)$/i.test(n.tagName)) return true;
      if (/(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(n.getAttribute('style') || '')) return true;
    }
    return false;
  }

  function byId(doc, id) {
    return id ? doc.getElementById(id) : null;
  }

  /** Text alternative contributed by an element's subtree. */
  function subtreeName(el) {
    let out = '';
    for (const node of Array.from(el.childNodes || [])) {
      if (node.nodeType === 3) out += node.nodeValue;
      else if (node.nodeType === 1) {
        if (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden')) continue;
        const tag = node.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style') continue;
        const label = text(node.getAttribute('aria-label'));
        if (label) out += ' ' + label + ' ';
        else if (tag === 'img') out += ' ' + (node.getAttribute('alt') || '') + ' ';
        else out += ' ' + subtreeName(node) + ' ';
      }
    }
    return text(out);
  }

  /** Simplified accessible-name computation (a subset of the W3C accname algorithm). */
  function accessibleName(el, doc) {
    const ids = text(attr(el, 'aria-labelledby'));
    if (ids) {
      const joined = text(ids.split(' ').map((id) => {
        const target = byId(doc, id);
        return target ? attr(target, 'aria-label') || subtreeName(target) : '';
      }).join(' '));
      if (joined) return joined;
    }
    const label = text(attr(el, 'aria-label'));
    if (label) return label;
    const tag = el.tagName.toLowerCase();
    const type = (attr(el, 'type') || '').toLowerCase();
    if (tag === 'input' && /^(submit|reset|button)$/.test(type)) {
      const value = attr(el, 'value');
      // submit and reset have a browser-supplied default label when value is absent
      return value === null ? (type === 'button' ? text(attr(el, 'title')) : type) : text(value) || text(attr(el, 'title'));
    }
    if (tag === 'input' && type === 'image') return text(attr(el, 'alt')) || text(attr(el, 'title'));
    if (/^(input|select|textarea)$/.test(tag)) {
      const id = attr(el, 'id');
      const labels = all(doc, 'label').filter((l) => (id && attr(l, 'for') === id) || (!l.hasAttribute('for') && l.contains(el)));
      const name = text(labels.map(subtreeName).join(' '));
      return name || text(attr(el, 'title'));
    }
    if (tag === 'svg') {
      const title = el.querySelector('title');
      return title ? text(title.textContent) : '';
    }
    return subtreeName(el) || text(attr(el, 'title'));
  }

  function parseUrl(value, base) {
    try { return new URL(value, base || undefined); } catch { return null; }
  }

  function robotsDirectives(doc, ctx) {
    const values = all(doc, 'meta[name]')
      .filter((m) => /^(robots|googlebot)$/i.test(attr(m, 'name')))
      .map((m) => attr(m, 'content') || '');
    if (ctx.headers && ctx.headers['x-robots-tag']) values.push(ctx.headers['x-robots-tag']);
    return values.join(',').toLowerCase().split(/[,\s]+/).filter(Boolean);
  }

  const LANG = /^[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?(-[a-z0-9]{4,8})*$/i;
  const VAGUE_LINK = /^(click here|here|read more|more|learn more|link|this|details|тут|тиць|докладніше|детальніше|читати далі|mehr|hier|weiterlesen)$/i;
  /** Browsers skip scripts with any other type. Consent tools and lazy loaders use that to hold scripts back. Modules never block. */
  const runsAsClassicScript = (s) => !s.hasAttribute('nomodule') && /^$|^(application|text)\/(x-)?(java|ecma)script$|^text\/(javascript1\.[0-5]|jscript|livescript)$/i.test((attr(s, 'type') || '').trim());
  const ROLES = new Set(('alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img image insertion link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript suggestion superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem').split(' '));

  /** Rules that need an HTTP response return "na" when a pasted document is audited. */
  const needsHttp = (ctx, fn) => (ctx.headers ? fn(ctx.headers) : na('Needs a live URL audit'));

  const RULES = [
    // ---------------------------------------------------------------- search
    { id: 'http-status', cat: 'seo', sev: 'critical', title: 'Page responds successfully',
      fix: 'Return HTTP 200 for pages that should be indexed; redirect or remove links to pages that no longer exist.',
      run: (d, c) => (c.status === undefined ? na('Needs a live URL audit') : c.status >= 200 && c.status < 300 ? pass(`HTTP ${c.status}`) : fail(`HTTP ${c.status}`)) },
    { id: 'indexable', cat: 'seo', sev: 'critical', title: 'Page can be indexed',
      fix: 'Remove "noindex" from the robots meta tag or X-Robots-Tag header if this page should appear in search. Keep it if the page is private on purpose.',
      run: (d, c) => {
        const r = robotsDirectives(d, c);
        return r.includes('noindex') || r.includes('none') ? fail('A noindex directive keeps this page out of search results', all(d, 'meta[name="robots" i],meta[name="googlebot" i]')) : pass('No noindex directive');
      } },
    { id: 'robots-txt', cat: 'seo', sev: 'critical', title: 'robots.txt allows crawling',
      fix: 'Adjust the matching Disallow rule in robots.txt if search engines should reach this page.',
      run: (d, c) => (!c.robots ? na('Needs a live URL audit') : !c.robots.found ? info('No robots.txt found; crawling is allowed by default') : c.robots.allowed ? pass('Googlebot may crawl this path') : fail(`Blocked by "${c.robots.rule}"`)) },
    { id: 'title', cat: 'seo', sev: 'high', title: 'Page title',
      fix: 'Write one unique <title> that names the page topic first. About 15–60 characters usually display in full; this is a display guideline, not a ranking rule.',
      run: (d) => {
        const els = all(d, 'title').filter((t) => !t.closest('svg'));
        const t = text(els[0] && els[0].textContent);
        if (!t) return fail('No title text');
        if (els.length > 1) return warn(`${els.length} title elements; browsers use the first`, els);
        if (/^(home|homepage|untitled|untitled document|document|index|головна)$/i.test(t)) return warn(`"${t}" does not describe the page`);
        if (t.length < 15 || t.length > 60) return warn(`"${t}" is ${t.length} characters`);
        return pass(`"${t}" (${t.length} characters)`);
      } },
    { id: 'description', cat: 'seo', sev: 'medium', title: 'Meta description',
      fix: 'Summarise the page in one or two sentences (about 70–160 characters). Search engines may use it as the result snippet.',
      run: (d) => {
        const els = all(d, 'meta[name="description" i]');
        const t = text(attr(els[0], 'content'));
        if (!t) return fail('No meta description');
        if (els.length > 1) return warn(`${els.length} meta descriptions`, els);
        return t.length < 70 || t.length > 160 ? warn(`${t.length} characters: "${t.slice(0, 80)}${t.length > 80 ? '…' : ''}"`) : pass(`${t.length} characters`);
      } },
    { id: 'h1', cat: 'seo', sev: 'medium', title: 'Main heading',
      fix: 'Give the page one visible <h1> that states its topic.',
      run: (d) => {
        const els = all(d, 'h1').filter((h) => !isHidden(h));
        if (!els.length) return fail('No h1 element');
        if (!els.some((h) => subtreeName(h))) return fail('The h1 has no text', els);
        return els.length > 1 ? warn(`${els.length} h1 elements; valid HTML, but one is easier to follow`, els) : pass(`"${subtreeName(els[0]).slice(0, 90)}"`);
      } },
    { id: 'canonical', cat: 'seo', sev: 'medium', title: 'Canonical URL',
      fix: 'Add a single <link rel="canonical"> in <head> with the absolute preferred URL of this page.',
      run: (d, c) => {
        const els = all(d, 'link[rel="canonical" i]');
        if (!els.length) return warn('No canonical link');
        if (els.length > 1) return fail(`${els.length} canonical links; search engines may ignore all of them`, els);
        const href = text(attr(els[0], 'href'));
        if (!href) return fail('Canonical link has no href', els);
        const u = parseUrl(href, c.finalUrl);
        if (!/^https?:\/\//i.test(href)) return warn(`"${href}" is relative; an absolute URL is safer`, els);
        if (!u) return fail(`"${href}" is not a valid URL`, els);
        if (c.finalUrl) {
          const here = parseUrl(c.finalUrl);
          if (u.host !== here.host) return warn(`Points to another host: ${u.host}`, els);
          if (u.pathname !== here.pathname) return warn(`Points to a different page: ${u.pathname}`, els);
        }
        return pass(href);
      } },
    { id: 'redirects', cat: 'seo', sev: 'low', title: 'Redirect chain',
      fix: 'Link and redirect straight to the final URL.',
      run: (d, c) => (!c.redirects ? na('Needs a live URL audit') : c.redirects.length > 1 ? warn(`${c.redirects.length} redirects before the page loads`) : pass(c.redirects.length ? '1 redirect' : 'No redirects')) },
    { id: 'sitemap', cat: 'seo', sev: 'low', title: 'XML sitemap',
      fix: 'Publish /sitemap.xml and reference it from robots.txt with a "Sitemap:" line.',
      run: (d, c) => (!c.sitemap ? na('Needs a live URL audit') : c.sitemap.found ? pass(c.sitemap.url) : warn('No sitemap in robots.txt or at /sitemap.xml')) },
    { id: 'structured-data', cat: 'seo', sev: 'medium', title: 'Structured data',
      fix: 'Fix the JSON syntax, and check the types in a rich-results validator. Add schema.org JSON-LD where a fitting type exists.',
      run: (d) => {
        const els = all(d, 'script').filter((s) => /^application\/ld\+json$/i.test(text(attr(s, 'type'))));
        if (!els.length) return info('No JSON-LD found');
        const types = [], bad = [];
        const collect = (v) => {
          if (Array.isArray(v)) v.forEach(collect);
          else if (v && typeof v === 'object') { if (v['@type']) types.push([].concat(v['@type']).join('/')); if (v['@graph']) collect(v['@graph']); }
        };
        els.forEach((s) => { try { collect(JSON.parse(s.textContent)); } catch { bad.push(s); } });
        return bad.length ? fail(`${plural(bad.length, 'JSON-LD block')} cannot be parsed`, bad) : pass(`Parses correctly: ${types.join(', ') || 'no @type'}`);
      } },
    { id: 'social', cat: 'seo', sev: 'low', title: 'Link preview tags',
      fix: 'Add og:title, og:description, og:image and og:url so shared links show a proper preview.',
      run: (d) => {
        const missing = ['og:title', 'og:description', 'og:image', 'og:url'].filter((p) => !text(attr(d.querySelector(`meta[property="${p}"]`), 'content')));
        return missing.length ? warn('Missing: ' + missing.join(', ')) : pass('Open Graph tags present');
      } },
    { id: 'hreflang', cat: 'seo', sev: 'medium', title: 'Language alternates',
      fix: 'Use valid codes such as "de-AT" or "x-default" with absolute URLs, and include the page itself in the set.',
      run: (d) => {
        const els = all(d, 'link[hreflang]');
        if (!els.length) return na('No hreflang links');
        const bad = els.filter((e) => { const v = attr(e, 'hreflang'); return !(v.toLowerCase() === 'x-default' || LANG.test(v)) || !/^https?:\/\//i.test(attr(e, 'href') || ''); });
        return bad.length ? fail(`${plural(bad.length, 'invalid hreflang entry', 'invalid hreflang entries')}`, bad) : pass(plural(els.length, 'alternate'));
      } },
    { id: 'link-text', cat: 'seo', sev: 'low', title: 'Descriptive link text',
      fix: 'Name the destination in the link, for example "Read the pricing guide" instead of "Read more".',
      run: (d) => {
        if (!d.querySelector('a[href]')) return na('No links');
        const bad = all(d, 'a[href]').filter((a) => !isHidden(a) && VAGUE_LINK.test(accessibleName(a, d).replace(/[.…→»>]+$/, '').trim()));
        return bad.length ? warn(`${plural(bad.length, 'link')} with vague text`, bad) : pass('No vague link text');
      } },

    // --------------------------------------------------------- accessibility
    { id: 'lang', cat: 'a11y', sev: 'high', wcag: '3.1.1', title: 'Page language',
      fix: 'Set a valid language code on <html>, for example lang="en" or lang="uk".',
      run: (d) => { const l = text(attr(d.documentElement, 'lang')); return !l ? fail('No lang attribute on <html>') : LANG.test(l) ? pass(l) : fail(`"${l}" is not a valid language code`); } },
    { id: 'img-alt', cat: 'a11y', sev: 'critical', wcag: '1.1.1', title: 'Image alternatives',
      fix: 'Describe informative images in alt. Use alt="" only for decoration.',
      run: (d) => {
        const els = all(d, 'img').filter((i) => !isHidden(i));
        if (!els.length) return na('No images');
        const ok = (i) => i.hasAttribute('alt') || text(attr(i, 'aria-label')) || accessibleRef(i, d) || /^(none|presentation)$/.test(attr(i, 'role') || '');
        const bad = els.filter((i) => !ok(i));
        const empty = els.filter((i) => i.hasAttribute('alt') && !text(attr(i, 'alt'))).length;
        return bad.length ? fail(`${bad.length} of ${plural(els.length, 'image')} without alt`, bad) : pass(`${plural(els.length, 'image')} covered${empty ? `; confirm that ${empty} with empty alt are decorative` : ''}`);
      } },
    { id: 'control-name', cat: 'a11y', sev: 'critical', wcag: '4.1.2', title: 'Form field labels',
      fix: 'Connect a visible <label for="…"> to each field. A placeholder is not a label.',
      run: (d) => {
        const els = all(d, 'input,select,textarea').filter((e) => !isHidden(e) && !/^(hidden|submit|reset|button|image)$/i.test(attr(e, 'type') || ''));
        if (!els.length) return na('No form fields');
        const bad = els.filter((e) => !accessibleName(e, d));
        return bad.length ? fail(`${bad.length} of ${plural(els.length, 'field')} without a label`, bad) : pass(`${plural(els.length, 'field')} labelled`);
      } },
    { id: 'button-name', cat: 'a11y', sev: 'critical', wcag: '4.1.2', title: 'Button names',
      fix: 'Give icon-only buttons an aria-label or visually hidden text.',
      run: (d) => {
        const els = all(d, 'button,[role="button"],input[type="submit" i],input[type="button" i],input[type="reset" i],input[type="image" i]').filter((e) => !isHidden(e));
        if (!els.length) return na('No buttons');
        const bad = els.filter((e) => !accessibleName(e, d));
        return bad.length ? fail(`${bad.length} of ${plural(els.length, 'button')} without a name`, bad) : pass(`${plural(els.length, 'button')} named`);
      } },
    { id: 'link-name', cat: 'a11y', sev: 'high', wcag: '2.4.4', title: 'Link names',
      fix: 'Put text inside the link, or an alt on the linked image.',
      run: (d) => {
        const els = all(d, 'a[href]').filter((e) => !isHidden(e));
        if (!els.length) return na('No links');
        const bad = els.filter((e) => !accessibleName(e, d));
        return bad.length ? fail(`${bad.length} of ${plural(els.length, 'link')} without a name`, bad) : pass(`${plural(els.length, 'link')} named`);
      } },
    { id: 'heading-order', cat: 'a11y', sev: 'medium', wcag: '1.3.1', title: 'Heading structure',
      fix: 'Step down one level at a time (h2 to h3, not h2 to h4). Style size with CSS.',
      run: (d) => {
        const els = all(d, 'h1,h2,h3,h4,h5,h6').filter((h) => !isHidden(h));
        if (!els.length) return fail('No headings');
        const empty = els.filter((h) => !subtreeName(h));
        if (empty.length) return fail(plural(empty.length, 'empty heading'), empty);
        const skips = els.filter((h, i) => i > 0 && Number(h.tagName[1]) > Number(els[i - 1].tagName[1]) + 1);
        return skips.length ? warn(plural(skips.length, 'skipped level'), skips) : pass(`${plural(els.length, 'heading')} in order`);
      } },
    { id: 'zoom', cat: 'a11y', sev: 'high', wcag: '1.4.4', title: 'Zoom is not blocked',
      fix: 'Remove user-scalable=no and any maximum-scale below 2 from the viewport tag.',
      run: (d) => {
        const m = d.querySelector('meta[name="viewport" i]');
        if (!m) return na('No viewport tag');
        const v = (attr(m, 'content') || '').toLowerCase();
        const max = /maximum-scale\s*=\s*([\d.]+)/.exec(v);
        return /user-scalable\s*=\s*(no|0)/.test(v) || (max && Number(max[1]) < 2) ? fail(`viewport is "${v}"`, [m]) : pass('Visitors can zoom');
      } },
    { id: 'landmark', cat: 'a11y', sev: 'medium', wcag: '1.3.1', title: 'Main landmark',
      fix: 'Wrap the primary content in one <main> element.',
      run: (d) => { const n = all(d, 'main,[role="main"]').filter((e) => !isHidden(e)); return n.length === 1 ? pass('One main landmark') : warn(n.length ? `${n.length} main landmarks` : 'No main landmark', n); } },
    { id: 'frame-title', cat: 'a11y', sev: 'medium', wcag: '4.1.2', title: 'Embedded frame titles',
      fix: 'Add a title attribute that says what the frame contains.',
      run: (d) => { const els = all(d, 'iframe').filter((e) => !isHidden(e)); if (!els.length) return na('No iframes'); const bad = els.filter((e) => !text(attr(e, 'title')) && !text(attr(e, 'aria-label'))); return bad.length ? fail(`${plural(bad.length, 'iframe')} without a title`, bad) : pass(`${plural(els.length, 'iframe')} titled`); } },
    { id: 'aria', cat: 'a11y', sev: 'high', wcag: '4.1.2', title: 'ARIA references and roles',
      fix: 'Point aria-labelledby and aria-describedby at ids that exist, and use only roles defined by WAI-ARIA.',
      run: (d) => {
        if (!d.querySelector('[role],[aria-labelledby],[aria-describedby]')) return na('No ARIA references or roles');
        const refs = all(d, '[aria-labelledby],[aria-describedby]').filter((e) => ['aria-labelledby', 'aria-describedby'].some((a) => text(attr(e, a)).split(' ').filter(Boolean).some((id) => !byId(d, id))));
        const roles = all(d, '[role]').filter((e) => { const r = text(attr(e, 'role')).toLowerCase(); return r && !r.split(' ').some((x) => ROLES.has(x) || /^(doc|graphics)-/.test(x)); });
        const n = refs.length + roles.length;
        return n ? fail([refs.length && `${plural(refs.length, 'reference')} to a missing id`, roles.length && plural(roles.length, 'unknown role')].filter(Boolean).join('; '), refs.concat(roles)) : pass('References resolve and roles are valid');
      } },
    { id: 'hidden-focus', cat: 'a11y', sev: 'high', wcag: '4.1.2', title: 'Hidden content is not focusable',
      fix: 'Use the hidden or inert attribute, or remove focusable elements from aria-hidden regions.',
      run: (d) => {
        if (!d.querySelector('[aria-hidden="true"]')) return na('Nothing is aria-hidden');
        const sel = 'a[href],button,input,select,textarea,[tabindex]';
        const bad = all(d, '[aria-hidden="true"]').flatMap((h) => (h.matches(sel) ? [h] : []).concat(all(h, sel)))
          .filter((e) => attr(e, 'tabindex') !== '-1' && !e.hasAttribute('disabled') && (attr(e, 'type') || '').toLowerCase() !== 'hidden' && !e.closest('[hidden],[inert]') && !/display\s*:\s*none/i.test(attr(e, 'style') || ''));
        const uniq = Array.from(new Set(bad));
        return uniq.length ? warn(`${plural(uniq.length, 'focusable element')} inside aria-hidden; confirm CSS removes them from the tab order`, uniq) : pass('None found');
      } },
    { id: 'tabindex', cat: 'a11y', sev: 'medium', wcag: '2.4.3', title: 'Natural tab order',
      fix: 'Use tabindex="0" or "-1" and let document order decide the sequence.',
      run: (d) => { if (!d.querySelector('[tabindex]')) return na('No tabindex used'); const bad = all(d, '[tabindex]').filter((e) => Number(attr(e, 'tabindex')) > 0); return bad.length ? warn(`${plural(bad.length, 'positive tabindex', 'positive tabindex values')}`, bad) : pass('No positive tabindex'); } },
    { id: 'duplicate-id', cat: 'a11y', sev: 'medium', wcag: '1.3.1', title: 'Unique ids',
      fix: 'Rename repeated ids. Labels and ARIA references use only the first match.',
      run: (d) => { if (!d.querySelector('[id]')) return na('No ids used'); const seen = new Set(); const bad = all(d, '[id]').filter((e) => { const id = attr(e, 'id'); if (!id) return false; if (seen.has(id)) return true; seen.add(id); return false; }); return bad.length ? warn(plural(bad.length, 'repeated id'), bad) : pass('No repeated ids'); } },
    { id: 'media', cat: 'a11y', sev: 'medium', wcag: '1.2.2', title: 'Video captions and autoplay',
      fix: 'Add a <track kind="captions"> to videos with speech, and do not autoplay sound.',
      run: (d) => {
        const v = all(d, 'video,audio'); if (!v.length) return na('No audio or video');
        const loud = v.filter((e) => e.hasAttribute('autoplay') && !e.hasAttribute('muted'));
        const caps = v.filter((e) => /^video$/i.test(e.tagName) && !e.hasAttribute('muted') && !e.querySelector('track[kind="captions" i],track[kind="subtitles" i]'));
        return loud.length ? fail(`${loud.length} autoplaying with sound`, loud) : caps.length ? warn(`${plural(caps.length, 'video')} without a captions track`, caps) : pass('No problems found');
      } },
    { id: 'table-headers', cat: 'a11y', sev: 'medium', wcag: '1.3.1', title: 'Table headers',
      fix: 'Mark header cells with <th>. Use CSS instead of tables for layout.',
      run: (d) => { const els = all(d, 'table').filter((t) => !isHidden(t) && !/^(none|presentation)$/.test(attr(t, 'role') || '')); if (!els.length) return na('No data tables'); const bad = els.filter((t) => !t.querySelector('th,[role="columnheader"],[role="rowheader"]')); return bad.length ? warn(`${plural(bad.length, 'table')} without header cells`, bad) : pass(`${plural(els.length, 'table')} with headers`); } },

    // --------------------------------------------------------- page quality
    { id: 'doctype', cat: 'tech', sev: 'medium', title: 'HTML doctype',
      fix: 'Start the document with <!doctype html> to avoid quirks mode.',
      run: (d) => (d.doctype && /^html$/i.test(d.doctype.name) && !d.doctype.publicId ? pass('Standards mode') : warn(d.doctype ? 'Legacy doctype' : 'No doctype; browsers use quirks mode')) },
    { id: 'charset', cat: 'tech', sev: 'medium', title: 'Character encoding',
      fix: 'Put <meta charset="utf-8"> first in <head>, or send it in the Content-Type header.',
      run: (d, c) => { const meta = text(attr(d.querySelector('meta[charset]'), 'charset')) || (/charset=([\w-]+)/i.exec(attr(d.querySelector('meta[http-equiv="content-type" i]'), 'content') || '') || [])[1]; const h = (/charset=["']?([\w-]+)/i.exec((c.headers || {})['content-type'] || '') || [])[1]; const v = h || meta; return !v ? fail('No encoding declared') : /^utf-?8$/i.test(v) ? pass('UTF-8') : warn(v); } },
    { id: 'viewport', cat: 'tech', sev: 'high', title: 'Mobile viewport',
      fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
      run: (d) => { const v = attr(d.querySelector('meta[name="viewport" i]'), 'content') || ''; return /width\s*=\s*device-width/i.test(v) ? pass(v) : fail(v ? `"${v}" has no width=device-width` : 'No viewport tag'); } },
    { id: 'img-size', cat: 'tech', sev: 'low', title: 'Image dimensions',
      fix: 'Set width and height on images, or reserve space with CSS, to prevent layout shifts.',
      run: (d) => { const els = all(d, 'img').filter((i) => !isHidden(i)); if (!els.length) return na('No images'); const bad = els.filter((i) => !(attr(i, 'width') && attr(i, 'height')) && !/aspect-ratio|height\s*:/i.test(attr(i, 'style') || '')); return bad.length ? warn(`${bad.length} of ${plural(els.length, 'image')} without width and height`, bad) : pass('Dimensions set'); } },
    { id: 'blocking-scripts', cat: 'tech', sev: 'low', title: 'Scripts that delay rendering',
      fix: 'Add defer or async to scripts in <head>.',
      run: (d) => { if (!d.querySelector('script[src]')) return na('No external scripts'); const bad = all(d, 'head script[src]').filter((s) => runsAsClassicScript(s) && !s.hasAttribute('async') && !s.hasAttribute('defer')); return bad.length ? warn(`${plural(bad.length, 'blocking script')} in <head>`, bad) : pass('None in <head>'); } },
    { id: 'html-weight', cat: 'tech', sev: 'low', title: 'HTML size',
      fix: 'Remove inlined data and unused markup from the document.',
      run: (d, c) => (!c.bytes ? na('Size unknown') : c.bytes > 500000 ? warn(`${Math.round(c.bytes / 1024)} KB before compression`) : pass(`${Math.round(c.bytes / 1024)} KB before compression`)) },
    { id: 'compression', cat: 'tech', sev: 'medium', title: 'Text compression',
      fix: 'Enable Brotli or gzip for HTML on the server or CDN.',
      run: (d, c) => needsHttp(c, (h) => (h['content-encoding'] ? pass(h['content-encoding']) : (c.bytes || 0) < 1400 ? na('Document is too small to benefit') : warn('HTML is sent uncompressed'))) },
    { id: 'mixed-content', cat: 'tech', sev: 'high', title: 'No insecure resources',
      fix: 'Load every script, style, image and frame over https.',
      run: (d, c) => { if (!/^https:/i.test(c.finalUrl || '')) return na('Applies to https pages'); const bad = all(d, 'script[src],img[src],iframe[src],video[src],audio[src],source[src],link[rel="stylesheet" i][href]').filter((e) => /^http:\/\//i.test(attr(e, 'src') || attr(e, 'href') || '')); return bad.length ? fail(`${plural(bad.length, 'resource')} over http`, bad) : pass('None found'); } },
    { id: 'broken-links', cat: 'tech', sev: 'high', title: 'Working links',
      fix: 'Update or remove links that return an error.',
      run: (d, c) => { if (!c.links) return na('Turn on link checking to test this'); const bad = c.links.filter((l) => l.status >= 400 && l.status !== 401 && l.status !== 403 && l.status !== 405 && l.status !== 429); const odd = c.links.filter((l) => !l.status); const ev = (list) => list.map((l) => `${l.status || l.error}  ${l.url}`); return bad.length ? { status: 'fail', detail: `${bad.length} of ${plural(c.links.length, 'checked link')} broken`, evidence: ev(bad) } : odd.length ? { status: 'warn', detail: `${plural(odd.length, 'link')} could not be reached`, evidence: ev(odd) } : pass(`${plural(c.links.length, 'link')} checked`); } },

    // ------------------------------------------------------------- security
    { id: 'https', cat: 'security', sev: 'critical', title: 'HTTPS',
      fix: 'Serve the site over https and redirect http to it.',
      run: (d, c) => { const u = parseUrl(c.finalUrl); return !u || !c.headers ? na('Needs a live URL audit') : u.protocol === 'https:' ? pass('Encrypted connection') : c.isPrivateHost ? info('Local address; https is not expected') : fail('Page is served over http'); } },
    { id: 'hsts', cat: 'security', sev: 'medium', title: 'HTTPS is remembered (HSTS)',
      fix: 'Send Strict-Transport-Security: max-age=31536000 once every page works over https.',
      run: (d, c) => (!/^https:/i.test(c.finalUrl || '') ? na('Applies to live https pages') : needsHttp(c, (h) => (h['strict-transport-security'] ? pass(h['strict-transport-security']) : warn('No Strict-Transport-Security header')))) },
    { id: 'csp', cat: 'security', sev: 'medium', title: 'Content Security Policy',
      fix: 'Start with Content-Security-Policy-Report-Only, then enforce a policy that limits script sources.',
      run: (d, c) => needsHttp(c, (h) => { const v = h['content-security-policy'] || attr(d.querySelector('meta[http-equiv="content-security-policy" i]'), 'content'); return v ? pass(v.slice(0, 120) + (v.length > 120 ? '…' : '')) : warn('No policy'); }) },
    { id: 'nosniff', cat: 'security', sev: 'low', title: 'MIME sniffing disabled',
      fix: 'Send X-Content-Type-Options: nosniff.',
      run: (d, c) => needsHttp(c, (h) => (/nosniff/i.test(h['x-content-type-options'] || '') ? pass('nosniff') : warn('Header missing'))) },
    { id: 'framing', cat: 'security', sev: 'low', title: 'Clickjacking protection',
      fix: "Send Content-Security-Policy: frame-ancestors 'self', or X-Frame-Options: SAMEORIGIN.",
      run: (d, c) => needsHttp(c, (h) => (/frame-ancestors/i.test(h['content-security-policy'] || '') || h['x-frame-options'] ? pass('Framing is restricted') : warn('Any site can frame this page'))) },
    { id: 'form-action', cat: 'security', sev: 'high', title: 'Forms submit securely',
      fix: 'Change form actions to https.',
      run: (d) => { const els = all(d, 'form'); if (!els.length) return na('No forms'); const bad = els.filter((f) => /^http:\/\//i.test(attr(f, 'action') || '')); return bad.length ? fail(`${plural(bad.length, 'form')} submits over http`, bad) : pass('No insecure form actions'); } },
  ];

  function accessibleRef(el, doc) {
    return text(attr(el, 'aria-labelledby')).split(' ').some((id) => { const t = byId(doc, id); return t && subtreeName(t); });
  }

  /**
   * Share of applicable rule points earned. "info" and "na" do not count.
   * A failed critical rule caps the score at 49, so that a page nobody can
   * find or use never looks healthy because many small checks pass.
   */
  function score(findings) {
    let earned = 0, possible = 0;
    for (const f of findings) {
      if (f.status === 'info' || f.status === 'na') continue;
      const w = WEIGHT[f.severity];
      possible += w;
      earned += f.status === 'pass' ? w : f.status === 'warn' ? w / 2 : 0;
    }
    if (!possible) return null;
    const value = Math.round((earned / possible) * 100);
    return findings.some((f) => f.status === 'fail' && f.severity === 'critical') ? Math.min(value, 49) : value;
  }

  function summarise(findings) {
    const count = (s) => findings.filter((f) => f.status === s).length;
    const categories = {};
    for (const id of Object.keys(CATEGORIES)) categories[id] = score(findings.filter((f) => f.category === id));
    return { score: score(findings), categories, counts: { fail: count('fail'), warn: count('warn'), pass: count('pass'), info: count('info'), na: count('na') } };
  }

  function facts(doc) {
    const body = doc.body ? doc.body.cloneNode(true) : null;
    if (body) all(body, 'script,style,noscript,template').forEach((e) => e.remove());
    const words = body ? (body.textContent.match(/[\p{L}\p{N}]+/gu) || []).length : 0;
    return {
      title: text((doc.querySelector('title') || {}).textContent),
      description: text(attr(doc.querySelector('meta[name="description" i]'), 'content')),
      words,
      headings: all(doc, 'h1,h2,h3,h4,h5,h6').slice(0, 60).map((h) => ({ level: Number(h.tagName[1]), text: subtreeName(h).slice(0, 120) })),
    };
  }

  function audit(doc, context) {
    const ctx = context || {};
    const findings = RULES.map((rule) => {
      let r;
      try { r = rule.run(doc, ctx); } catch (e) { r = info('Check could not run: ' + e.message); }
      const evidence = r.evidence || (r.els || []).filter(Boolean).map(snippet);
      return {
        id: rule.id, category: rule.cat, severity: rule.sev, title: rule.title, wcag: rule.wcag || null,
        status: r.status, detail: r.detail, fix: rule.fix,
        evidence: evidence.slice(0, MAX_EVIDENCE), evidenceTotal: evidence.length,
      };
    });
    return {
      tool: 'WebAudit Studio', version: VERSION, date: new Date().toISOString(),
      url: ctx.finalUrl || null, requestedUrl: ctx.url || null, mode: ctx.rendered ? 'rendered' : ctx.headers ? 'live' : 'source',
      ...summarise(findings), facts: facts(doc), findings,
    };
  }

  /** Append findings from another engine (axe-core) and recompute the score. */
  function extend(report, extra) {
    const findings = report.findings.concat(extra);
    return { ...report, ...summarise(findings), findings };
  }

  /** What changed between two reports of the same page. */
  function compare(before, after) {
    const old = new Map(before.findings.map((f) => [f.id, f]));
    const rank = { fail: 2, warn: 1 };
    const fixed = [], regressed = [];
    for (const f of after.findings) {
      const o = old.get(f.id);
      const was = rank[o && o.status] || 0, now = rank[f.status] || 0;
      if (now > was) regressed.push(f);
      else if (now < was && f.status !== 'na') fixed.push(f);
    }
    return { scoreDelta: (after.score || 0) - (before.score || 0), fixed, regressed };
  }

  /** Problems only visible across pages. */
  function site(reports) {
    const group = (key) => {
      const m = new Map();
      reports.forEach((r) => { const v = r.facts[key]; if (v) m.set(v, (m.get(v) || []).concat(r.url)); });
      return Array.from(m, ([value, urls]) => ({ value, urls })).filter((g) => g.urls.length > 1);
    };
    const scored = reports.filter((r) => r.score !== null);
    return {
      pages: reports.length,
      score: scored.length ? Math.round(scored.reduce((a, r) => a + r.score, 0) / scored.length) : null,
      duplicateTitles: group('title'), duplicateDescriptions: group('description'),
    };
  }

  return { VERSION, CATEGORIES, WEIGHT, RULES, audit, extend, compare, site, accessibleName };
});
