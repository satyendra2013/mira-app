<div align="center">

<br/>

<img src="resources/icons/icon.png" alt="MIRA" width="128" />

# MIRA

### The open-source agent harness for your desktop

Two reasoning engines, MCP tools, skills, workflows, boards and evals — around the model you choose. Your data, credentials and history stay on your machine.

<br/>

[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](LICENSE)
[![Status](https://img.shields.io/badge/status-open_beta-f59e0b?style=for-the-badge)](https://github.com/satyendra2013/mira-app/releases)
[![Electron](https://img.shields.io/badge/Electron-42-47848F?style=for-the-badge&logo=electron&logoColor=white)](https://www.electronjs.org)
[![Python](https://img.shields.io/badge/Python-3.11_bundled-3776AB?style=for-the-badge&logo=python&logoColor=white)](https://www.python.org)

[![AWS Bedrock](https://img.shields.io/badge/AWS_Bedrock-FF9900?style=for-the-badge&logo=amazonaws&logoColor=white)](https://aws.amazon.com/bedrock)
[![Anthropic](https://img.shields.io/badge/Anthropic-D4A27F?style=for-the-badge)](https://www.anthropic.com)
[![OpenAI](https://img.shields.io/badge/OpenAI-412991?style=for-the-badge&logo=openai&logoColor=white)](https://platform.openai.com)
[![Ollama](https://img.shields.io/badge/Ollama-000000?style=for-the-badge)](https://ollama.com)

[Documentation](https://docs.mira-app.dev) · [Releases](https://github.com/satyendra2013/mira-app/releases) · [Report a bug](https://github.com/satyendra2013/mira-app/issues)

<br/>

<img src="docs/_assets/screenshot-chat.png" alt="MIRA desktop app" width="900" />

</div>

---

> **Open beta.** MIRA is usable day to day, but expect rough edges. Issues and pull requests are welcome.

## What is MIRA?

A language model on its own answers one prompt at a time. MIRA is the **harness** around it: it plans, runs code, calls your tools, remembers what it learned and lets you measure the results — in a desktop app for macOS, Windows and Linux.

| Capability       | What you get                                                                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Two engines**  | **NAE** plans work, runs up to four sub-agents and reflects on each step. **RLM** writes Python, runs it locally and iterates until the result holds. Switch in Settings → Engine. |
| **Any model**    | Anthropic, OpenAI, AWS Bedrock or Ollama — configured separately for each engine, with custom model IDs and base URLs                                                              |
| **Documents**    | PDF, DOCX, TXT, MD, CSV, JSON, HTML and code files up to 50 MB                                                                                                                     |
| **File output**  | NAE generates PDF, Word, Excel and PowerPoint files                                                                                                                                |
| **Charts**       | Plotly and matplotlib charts render inline                                                                                                                                         |
| **Skills**       | 11 built-in expert personas plus your own, with model overrides, MCP allowlists and version history                                                                                |
| **Workflows**    | 7 built-in pipelines plus your own — prompt, condition, transform and human-review steps                                                                                           |
| **MCP**          | stdio and URL-based servers (Streamable HTTP with SSE fallback), globally or per session                                                                                           |
| **Boards**       | Dashboards on Snowflake, Databricks, PostgreSQL, MySQL, SQL Server, CSV/JSON or MCP, with 14 panel types, scheduled refresh and a Q&A panel                                        |
| **Evals**        | LLM-judge, rule, similarity and metric evaluators, weighted profiles and A/B comparison                                                                                            |
| **Memory**       | NAE compacts long conversations and learns preferences and lessons across sessions                                                                                                 |
| **Usage**        | Estimated spend, tokens and messages by model, feature and session                                                                                                                 |
| **Transparency** | Live REPL console, Activity center and optional structured JSONL run logs                                                                                                          |

## Install

Download the latest build from [Releases](https://github.com/satyendra2013/mira-app/releases).

| Platform              | Package                           |
| --------------------- | --------------------------------- |
| macOS (Apple Silicon) | `.dmg` or `.zip`                  |
| Windows (x64)         | NSIS installer or portable `.exe` |
| Linux (x64)           | `.AppImage`, `.deb` or `.rpm`     |

Python 3.11 is bundled. On first launch MIRA creates a private virtual environment and installs its dependencies, which takes about a minute.

Beta builds are not code-signed yet, so your OS will warn on first launch.

<details>
<summary><strong>macOS: "MIRA is damaged" or "cannot be opened because the developer cannot be verified"</strong></summary>

Move MIRA to Applications, then run:

```bash
xattr -cr /Applications/MIRA.app
```

Alternatively, for the "cannot be verified" message, open **System Settings → Privacy & Security**, scroll to the notice for MIRA and click **Open Anyway**.

</details>

<details>
<summary><strong>Windows: "Windows protected your PC"</strong></summary>

Click **More info → Run anyway**.

</details>

<details>
<summary><strong>Linux: AppImage won't start</strong></summary>

```bash
chmod +x MIRA-*.AppImage
```

</details>

## Quick start

1. **Add a provider.**
   - **Anthropic / OpenAI** — **Settings → API Tokens**, choose the preset and paste your key.
   - **AWS Bedrock** — **Settings → Bedrock / AWS**, enter your keys and region, then **Test Connection**.
   - **Ollama** — install [Ollama](https://ollama.com), run `ollama pull llama3.2`, and select Ollama as the provider. No key needed.
2. **Pick an engine and model** in **Settings → Engine** (⌘,). The Native Agent Engine is selected by default (OpenAI `gpt-4o`); click the RLM Engine card to switch.
3. **Start a chat** (⌘N), attach a file if you like (⌘D opens the Documents panel), and ask a question.

Full guide: [docs.mira-app.dev](https://docs.mira-app.dev).

## Privacy

- **No telemetry.** No analytics, crash reporting or usage tracking.
- **Local storage.** Sessions, documents, boards and evals live in SQLite and DuckDB files in your user-data folder.
- **Encrypted credentials.** Stored in `credentials.json`, encrypted with Electron `safeStorage` (macOS Keychain, Windows DPAPI, Linux secret service). On Linux without a keyring, values fall back to plaintext with `0600` permissions.
- **Network calls.** Your model provider, MCP servers and board connectors you configure; a GitHub update check at launch; and a connectivity probe (`HEAD` to google.com, aws.amazon.com, 1.1.1.1) every 30 seconds used by the eval queue. With Ollama, no prompt content leaves your machine.

Details: [Privacy & Data](https://docs.mira-app.dev/core-concepts/privacy-and-data).

| Platform | Data folder                           |
| -------- | ------------------------------------- |
| macOS    | `~/Library/Application Support/MIRA/` |
| Windows  | `%APPDATA%\MIRA\`                     |
| Linux    | `~/.config/MIRA/`                     |

## Build from source

Requires Node.js and npm.

```bash
git clone https://github.com/satyendra2013/mira-app.git
cd mira-app
npm install
npm run download-python && npm run compile-engines
npm run dev
```

| Command                                   | Purpose                         |
| ----------------------------------------- | ------------------------------- |
| `npm run dev`                             | Run with hot reload             |
| `npm test`                                | Jest unit and integration tests |
| `npm run lint` / `npm run typecheck`      | Code quality                    |
| `npm run package:mac` / `:win` / `:linux` | Build installers                |

See [CONTRIBUTING.md](CONTRIBUTING.md) for architecture and conventions.

## Security

Please report vulnerabilities privately — see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Satyendra Pandit
