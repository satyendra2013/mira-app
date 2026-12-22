# Changelog

All notable changes to MIRA are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [0.1.0-beta.1] — 2026-12-22

First public beta release of MIRA.

### Added

- Everything listed under [1.0.0] in [CHANGELOG.md](https://github.com/satyendra2013/mira-app/blob/main/CHANGELOG.md) — this is the full feature set shipped as a public beta for feedback before the stable GA release.
- Refreshed UI: new design tokens, light/dark themes, shared UI primitives and lucide icons across all screens.

### Notes

- Beta builds are **unsigned**. macOS: right-click MIRA.app → Open (or run `xattr -cr /Applications/MIRA.app`). Windows: SmartScreen → More info → Run anyway.
- This is a **beta release**. Core functionality is complete and tested. Feedback from real-world usage will inform `0.1.0-beta.2` and subsequent patches before the `1.0.0` stable release.
- Report issues at [github.com/satyendra2013/mira-app/issues](https://github.com/satyendra2013/mira-app/issues)

[0.1.0-beta.1]: https://github.com/satyendra2013/mira-app/releases/tag/v0.1.0-beta.1

---

## [1.0.0] — _Upcoming stable release_

### Added

- **Dual reasoning engines**: Native Agent Engine (NAE, default) and RLM Engine — select in Settings → Engine
- **Native Agent Engine**: Direct LLM API calls with built-in token budget management, automatic context compaction (sliding window + selective pruning), conversation summarisation, and episodic memory
- **Multi-agent orchestration** in NAE: single / multi / auto modes with configurable sub-agent parallelism
- **RLM Engine**: Python-based recursive reasoner that writes and executes code in a sandboxed REPL, iterating until answers are verifiably correct
- **Five built-in Skills**: Life Sciences Expert, Coding & Architecture, Financial Analyst, Security Reviewer, Research Synthesizer
- **Three built-in Workflows**: Research Report Pipeline, Code Review Pipeline, Document Deep Dive
- **Custom Skills**: Create in plain language with model override controls (temperature, max iterations, max tokens) and per-skill MCP allowlists
- **Custom Workflows**: Multi-step pipelines with prompt / transform / human_review step types; `continue` / `retry:N` / `skip` routing rules
- **Workflow version history**: Every edit creates a new version; restore any prior version
- **Skill version history**: Same append-only versioning as workflows
- **Document Context Manager**: Upload PDF, DOCX, TXT, MD, CSV, JSON, PY, JS, TS, HTML — up to 50 MB; background worker parsing with chunk-count tracking
- **Per-session document toggles**: Include or exclude individual documents from any session without re-uploading
- **MCP Tool Integration**: Connect `stdio` and `SSE` MCP servers; per-server keychain-encrypted secrets; global and per-session scoping; automatic tool discovery
- **Eval Framework**: Full evaluation lifecycle — LLM judge, rule-based (json_schema, regex, keyword_contains/excludes, length, custom_js), similarity, and metric evaluators
- **Eval Profiles**: Group evals with per-eval weight overrides and composite pass thresholds
- **Eval Dashboard**: Conversations tab with date/profile/status filters, Eval Health sparklines, A/B comparison
- **Human review**: Override eval scores with notes; per-profile override tracking
- **Eval export**: Configurable export of eval results
- **Background eval worker**: Pause/resume with throttle detection
- **Activity Center**: Real-time monitor of all in-flight queries across both engines
- **REPL Console**: Full transparency into engine stdin/stdout/stderr with colour-coded streams and automatic credential redaction
- **Persistent sessions**: All conversations stored in local SQLite; pin, rename, tag sessions
- **AWS Bedrock integration**: IAM credential storage via OS keychain; STS `GetCallerIdentity` connection test
- **Anthropic, OpenAI, Ollama**: Full provider support across both engines with per-provider model lists
- **API Token manager**: Label-keyed secrets stored in OS keychain; injected into engine as environment variables
- **Dark / Light / System themes**
- **Keyboard shortcuts**: ⌘1–5 for views, ⌘N new chat, ⌘U upload, ⌘\` console, ⌘, settings
- **System tray** with quick actions; native OS menu bar
- **Auto-updater** scaffolding via `electron-updater`
- **Bundled Python 3.11**: No separate Python install required on any platform
- **Compiled engine bytecode**: Python engines ship as `.pyc` — no readable source in the distribution package
- Cross-platform: macOS 12+, Windows 10+, Linux (x64)

[1.0.0]: https://github.com/satyendra2013/mira-app/releases/tag/v1.0.0
