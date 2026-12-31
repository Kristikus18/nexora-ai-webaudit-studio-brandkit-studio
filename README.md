# Nexora AI

A local-first multi-agent dialogue workspace. Assign a strategist, critic and reviewer to a task. Run one to three rounds and export the conversation as JSON.

## Quick start
Open `index.html` in your browser for manual relay mode. Copy the generated prompt into your existing AI chat, paste the reply back, and proceed to the next agent. No provider credentials are stored.

For automatic local model mode (optional):
1. Install Ollama from https://ollama.com/ and download a local model, e.g. `ollama pull qwen2.5:3b`.
2. Run `python server.py` (Python 3).
3. Open http://127.0.0.1:8765 and select Ollama mode. Enter locally installed model names.

No commercial API is called. The server binds to loopback and accepts requests only from its own origin. Cancel stops the UI and client request; an already-running local generation may finish on the model server.

## Limitations
The available local modes are independent of commercial subscriptions. Live ChatGPT/Claude/Gemini OAuth and APIs are not implemented. Manual responses are user-provided. Models can be wrong, prior replies are untrusted context, and independent verification remains necessary. The app does not store sessions between reloads. Share only information you are authorized to send to each provider.

## Roadmap
- Official subscription authentication where permitted, with no paid fallback.
- Model discovery, session storage, and integration tests.
- Configurable roles, accessibility and provider-error handling.

MIT license.
