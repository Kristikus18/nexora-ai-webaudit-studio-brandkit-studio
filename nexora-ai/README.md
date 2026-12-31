# NEXORA AI

Let several AI models work on one task. They propose, criticise and revise, and NEXORA keeps a list of what they agree on, still dispute or cannot verify.

![A finished discussion with progress and claims](docs/session.png)

*The screenshot shows test data, not output of a real model.*

NEXORA runs on your computer. It uses connections you already have: local models through Ollama, your ChatGPT plan through the official Codex CLI, Claude through the official Claude Code CLI, or any chat by copy and paste.

## Start

You need Python 3.10 or newer. There is nothing to install. Download a [release](https://github.com/Kristikus18/nexora-ai-webaudit-studio-brandkit-studio/releases) or clone the repository, then run this in the `nexora-ai` folder:

```sh
python server.py
```

Open the address it prints, describe a task and choose a connection for each agent.

Without Python you can open `index.html` and carry prompts and answers by hand between any chats.

## Connections

| Connection | Set up | What it uses |
|---|---|---|
| Any chat, by hand | Nothing | Whatever the chat uses |
| Ollama | Install [Ollama](https://ollama.com/), then `ollama pull <model>` | Your computer |
| ChatGPT plan | `npm install -g @openai/codex`, then `codex login` | The Codex allowance of your ChatGPT plan |
| Claude API credits | Install Claude Code, set `ANTHROPIC_API_KEY`, start with `--claude-credits 20` | API credits, with a monthly limit you set |
| Claude plan | Install and sign in to Claude Code, start with `--claude-plan` | Your Claude plan limits. Read the note on permission first |

NEXORA never asks for a password or token, and never changes to another billing source on its own. **Read [docs/PROVIDERS.md](docs/PROVIDERS.md) before you connect a paid account.** It explains what each provider allows and how to rule out extra charges.

## What it does

- **Two to five agents**, each with its own role, instruction, connection and model. Four role presets: debate, code review, fact check, decision.
- **Claims list.** Agents mark statements as agreed, disputed or unverified, so disagreements stay visible.
- **Independent first round.** Optionally, agents answer before they see each other, so the first answer does not steer the rest.
- **Early finish** when nothing is disputed at the end of a round.
- **No lost work.** If a model fails or a limit is reached, earlier answers stay. Continue later, or answer that turn by hand.
- **Real stop.** Stopping ends the command-line process at once. Ollama stops at its next token.
- **Sessions** stay in your browser and can be saved as Markdown or JSON.

## Limits

- Models can agree and still be wrong. "Agreed" is the opinion of the last model that spoke, not a verified fact.
- Agents cannot browse the web, read files or run code. Paste what they need into the task.
- Small local models do not always follow the format of the claims list.
- The command-line connections have not been tested on Windows.
- NEXORA has been tested with stand-ins for all providers, and with the real Codex CLI and Claude Code up to the sign-in step. If a new CLI version changes its behaviour, please report it.

## Project layout

| Path | Purpose |
|---|---|
| `server.py` | Local web server |
| `providers.py` | Ollama, Codex CLI and Claude Code connections |
| `js/orchestrator.js` | Turn order, prompts, claims, session files |
| `js/app.js`, `index.html` | Interface |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Ideas for next steps: streaming answers, OpenAI's sign-in flow for open-source apps, attaching files, a quality comparison between one model and a discussion.

NEXORA is an independent project. It is not affiliated with or endorsed by OpenAI, Anthropic or Ollama.

[MIT](LICENSE). The Onest typeface uses the [SIL Open Font License](fonts/OFL.txt).
