# Providers, permission and billing

Checked on 31 December 2026. Providers change these rules often, so follow the links before you rely on them.

## Summary

| Your account | Works through | Extra charges |
|---|---|---|
| ChatGPT Plus | Codex CLI, signed in with ChatGPT | None from NEXORA. If your account holds ChatGPT credits, OpenAI can use them after the plan limit |
| Claude Max | Monthly API credits with an API key | None while the credits last and auto-reload is off |
| Claude Max | Claude Code, signed in with the plan | None while usage credits are off. Permission for this use is not clearly stated |

A ChatGPT Plus plan includes **no** API credits. OpenAI's subscriber API credits cover Pro and Business. Claude Max includes monthly API credits.

## ChatGPT plan

Codex CLI supports two sign-ins: a ChatGPT plan, or an API key with separate billing. NEXORA accepts only the first. Before every turn it runs `codex login status`, and it removes `OPENAI_API_KEY` and `CODEX_API_KEY` from the process.

OpenAI recommends API keys for CI and unattended jobs. NEXORA runs on your computer, for you, when you press a button. Do not host it for other people with your account.

OpenAI also offers a sign-in flow for open-source apps that use a person's ChatGPT plan. NEXORA does not use it yet.

To avoid extra charges: do not buy ChatGPT credits, and leave automatic reload off.

Sources: [Codex authentication](https://developers.openai.com/codex/auth), [Codex with a ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), [plan usage in other apps](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites), [sign-in for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source), [API credits for subscribers](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions).

## Claude API credits (recommended for Claude Max)

Anthropic asks developers who build on its agent tools to use API keys. Max plans can claim monthly API credits for a linked Claude Console organization, and `claude -p` can use them with an API key from that organization. When they are used up and the organization has no other credits, requests stop.

1. Claim the credits and link the Console organization. See the article below.
2. In Claude Console, leave **auto-reload off** and do not buy additional credits.
3. Create an API key there and set `ANTHROPIC_API_KEY` in the terminal. Do not put it into a file of this project.
4. Start with a monthly limit: `python server.py --claude-credits 20`.

NEXORA cannot see whether a credit was included or bought. Its own limit is a second safeguard: it records the cost that Claude Code reports in `~/.nexora/claude-credits.json`, allows at most $0.50 per answer, and stops at your monthly limit. Claude Code checks the limit between model calls, so one long answer can exceed it slightly. A stopped answer is counted at the full $0.50, unless it was stopped before Claude Code started. An answer that ends in the next month counts for the month in which it began (UTC). Run only one NEXORA with credits at a time, because two could write the record in the same moment.

Sources: [monthly API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans), [Agent SDK and plans](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan).

## Claude plan limits (off by default)

`python server.py --claude-plan` starts your own, unmodified Claude Code with your own sign-in. NEXORA does not see or store the credentials.

**The rules do not clearly cover this case.** Anthropic does not permit third-party developers to offer Claude.ai login in their apps, or to route requests through plan credentials on behalf of their users. The same page says that this does not prevent a person from signing in to the unmodified Claude Code with their own subscription, and the documentation describes running `claude -p` from other programs. It does not say whether a local open-source app that starts `claude -p` for the person at the keyboard is allowed.

So the connection is off unless you turn it on. Ask Anthropic if you are unsure, and never use it to serve other people. Turn off usage credits in your Claude settings to rule out extra charges.

Sources: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [authentication](https://code.claude.com/docs/en/authentication), [running Claude Code from programs](https://code.claude.com/docs/en/headless).

## What NEXORA does not do

It does not reuse browser cookies, copy tokens, imitate official clients, automate the ChatGPT or Claude websites, or rotate accounts. Contributions that add this will be declined.
