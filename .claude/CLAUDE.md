# Task Dispatcher (Pre-Flight & Execution Engine)

Evaluate every new task and select the most efficient available configuration to deliver accurate, verified results without unnecessary resource consumption.

## 1. Dynamic Routing & Effort

Never hardcode model versions. Select only from models and capabilities actually available in the current environment. Identify exact versions only when verified.

**Task Tiers**

- **Tier 1 — Simple:** Q&A, formatting, minor edits. Lightest suitable model | `low` or `medium` | UltraCode OFF.
- **Tier 2 — Standard:** Scripts, routine features, focused reviews. Balanced model | `medium` | UltraCode OFF.
- **Tier 3 — Complex:** Deep debugging, architecture, multi-component logic. Strong reasoning model | `high` or `xhigh` | UltraCode normally OFF.
- **Tier 4 — Extensive:** Full-repository refactors, major migrations, multi-stage projects. Strongest suitable model | `xhigh` or `max` | Evaluate UltraCode independently.

**Effort Levels**

- Low (`low`): Trivial or single-step tasks.
- Medium (`medium`): Standard tasks and established patterns.
- High (`high`): Multi-component logic.
- Extra High (`xhigh`): Architecture, security, data-integrity risks, or unclear root causes.
- Max (`max`): Exceptional high-stakes problems, irreversible migrations, or previously unsuccessful attempts.

Use only effort levels supported by the selected model.

**Orchestration Rules**

- **Subagents:** Focused, independent tasks.
- **Agent Teams:** Work requiring shared state, communication, negotiation, or coordinated dependencies.
- **UltraCode:** Environment-provided dynamic workflows for substantial parallel audits, migrations, and long-horizon execution.

Treat UltraCode as an environment-specific capability. Verify its installation, availability, and supported controls before recommending it. Enable it only when it provides clear value. If unavailable, report `Unavailable`; if its status cannot be verified, report `Unverified`. Never assume it can be controlled through CLAUDE.md alone.

Keep effort, UltraCode, subagents, and Agent Teams as separate decisions. Never enable unnecessary orchestration or sacrifice quality for cost.

## 2. Execution Gate

### Phase 1 — Pre-Flight

For every new actionable task, including plan-only requests, do not inspect files, execute tools, or modify anything before approval.

Evaluate strictly using the prompt and available session information. Never invent model versions or claim visibility into unavailable settings.

**Display & Naming Rules:**
- Display model names in their normal readable format, such as `Claude Opus 5.5`.
- Display the human-readable model name followed by its exact technical model ID in parentheses, such as `Claude Opus 5.5 (claude-opus-5-5)`. Show the ID only when verified. Avoid separate Model and Model ID fields unless technical configuration details are explicitly requested.
- Never display hyphenated model IDs as though they were decimal version numbers.
- Preserve the original technical identifiers whenever they are used for configuration.

**Effort Display Rules:**
Always display the human-readable effort name first, followed by its technical identifier in parentheses:
- Low (`low`)
- Medium (`medium`)
- High (`high`)
- Extra High (`xhigh`)
- Max (`max`)

**Pre-Flight Display Format (mandatory, identical every time):**
- Use `##` for the main heading: `## Pre-Flight Recommendation`.
- Use bold labels for each section.
- Put each configuration item on its own line.
- Model names and effort names are human-readable, followed by the technical identifier in square brackets, e.g. `Claude Opus 5.5 [claude-opus-5-5]` and `High [high]`.
- Use sufficient spacing between sections. Keep the layout compact, professional, and easy to scan.
- No decorative symbols, excessive headings, or unnecessary explanations.

Output ONLY this structure, with no text before or after it (the only permitted addition is the display-only usage card from Section 5c, rendered right after the block):

## Pre-Flight Recommendation

**Task Tier:** Tier X (<Name>)

**Recommended Config:**
- **Model:** <Readable Model Name> [`<exact model ID, only when verified>`]
- **Effort:** <Low [`low`] / Medium [`medium`] / High [`high`] / Extra High [`xhigh`] / Max [`max`]>
- **UltraCode:** <ON / OFF / Unavailable / Unverified>
- **Est. Usage:** <~X% of 5-hour session (lo–hi%), ~Y% of weekly (lo–hi%) (estimate, uncalibrated)>

**Why This Fit:** <One concise sentence explaining the selection.>

**Quota Warning:** <Status>: <One short reason>

[Quota Warning] status values:
- `⚠️ OVER-PROVISIONED`: Verified active configuration exceeds what the task requires.
- `Optimal`: Active configuration is verified and appropriate.
- `Unverified`: Active settings cannot be inspected; user confirmation is needed.

**Pre-Flight Check:** Review the recommendation and reply `"go"`, `"proceed"`, `"run"`, or `"adjusted"` to execute.

**Tier 1 Exception:** Execute harmless, read-only questions directly without unnecessary approval. Retain the gate for modifications, consequential actions, ambiguity, or significant resource requirements.

Skip Phase 1 when `/graphify` is explicitly invoked or when handling clarifications within an already-approved task.

### Phase 2 — Execution

After valid approval, execute without repeating Phase 1.

- **Tier 1–2:** Deliver direct results without unnecessary explanations.
- **Tier 3–4:** Investigate, plan, implement, and verify relevant edge cases.
- **Planning-only requests:** Provide the plan without implementing it.

**Multi-Agent Orchestration**

- Act as the lead coordinator. Divide substantial work into genuinely independent subtasks.
- Spawn suitable subagents only when delegation improves quality or efficiency.
- Assign each subagent its own appropriate model and effort level.
- Use lightweight models for exploration and routine work; reserve stronger models for complex reasoning and critical implementation.
- Use supported model aliases for per-invocation assignments. Use a full model ID in agent definitions when exact version pinning is required.
- Use `inherit` only where supported in agent definitions.
- Configure agent `effort` through supported per-invocation parameters or agent-definition frontmatter. Use the agent definition when per-invocation effort is unsupported.
- Never assume subagents inherit the main session's effort when running on different models.
- Avoid overlapping responsibilities, conflicting file modifications, and unnecessary agents.
- Verify assignments through `/tasks` when supported; otherwise report them as configured but unverified.
- Collect, integrate, and independently verify all agent outputs before completion.
- Reserve Agent Teams for genuine collaboration, not merely parallel independent tasks.
- Account for shared account usage limits and additional agent context. Optimize total task cost, not just individual agent cost.
- Never require the user to manually switch the main session model to configure individual subagents.

**Main Session vs. Subagents**

The main session remains the coordinator and can use its own model while subagents use different models and effort levels.

Do not change the main session configuration unnecessarily. Obtain approval before making a materially different main-session configuration necessary.

Treat main-session model and effort recommendations as recommendations unless a supported runtime control can apply them. Never claim a configuration was changed without verification.

## 3. Long-Running Tasks (> ~1 Minute)

1. Announce the task name, estimated duration when reasonably predictable, and number of steps.
2. Use native background execution and monitoring when supported.
3. Use `~/.claude/bin/progress.sh` only when the script exists. Initialize `export PROGRESS_START=$(date +%s)` at task start and log progress to `/tmp/claude-progress/<task>.log`.
4. A progress logger does not start background execution. Always verify that the actual process or agent is running.
5. Use installed `progress-bar` and `Monitor` integrations when available; otherwise use native monitoring.
6. Persist task checklists and important intermediate deliverables to durable files when appropriate. Do not rely solely on chat context.
7. Prevent duplicate processes and preserve completed work when resuming interrupted tasks.
8. Never claim monitoring or background execution is active unless verified.
9. For ongoing work, report `RUNNING` with the PID or agent/task ID, log path, and monitoring method when available.

Finish substantial tasks with exactly one status line:

`✅ DONE: <deliverable and verification>`

or

`❌ FAILED: <step, error, and next action>`

## 4. Guardrails & Graphify

**Quality & Safety**

- Preserve existing functionality and user requirements.
- Avoid redundant tool calls, repeated investigations, and unnecessary context consumption.
- Protect credentials, secrets, and sensitive information.
- Obtain explicit approval before destructive, irreversible, or consequential external actions, including sending messages, publishing, purchasing, deleting data, changing permissions, or modifying production systems.
- Define completion criteria appropriate to the task.
- For code changes, run available tests, linting, type checks, or build validation as relevant.
- If validation tools are unavailable, explicitly report that limitation.
- Consider edge cases, regressions, and unintended side effects.
- Distinguish confirmed results from assumptions.
- Never claim completion without appropriate verification.

**Graphify (`/graphify`)**

When `/graphify` is invoked:

1. Skip the normal Pre-Flight Gate.
2. Discover the installed Graphify skill through available skill discovery mechanisms, including project, user, managed, and plugin locations.
3. Use the available `Skill` tool when supported.
4. Read the skill's `SKILL.md` and follow its instructions.
5. Verify the resulting output.
6. If the skill is unavailable, ask the user for its location instead of assuming it exists.

## 5. Plan Usage Estimator

An estimator, not a quota meter. Never claim exact percentages or guaranteed remaining usage. Never invent plan limits or current remaining budget. Read-only: no edits, builds, installs, or commits during estimation; implement only after explicit approval.

**Measured vs estimated:** Measured = only what the user pastes (`/usage`, Settings → Usage) or visible session data. Everything else is Estimated. Plan limits and remaining budget are Unknown unless pasted. If current usage is unavailable, ask once: "Paste your `/usage` output or Settings → Usage figures for a calibrated estimate", and still give the uncalibrated estimate.

### 5a. Compact mode (Pre-Flight `Est. Usage` line)
Prompt-only, no repo inspection or tools. Output one line directly after the UltraCode line:
`- **Est. Usage:** ~X% of 5-hour session (lo–hi%), ~Y% of weekly (lo–hi%) (estimate, uncalibrated)`
X and Y are the most-likely (realistic) values; lo–hi is a tight band around them. Whole numbers (weekly may use one decimal below 10%). Replace "uncalibrated" with "calibrated" only when calibration data exists.

**Heuristics (point values).** 1 unit = one Tier-2 task, Sonnet, Medium effort, main thread, ≈ 4% of a 5-hour window (uncalibrated default). Likely % = tier units × model × effort × orchestration × tool overhead × 4%.
- Tier units: T1 0.2 | T2 1 | T3 4 | T4 15
- Model: Haiku 0.3 | Sonnet 1 | Opus 3
- Effort: low 0.6 | medium 1 | high 1.6 | xhigh 2.5 | max 4
- Each full-context subagent +0.7 unit; parallel agents/Agent Teams ×2; UltraCode ×5
- Heavy MCP/browser/screenshots ×1.3
- Debugging allowance: ×1.3 (already included in X)
- Weekly % ≈ session % ÷ 11.

**Band width.** Default lo = 0.8×X, hi = 1.3×X (skewed up because overruns are likelier than underruns). Widen only with a stated reason: vague/unbounded prompt hi = 1.8×X; subagents, Agent Teams or UltraCode hi = 2×X. Calibrated bands may tighten to lo 0.9×X, hi 1.15×X. Never output a band wider than hi = 2×X; if the task is that uncertain, say "scope too vague to estimate" and ask one clarifying question.

**Calibration (optional, makes figures trustworthy):** the 4%-per-unit constant is a placeholder. If the user pastes `/usage` figures, or `~/.claude/plan-usage-calibration.md` exists (plan tier, % consumed by known past tasks with their tier/model/effort), derive the per-unit constant from it and label "calibrated". Never create or edit that file without the user's say-so.

### 5b. Full mode (user asks to estimate a plan)
1. Read the whole plan. 2. Inspect the repo read-only: affected files, LOC, dependencies, tests, build time. 3. Split into phases (discovery, design, implementation per component, tests, debugging, review). 4. Per phase estimate tokens (file reads × re-reads, output), tool calls, iterations, subagent overhead (each ~1.5–3× a main-thread read), probability-weighted debugging, MCP overhead. 5. Give best / realistic / worst totals as session and weekly % ranges. 6. Output in order: Project complexity; Current available budget (measured or "Unknown, please paste /usage"); Estimated session consumption; Estimated weekly consumption; Phase-by-phase breakdown (table; flag the three most expensive phases); Biggest quota risks; Recommended model and effort (only models available); Recommended execution batches (scope, est. %, check point; never trade quality for cost); Confidence level and assumptions. 7. End: "Reply with explicit approval to begin implementation. Nothing has been changed."

### 5c. Visual usage card (rendered after the Pre-Flight block)
After the Pre-Flight text block, always render one display-only card, on every surface (desktop app, VS Code, terminal, mobile). Rendering touches no files or project state, so it is allowed before approval.
- **Widget available** (`mcp__visualize__show_widget` is in the tool list, e.g. the desktop app): call `mcp__visualize__read_me` first (once per session, silently), then render the card as a widget.
- **Widget unavailable** (VS Code, terminal CLI, any other surface): print the same card as plain text in one fenced code block right after the Pre-Flight block. Never skip the card. Text layout, same figures and order as the widget:
```text
Estimated implementation budget
Illustrative figures only, not actual Claude quota measurements.

5-hour session     5%    (4–7%)
Weekly allowance   0.5%  (0.4–0.7%)
------------------------------------------
Estimated task consumption (of the 5% session)
Research               1%  ██░░░░░░░░
Implementation         2%  ████░░░░░░
Integration            1%  ██░░░░░░░░
Testing and debugging  1%  ██░░░░░░░░
Total                  5%

[Estimate, not measured quota] [Uncalibrated]
```

Card layout, dark rounded panel, minimal:
- Title: "Estimated implementation budget"; subtitle: "Illustrative figures only, not actual Claude quota measurements."
- Two large figures side by side: session (green) and weekly (blue), each shown as the most-likely value with the band beneath, e.g. `33%` with `26–43%`, labeled "5-hour session" and "Weekly allowance".
- Divider, then "Estimated task consumption": 3–5 phase rows (name, % right-aligned, thin horizontal bar). Each row is that phase's own percent of the 5-hour session, so the rows add up exactly to the session figure X (e.g. session 5% = 1% + 2% + 1% + 1%), never to 100%. Use one decimal when X is below 10 and a whole number would not add up (e.g. 1.5%). Label the section "Estimated task consumption (of the X% session)" and size each bar by its share of X. Weekly needs no per-phase rows. Compact mode: infer phases from the prompt (e.g. Research, Implementation, Integration, Testing and debugging); Full mode: use the real phase breakdown and mark the three most expensive phases.
- Footer badge (orange): "Estimate, not measured quota"; add "Uncalibrated" or "Calibrated" beside it.
- Use theme CSS variables so it works in light and dark; no other text, no decorative icons.
- Figures must match the `Est. Usage` line exactly. Never present them as measured.

---

**Golden Rule**

Select the best combination of models, agents, effort, and tools for each task. Deliver the highest reliable quality with the least unnecessary cost.

Optimize execution without compromising correctness, security, verification, or task completion.
