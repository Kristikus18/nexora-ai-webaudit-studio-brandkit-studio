(function () {
  'use strict';
  const N = globalThis.Nexora, $ = (id) => document.getElementById(id);
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined)); return n; };
  const color = (n, i) => { n.style.setProperty('--c', `var(--a${i % 5})`); return n; };
  const MANUAL = { id: 'manual', label: 'Any chat, by hand', billing: 'You copy the prompt into a chat and paste the answer back.', ready: true, detail: '', models: [], needsModel: false };
  const STORE = 'nexora.sessions.v2', MAX_SAVED = 30;
  let providers = [MANUAL], agents = [], preset = 'debate', session = null, run = null, byHand = false;

  function say(message, error) { $('status').textContent = message; $('status').classList.toggle('error', !!error); }
  const provider = (id) => providers.find((p) => p.id === id);

  // --------------------------------------------------------------- setup
  async function loadProviders() {
    providers = [MANUAL];
    if (location.protocol !== 'file:') {
      try { const r = await fetch('/api/providers'); if (r.ok) providers = providers.concat(await r.json()); } catch { /* static hosting: by hand only */ }
    }
    renderAgents();
    if (providers.length === 1) say('Only answers by hand are available. Run "python server.py" to connect local models, ChatGPT or Claude.');
    else if ($('status').textContent.startsWith('Only answers')) say('');
  }
  function renderPresets() {
    $('presets').replaceChildren(...Object.entries(N.PRESETS).map(([id, p]) => {
      const b = el('button', { type: 'button', textContent: p.label, title: p.hint }); b.setAttribute('aria-pressed', String(id === preset));
      b.onclick = () => { const old = agents; preset = id; agents = N.agentsFrom(id).map((a, i) => ({ ...a, provider: old[i]?.provider || 'manual', model: old[i]?.model || '' })); renderPresets(); renderAgents(); };
      return b;
    }));
  }
  function renderAgents() {
    $('agents').replaceChildren(...agents.map((a, i) => {
      const p = provider(a.provider) || { ...MANUAL, id: a.provider, label: a.provider, ready: false, detail: 'This connection is not available' };
      const field = (label, node) => { node.setAttribute('aria-label', `${label}, agent ${i + 1}`); return node; };
      const name = field('Name', el('input', { value: a.name, maxLength: 60 })); name.oninput = () => { a.name = name.value; };
      const sel = field('Connection', el('select', {}, ...providers.map((x) => el('option', { value: x.id, textContent: x.label + (x.ready ? '' : ' (not ready)'), selected: x.id === a.provider }))));
      sel.onchange = () => { a.provider = sel.value; a.model = provider(sel.value).needsModel ? provider(sel.value).models[0] || '' : ''; renderAgents(); $('agents').children[i].querySelector('select').focus(); };
      let model;
      if (p.needsModel) { model = el('select', {}, ...(p.models.length ? p.models : ['']).map((m) => el('option', { value: m, textContent: m || 'No models', selected: m === a.model }))); model.onchange = () => { a.model = model.value; }; }
      else { model = el('input', { value: a.model, placeholder: a.provider === 'manual' ? 'Chat name' : 'Default model', maxLength: 128 }); model.oninput = () => { a.model = model.value; }; if (p.models.length) { model.setAttribute('list', 'models-' + i); } }
      field('Model', model);
      const remove = el('button', { type: 'button', textContent: 'Remove', disabled: agents.length <= N.LIMITS.agents[0] }); remove.setAttribute('aria-label', `Remove agent ${i + 1}`); remove.onclick = () => { agents.splice(i, 1); renderAgents(); };
      const role = field('Instruction', el('textarea', { value: a.instruction, maxLength: 4000 })); role.oninput = () => { a.instruction = role.value; };
      const hint = el('p', { className: 'hint' + (p.ready ? '' : ' bad'), textContent: p.ready ? [p.billing, p.detail && p.detail + '.'].filter(Boolean).join(' ') : p.detail });
      const list = p.models.length && !p.needsModel ? el('datalist', { id: 'models-' + i }, ...p.models.map((m) => el('option', { value: m }))) : null;
      return color(el('div', { className: 'agent' }, el('div', { className: 'line' }, name, sel, model, remove), role, hint, list), i);
    }));
    $('add').disabled = agents.length >= N.LIMITS.agents[1];
    $('turns').textContent = `${agents.length * Number($('rounds').value)} answers in total`;
  }

  // ------------------------------------------------------------- storage
  function saved() { try { const v = JSON.parse(localStorage.getItem(STORE)); return Array.isArray(v) ? v : []; } catch { return []; } }
  function write(list) {
    for (let n = Math.min(list.length, MAX_SAVED); n >= 0; n--) { try { localStorage.setItem(STORE, JSON.stringify(list.slice(0, n))); return n > 0 || !list.length; } catch { /* full: drop the oldest */ } }
    return false;
  }
  function store() { if (!write([session, ...saved().filter((s) => s.id !== session.id)])) say('This session is too large to keep in the browser. Save it as a file.', true); renderSaved(); }
  function renderSaved() {
    const list = saved(); $('saved').hidden = !list.length;
    $('saved').replaceChildren(el('option', { value: '', textContent: 'Saved sessions' }), ...list.map((s) => el('option', { value: s.id, textContent: `${s.created.slice(0, 10)}  ${s.task.slice(0, 50)}`, selected: session?.id === s.id })));
  }

  // ------------------------------------------------------------- answers
  /** Small Markdown subset built from DOM nodes. Model output never becomes HTML. */
  function inline(node, text) {
    for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
      if (/^`[^`]+`$/.test(part)) node.append(el('code', { textContent: part.slice(1, -1) }));
      else if (/^\*\*[^*]+\*\*$/.test(part)) node.append(el('strong', { textContent: part.slice(2, -2) }));
      else node.append(part);
    }
    return node;
  }
  function markdown(text) {
    const box = el('div', { className: 'answer' }); let list = null, para = null;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]; let m;
      if (/^\s*```/.test(line)) { const code = []; while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]); const pre = el('pre', { textContent: code.join('\n'), tabIndex: 0 }); pre.setAttribute('role', 'group'); pre.setAttribute('aria-label', 'Code'); box.append(pre); list = para = null; continue; }
      if (!line.trim()) { list = para = null; continue; }
      if ((m = /^#{1,6}\s+(.*)/.exec(line))) { box.append(inline(el('h3'), m[1])); list = para = null; continue; }
      if ((m = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)/.exec(line))) {
        const tag = m[1] ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) { list = el(tag.toLowerCase()); if (m[1]) list.start = Number(m[1]); box.append(list); }
        list.append(inline(el('li'), m[2])); para = null; continue;
      }
      if (para) para.append(el('br')); else { para = el('p'); box.append(para); }
      list = null; inline(para, line);
    }
    return box;
  }
  function turnNode(t) {
    const secs = t.ms ? `${Math.round(t.ms / 1000)} s` : null, out = t.tokens.output ? `${t.tokens.output.toLocaleString('en')} tokens written` : null;
    return color(el('article', { className: 'turn', id: 'turn-' + t.step }, el('h2', { textContent: t.agent }),
      el('p', { className: 'small', textContent: [`Round ${t.round + 1}`, t.model || 'by hand', secs, out].filter(Boolean).join(', ') }),
      t.contextCut ? el('p', { className: 'note', textContent: 'Older answers were shortened to fit this turn.' }) : null,
      markdown(t.answer), t.truncated ? el('p', { className: 'note', textContent: 'The model stopped at its length limit. This answer is incomplete.' }) : null), t.step % session.agents.length);
  }

  // ------------------------------------------------------------- session
  function render() {
    const s = session, pos = N.next(s);
    $('setup').hidden = true; $('session').hidden = false; $('new').hidden = false;
    $('s-task').textContent = s.task;
    const have = $('transcript').children.length;
    if ($('transcript').dataset.id !== s.id || have > s.turns.length) { $('transcript').replaceChildren(...s.turns.map(turnNode)); $('transcript').dataset.id = s.id; }
    else $('transcript').append(...s.turns.slice(have).map(turnNode));
    const grid = [el('tr', {}, el('td'), ...s.agents.map((a) => el('th', { textContent: a.name, title: a.name, scope: 'col' })))];
    for (let r = 0; r < s.rounds; r++) grid.push(el('tr', {}, el('th', { textContent: `Round ${r + 1}`, scope: 'row' }), ...s.agents.map((a, i) => {
      const step = r * s.agents.length + i; let cell;
      if (s.turns[step]) { cell = el('button', { type: 'button' }); cell.setAttribute('aria-label', `Go to ${a.name}, round ${r + 1}`); cell.onclick = () => $('turn-' + step).scrollIntoView({ behavior: 'smooth' }); }
      else cell = el('span', { className: pos?.step === step ? 'now' : '' });
      return color(el('td', {}, cell), i);
    })));
    $('grid').replaceChildren(...grid);
    const u = N.usage(s);
    $('usage').textContent = [`${s.turns.length} of ${N.total(s)} answers`, u.input + u.output ? `${(u.input + u.output).toLocaleString('en')} tokens` : null, u.cost ? `$${u.cost.toFixed(3)} API credits` : null].filter(Boolean).join(', ');
    const c = N.claims(s);
    $('claims-by').textContent = c ? `As ${c.by} sees it after round ${c.round + 1}` : 'Agents list agreed, disputed and unverified statements once they have read each other.';
    $('claims').replaceChildren(...(c ? N.CLAIM_STATES.slice().reverse().sort((a, b) => (a === 'disputed' ? -1 : b === 'disputed' ? 1 : 0)).flatMap((state) => c.list.filter((x) => x.state === state)).map((x) => { const li = el('li', {}, el('b', { textContent: x.state[0].toUpperCase() + x.state.slice(1) }), x.text.replace(/\*\*/g, '')); li.style.setProperty('--s', `var(--${x.state})`); return li; }) : []));
    const manual = pos && !run && (pos.agent.provider === 'manual' || byHand);
    $('relay').hidden = !manual;
    if (manual && $('relay').dataset.step !== s.id + pos.step) {
      $('relay').dataset.step = s.id + pos.step;
      $('relay-title').textContent = `${pos.agent.name}, round ${pos.round + 1}`;
      $('prompt').value = N.buildPrompt(s, pos).text; $('answer').value = '';
    }
    $('stop').hidden = !pos || (!run && !manual);
    $('resume').hidden = !!run || !!manual || !pos;
    $('resume').textContent = pos ? `Ask ${pos.agent.name}` : '';
    $('manual').hidden = !!run || !!manual || !pos;
    $('undo').hidden = !!run || !s.turns.length;
    renderSaved();
  }

  const endings = { complete: 'Finished. All rounds are done.', settled: 'Finished early. The last agent reports no disputed claims.', stopped: 'Stopped. Remove the last answer to continue from there.' };

  async function ask(pos) {
    const p = provider(pos.agent.provider);
    if (!p) throw new Error(`${pos.agent.provider} is not connected. Start the server or answer this turn by hand`);
    const { text, cut } = N.buildPrompt(session, pos);
    run = { id: crypto.randomUUID(), abort: new AbortController() };
    render(); say(`${pos.agent.name} is answering through ${p.label}`);
    const began = performance.now();
    const r = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: run.abort.signal, body: JSON.stringify({ runId: run.id, provider: p.id, model: pos.agent.model, prompt: text }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return { ...d, ms: performance.now() - began, contextCut: cut };
  }
  async function advance() {
    if (run) return;
    const current = session;
    for (let pos; (pos = N.next(current)) && session === current;) {
      if (pos.agent.provider === 'manual' || byHand) { run = null; render(); say(`Turn ${pos.step + 1} of ${N.total(current)}`); return; }
      try {
        const result = await ask(pos);
        if (session !== current) return;
        N.record(current, result); run = null; store(); render();
      } catch (e) {
        const mine = session === current; run = null;
        if (!mine) return;
        render(); say(e.name === 'AbortError' ? 'Stopped. Earlier answers are saved.' : `${pos.agent.name} could not answer. ${e.message}. Earlier answers are saved.`, e.name !== 'AbortError');
        return;
      }
    }
    if (session === current && current.ended) say(endings[current.ended]);
  }
  function cancel() {
    if (!run) return;
    const { id, abort } = run;
    fetch('/api/cancel', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId: id }) }).catch(() => {});
    abort.abort();
  }
  function open(s) { cancel(); run = null; byHand = false; session = s; $('relay').dataset.step = ''; render(); say(s.ended ? endings[s.ended] : 'This session is not finished.'); scrollTo(0, 0); }

  function start() {
    const bad = agents.find((a) => !provider(a.provider)?.ready);
    if (bad) return say(`${bad.name} has no working connection. ${provider(bad.provider)?.detail || ''}`, true);
    try { session = N.createSession({ task: $('task').value, agents, rounds: $('rounds').value, blind: $('blind').checked, stopEarly: $('early').checked }); }
    catch (e) { say(e.message + '.', true); $('task').focus(); return; }
    byHand = false; store(); render(); scrollTo(0, 0); advance();
  }

  // -------------------------------------------------------------- events
  $('start').onclick = start;
  $('add').onclick = () => { agents.push({ name: `Agent ${agents.length + 1}`, instruction: '', provider: agents.at(-1).provider, model: agents.at(-1).model }); renderAgents(); $('agents').lastChild.querySelector('input').select(); };
  $('refresh').onclick = async () => { say('Checking connections'); await loadProviders(); if (providers.length > 1) say(`Ready: ${providers.filter((p) => p.ready).map((p) => p.label).join(', ')}.`); };
  $('rounds').onchange = renderAgents;
  $('stop').onclick = () => { if (run) cancel(); else { session.ended = 'stopped'; store(); render(); say(endings.stopped); } };
  $('resume').onclick = advance;
  $('manual').onclick = () => { byHand = true; render(); say('Answer this turn by hand. The next agent uses its own connection again.'); };
  $('undo').onclick = () => { session.turns.pop(); session.ended = null; $('relay').dataset.step = ''; store(); render(); say('Last answer removed.'); };
  $('submit').onclick = () => { try { N.record(session, { text: $('answer').value, model: session.agents[N.next(session).index].model }); } catch { return say('Paste the answer first.', true); } byHand = false; store(); render(); advance(); };
  $('copy').onclick = async () => { try { await navigator.clipboard.writeText($('prompt').value); say('Prompt copied.'); } catch { $('prompt').focus(); $('prompt').select(); say('Press Ctrl+C or Cmd+C to copy the selected prompt.'); } };
  $('new').onclick = () => { cancel(); run = null; session = null; $('session').hidden = true; $('setup').hidden = false; $('new').hidden = true; say(''); renderSaved(); $('task').focus(); };
  $('saved').onchange = () => { const s = saved().find((x) => x.id === $('saved').value); if (s) open(s); };
  $('import').onclick = () => $('file').click();
  $('file').onchange = async () => { const f = $('file').files[0]; $('file').value = ''; if (!f) return; try { if (f.size > 2e7) throw new Error('This file is too large'); open(N.importSession(await f.text())); store(); } catch (e) { say(e.message + '.', true); } };
  $('delete').onclick = () => { if (!confirm('Delete this session from the browser?')) return; write(saved().filter((s) => s.id !== session.id)); $('new').click(); say('Session deleted.'); };
  $('exports').onclick = (e) => {
    const f = e.target.dataset.format; if (!f) return;
    const a = el('a', { download: `nexora-${session.created.slice(0, 10)}.${f}`, href: URL.createObjectURL(new Blob([f === 'md' ? N.toMarkdown(session) : JSON.stringify(session, null, 2)], { type: f === 'md' ? 'text/markdown' : 'application/json' })) });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  addEventListener('pagehide', cancel);

  agents = N.agentsFrom('debate'); renderPresets(); renderAgents(); renderSaved(); loadProviders();
})();
