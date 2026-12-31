# Changelog

## 0.2.0 (2026-12-31)

### Added
- ChatGPT plan through Codex CLI, Claude API credits with a monthly limit, and optional Claude plan limits through Claude Code
- A connection and model per agent, two to five agents, editable roles, four presets
- Claims list, independent first round, early finish
- Continue after an error, answer a turn by hand, remove the last answer
- Saved sessions, import, Markdown export, dark mode, phone layout

### Changed
- Stop ends the running process or local generation
- Session files have a versioned format. Files from 0.1 can be opened

### Fixed
- A turn that was stopped before its process started could still run and book part of the Claude budget
- A Claude turn that ended in the next month was corrected in the wrong month, which left a negative total
- A request over the size limit could end in a dropped connection instead of an error message
- The page opened under `localhost`, but every request was refused
- Ollama dropped the start of long prompts without a message, and answers were cut at 1200 tokens
- An error in one turn ended the whole session
- Later rounds repeated the instructions of the first round
- An unexpected Ollama reply was reported as invalid user input

## 0.1.0
- Prototype: three fixed roles, manual relay and Ollama
