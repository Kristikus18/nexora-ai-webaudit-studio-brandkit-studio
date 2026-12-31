'use strict';
/* robots.txt matching as described in RFC 9309. */
function parseRobots(source) {
  const groups = [], sitemaps = [];
  let group = null, collecting = false;
  for (const raw of source.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(raw.replace(/#.*/, ''));
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2];
    if (key === 'sitemap') { sitemaps.push(value); continue; }
    if (key === 'user-agent') {
      if (!collecting) { group = { agents: [], rules: [] }; groups.push(group); collecting = true; }
      group.agents.push(value.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && group) {
      collecting = false;
      if (value) group.rules.push({ allow: key === 'allow', path: value });
    }
  }
  return { groups, sitemaps };
}

/** Linear-time wildcard match; a regular expression could backtrack on hostile rules. */
function matches(pattern, path) {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0])) return false;
  if (parts.length === 1) return !anchored || path === parts[0];
  let at = parts[0].length;
  const last = parts.length - 1;
  for (let i = 1; i <= last; i++) {
    if (i === last && anchored) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return true;
}

function check(robots, agent, path) {
  const name = agent.toLowerCase();
  let groups = robots.groups.filter((g) => g.agents.includes(name));
  if (!groups.length) groups = robots.groups.filter((g) => g.agents.includes('*'));
  let best = null;
  for (const rule of groups.flatMap((g) => g.rules)) {
    if (!matches(rule.path, path)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return { allowed: !best || best.allow, rule: best ? `${best.allow ? 'Allow' : 'Disallow'}: ${best.path}` : null };
}

module.exports = { parseRobots, check };
