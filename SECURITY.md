# Security

Report vulnerabilities privately through **Security > Report a vulnerability** on GitHub. Please do not open a public issue.

## Threat model

| Risk | Protection |
|---|---|
| Another website starts model requests | Exact `Host` and `Origin` checks, JSON content type required, loopback only |
| Billing moves from a plan to an API key | Provider variables are removed from each process, and the sign-in type is checked before every turn |
| A model's answer tells the next model what to do | Earlier answers are quoted between random markers and labelled as evidence. This lowers the risk but cannot remove it |
| A model reads files or runs commands | Tools are turned off, Codex also runs in a read-only sandbox, and each run starts in an empty folder |
| Model output contains HTML | The page builds text nodes only, and its policy blocks inline scripts |
| Prompts leak through the process list | Prompts are passed through standard input |

Sessions are stored unencrypted in the browser. Prompts and answers go to every provider you choose for the session.
