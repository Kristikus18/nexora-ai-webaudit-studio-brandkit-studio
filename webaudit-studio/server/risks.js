'use strict';
/* One wording for the options that switch protection off: used by the server start, the command line and the page. */
const RISKS = [
  ['allowPrivate', '--allow-private', 'Audited pages can reach this computer and your local network, for example a router or an internal service. Audit only sites you trust.'],
  ['useProxy', '--use-proxy', 'Addresses are checked by name only. The proxy resolves them, so an audited page may reach private systems that the proxy can reach.'],
  ['noSandbox', '--no-sandbox', 'Chromium renders pages without its sandbox. A malicious page could take over this user account. Use it only in a disposable container.'],
];
const activeRisks = (settings) => RISKS.filter(([key]) => settings[key]).map(([, flag, text]) => ({ flag, text }));

function warnRisks(settings, stream = process.stderr) {
  const mark = stream.isTTY ? (s) => `\u001b[1;33m${s}\u001b[0m` : (s) => s;
  for (const { flag, text } of activeRisks(settings)) stream.write(`${mark(`WARNING ${flag}`)}  ${text}\n`);
}
module.exports = { activeRisks, warnRisks };
