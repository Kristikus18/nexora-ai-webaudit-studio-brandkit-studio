# Security

Report vulnerabilities privately through **Security > Report a vulnerability** on GitHub. Please do not open a public issue.

## Threat model

WebAudit loads pages chosen by the user and handles their content as hostile.

| Risk | Protection |
|---|---|
| A page or redirect reaches the local network (SSRF) | Only `http` and `https`, a port allowlist, and a check of every resolved address on every redirect. The connection uses the address that was checked |
| A rendered page reaches the local network through a redirect, frame or WebSocket | All Chromium traffic goes through a local gateway with the same address rules |
| A rendered page attacks the browser | Chromium's sandbox is on, and WebAudit refuses to render when it cannot start |
| Another website calls the local server | Exact `Host` and `Origin` checks, JSON content type required, loopback only |
| Page content runs in a report | Escaped output, and a report policy that blocks scripts |
| Page text controls the terminal | Control characters are removed from command-line output |
| Spreadsheet formulas in CSV | Cells that start with a formula character are prefixed |
| Very large or compressed bodies | 5 MB limit after decompression, 15 second limit |

## Known limits

- With `--use-proxy`, the proxy resolves names, and rendered pages can reach whatever the proxy allows, for example after a redirect. The proxy's own rules must protect the internal network. Hosts in `NO_PROXY` are contacted directly.
- `--no-sandbox` turns off Chromium's sandbox. Use it only in a container without data or credentials.
- `--allow-private` turns the address checks off, also for everything a rendered page loads.
