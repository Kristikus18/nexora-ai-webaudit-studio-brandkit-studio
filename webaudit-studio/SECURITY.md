# Security

Report vulnerabilities privately through **Security > Report a vulnerability** on GitHub. Please do not open a public issue.

## Threat model

WebAudit loads pages chosen by the user and handles their content as hostile.

| Risk | Protection |
|---|---|
| A page or redirect reaches the local network (SSRF) | Only `http` and `https`, a port allowlist, and a check of every resolved address on every redirect. The connection uses the address that was checked |
| Another website calls the local server | Exact `Host` and `Origin` checks, JSON content type required, loopback only |
| Page content runs in a report | Escaped output, and a report policy that blocks scripts |
| Spreadsheet formulas in CSV | Cells that start with a formula character are prefixed |
| Very large or compressed bodies | 5 MB limit after decompression, 15 second limit |

## Known limits

- With `--render`, scripts of the audited page run in a sandboxed Chromium. Subresource hosts are checked before each request, but Chromium resolves the name again, so a DNS answer that changes in between is not covered.
- With `--use-proxy`, the proxy resolves names. Its own rules must protect the internal network.
- `--allow-private` turns the address checks off.
