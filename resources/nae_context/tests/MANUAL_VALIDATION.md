# NAE Manual Validation Scenarios — Phase 8.3

Use these scenarios to validate the Native Agent Engine (NAE) end-to-end in the
Electron app. They complement the automated unit/integration suites and focus on
behaviour that is hard to assert deterministically with a fake LLM.

## Setup

1. Start the app in dev mode from `mira-app/`:
   ```bash
   npm run dev
   ```
2. Configure a real LLM provider (OpenAI / Anthropic / Bedrock / Ollama) in
   Settings. Store the API key in the OS keychain when prompted.
3. Create a new chat session and switch the engine to **NAE**.
4. For these scenarios, attach the sample file `demo-files/NovaTech_Financials_2022_2024.csv` when instructed. The prompts are tuned for the Claude Sonnet 4-5 model, but any NAE-supported provider should work.

## Scenarios

### 1. Long-context compaction (200k tokens)

**Goal:** The engine keeps the context within budget and emits a truncation
banner instead of crashing.

**Steps:**

1. Paste a large document (~300 paragraphs or the `fake-data/` CSV files
   concatenated) into the chat across several turns.
2. Ask: _"Summarise the key trends across all the data I shared."_
3. Watch the activity feed.

**Expected:**

- `context_truncated` event appears in the activity feed with a dropped-turn
  count.
- Final response is coherent and references earlier parts of the conversation.
- No `Token budget exhausted` error.

### 2. Multi-tool plan execution

**Goal:** NAE creates a plan, executes multiple built-in tools, and updates
state.

**Steps:**

1. Attach `demo-files/NovaTech_Financials_2022_2024.csv`.
2. Ask: _"Load the file, compute year-over-year revenue growth for 2023 and 2024,
   and chart quarterly revenue with net income on a secondary axis."_
3. Wait for the run to finish.

**Expected:**

- Activity feed shows a plan with at least two steps.
- `code_interpreter` tool call executes.
- A plot artifact appears inline (Claude Sonnet 4-5 should produce a dual-axis
  line chart).
- Final answer contains numeric YoY growth rates and a brief interpretation.
- Task state is saved (resuming the session later continues from the next step).

### 3. Transient LLM timeout retry

**Goal:** A transient provider timeout is retried and the turn eventually
succeeds.

**Steps:**

1. Use a provider that can occasionally time out (e.g., Bedrock with a large
   model during peak load) or simulate by throttling your network briefly.
2. Ask a simple question: _"What is 2 + 2?"_
3. Watch the activity feed / logs.

**Expected:**

- Logs show _"LLM stream failed (attempt N), retrying"_.
- After a short pause the model streams a normal answer.
- No permanent error turn is shown to the user.

### 4. Session resume across app restarts

**Goal:** A multi-step task survives an app restart.

**Steps:**

1. Start a task with a plan (e.g., scenario 2).
2. After one step completes, quit the app completely.
3. Re-open the app and load the same session.
4. Send: _"Continue."_

**Expected:**

- A `welcome_back` status event shows the resumed step.
- The next step executes without regenerating the entire plan.
- Final answer references work done before the restart.

### 5. Multi-agent mode

**Goal:** Complex, parallel tasks are decomposed into sub-agents.

**Steps:**

1. Ask a question that signals parallel analysis, e.g.:
   _"Analyse NovaTech's financials from 2022 to 2024. Compare profitability trends
   with leverage trends, and explain whether the company is getting healthier or
   riskier."_
2. Wait for execution.

**Expected:**

- `spawning_agents` status event appears.
- Activity feed shows progress from multiple sub-agents (e.g., one for
  profitability, one for leverage/risk).
- A final synthesised answer combines the sub-agent outputs.

### 6. Episodic memory recall

**Goal:** Facts from earlier in the session are injected into later turns.

**Steps:**

1. Say: _"I am most interested in NovaTech's net income and debt levels."_
2. Have at least one unrelated turn.
3. Ask: _"Which metrics should I watch most closely in this dataset?"_

**Expected:**

- A `memory_loaded` chip appears in the activity feed.
- The answer mentions net income and debt without being asked explicitly.

### 7. Reflection memory lesson learning

**Goal:** Failed or corrected behaviour is remembered across sessions.

**Steps:**

1. Ask the engine to perform a calculation that initially fails (e.g., by
   referencing a file that does not exist).
2. Correct it by providing the right file path.
3. Start a brand new session.
4. Ask a similar calculation using the original ambiguous phrasing.

**Expected:**

- `reflection_lessons.json` in the user data directory contains a lesson.
- The second session avoids the original mistake or asks for clarification
  sooner.

### 8. UI activity feed states

**Goal:** The renderer activity feed accurately reflects engine state.

**Steps:**

1. Run scenario 2 and expand the activity feed.
2. Trigger a long-context turn (scenario 1).

**Expected:**

- Feed shows: planning → executing → tool calls → tool results → reflecting →
  completed/error.
- `context_truncated` banner appears during compaction.
- Memory chip shows fact count when episodic memory is loaded.
- Retry banner appears if a step is retried.

### 9. Document generation artifact

**Goal:** The built-in `generate_document` tool produces a downloadable file.

**Steps:**

1. Ask: _"Create an Excel workbook from NovaTech's financials with three sheets:
   (1) quarterly P&L, (2) year-over-year growth rates, and (3) a simple balance
   sheet summary."_
2. Wait for completion.

**Expected:**

- A `generate_document` tool call is shown.
- The generated `.xlsx` file appears inline with a download/open action.
- File size and name match the request.

## Sign-off checklist

- [ ] Scenarios 1–4 pass with Claude Sonnet 4-5 or another NAE provider.
- [ ] Scenarios 5–9 pass with at least one provider.
- [ ] No crashes or hangs during any scenario.
- [ ] Activity feed renders every expected status event.
- [ ] Regression test suites still pass:
  ```bash
  npm run test:unit
  npm run typecheck
  python -m pytest resources/nae_context/tests/
  ```
