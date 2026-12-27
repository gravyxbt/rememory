# Rememory

Local, project-scoped **MCP server** (always-on background daemon over Streamable HTTP **or** on-demand stdio), CLI, and local Web GUI that gives independent [T3 Code](https://github.com/pingdotgg/t3code) threads and providers (Codex, Gemini / Claude via Google Antigravity, Grok, Claude Code) shared, durable project memory stored outside your repositories in SQLite.

- **100% local, zero cloud dependencies:** no external API keys, no vector DB, no extra paid model calls.
- **Always-on background daemon (`daemon install`):** runs quietly via `launchd` (macOS) or `systemd --user` (Linux) on `127.0.0.1:4789`, serving both the Streamable HTTP MCP endpoint (`/mcp`) and the Web GUI (`/`) from one lightweight loopback process — or use on-demand `serve --auto` over stdio if you prefer zero background processes.
- **One MCP server for your whole machine:** only **6 tools total** (~2–3k tokens per fresh thread), strictly scoped by canonical `git-common-dir` + approved roots (unregistered repos are rejected with `SCOPE_UNREGISTERED`, and unrelated clones with the same folder name stay isolated).
- **Two memory levels:** human-reviewed project-wide decisions/constraints vs. branch/worktree-scoped progress, test outcomes, blockers, and advisory work notices.

---

## Zero-Touch Setup (Hand This to Your Coding Agent)

Clone this repo, open the `rememory` folder in **T3 Code** (or Codex / Antigravity / Claude Code), and paste this prompt into a thread:

```text
Set up Rememory (Project Memory for T3 Code) from this repository so I can use it across independent threads without manual wiring:

1. Verify Node.js >= 22.13 and Git are installed, then run `npm install`, `npm run build`, and `npm test` inside this directory. Stop and report if anything fails.
2. Install and start the permanent local background daemon by running `node dist/cli.js daemon install` (runs on 127.0.0.1:4789 via launchd on macOS / systemd on Linux, serving both the Streamable HTTP MCP endpoint at `http://127.0.0.1:4789/mcp` and the Web UI at `http://127.0.0.1:4789`). Verify it is healthy with `node dist/cli.js daemon status`.
3. Configure the `project-memory` MCP server in T3 Code pointing to `http://127.0.0.1:4789/mcp` (use T3's MCP server update tool if available, or show me the exact change to `~/.t3/userdata/settings.json` from `node dist/cli.js config --http --json` and ask for my approval before editing it).
4. Ask me which local repo path(s) I want to opt in. For each repo I approve, run `node dist/cli.js onboard "<repo-path>"` (registers the repo, auto-pins `README.md`, and adds the idempotent managed `AGENTS.md` policy block without overwriting existing content).
5. Run `node dist/cli.js doctor` to verify the setup, then remind me to open a brand-new T3 Code thread in an onboarded repo to test it (and share the always-on Web UI URL `http://127.0.0.1:4789`).
```

> **Note:** Open a **new** T3 Code thread after setup finishes—T3 Code loads updated MCP servers when a new session starts.

---

## Quick Start (Manual Commands)

Requires Node.js >= 22.13 (which includes `node:sqlite` + FTS5 natively) and Git CLI.

```bash
git clone https://github.com/gravyxbt/rememory.git
cd rememory

# Install, compile, and run all automated tests (real MCP stdio subprocesses)
npm install
npm run build
npm test

# Run the self-contained PartSketch end-to-end demo (uses isolated temp dirs only)
npm run demo

# Install and start the permanent background daemon (MCP at 127.0.0.1:4789/mcp + Web UI at 127.0.0.1:4789)
npm run daemon:install
npm run daemon:status

# Or explore the Web GUI immediately with an isolated synthetic PartSketch sandbox
npm run ui:demo
```

---

## Always-On Background Daemon (`rememory daemon`)

Run Rememory once in the background as a lightweight loopback-only service (`127.0.0.1:4789`) instead of spawning a new stdio process on every thread:

```bash
# Install & start (macOS LaunchAgent ~/Library/LaunchAgents/com.rememory.daemon.plist, or Linux systemd --user)
node dist/cli.js daemon install

# Check status, PID, active MCP sessions, and endpoints
node dist/cli.js daemon status

# View logs / restart / uninstall cleanly
node dist/cli.js daemon logs
node dist/cli.js daemon restart
node dist/cli.js daemon uninstall
```

- **MCP Endpoint:** `http://127.0.0.1:4789/mcp` (Streamable HTTP MCP with isolated per-client sessions, loopback `Host` + `Origin` DNS-rebinding protection, and automatic idle session cleanup).
- **Web GUI:** `http://127.0.0.1:4789` (always live while the daemon runs).
- **Health Check:** `http://127.0.0.1:4789/health`
- **T3 Code Config:** run `node dist/cli.js config --http` to print the URL config for T3 `Settings → Tools`.
- *(Prefer zero background processes? On-demand stdio mode via `node dist/cli.js serve --auto` and `node dist/cli.js config --auto` continues to work identically.)*

---

## Local Web GUI (`rememory ui`)

You can visually inspect and manage everything in your browser without memorizing CLI commands:

```bash
# Open your real Rememory workspace in the browser
node dist/cli.js ui --open

# Or try it in a disposable PartSketch sandbox first (deleted on Ctrl+C)
node dist/cli.js ui --demo --open
```

- **Where I'm At:** Read the exact compact brief agents receive on `pm_resume`, latest scope checkpoint & next action, verified Git snapshot (switchable across primary checkout and linked worktrees), active work notices, and uncheckpointed sessions.
- **Decisions & Review:** Accept, reject, supersede, correct, or add human-confirmed decisions, or hard-purge sensitive records (removing both SQLite and FTS5 entries).
- **Search & History:** Full-text SQLite FTS5 search with optional historical/superseded toggle and full checkpoint table.
- **T3 Setup & Rules:** One-click copy for T3 `Settings → Tools` command/JSON, preview/install/rollback of managed `AGENTS.md` / `GEMINI.md` / `CLAUDE.md` sections, approved worktree roots, pinned/authoritative docs, SQLite backup, and unregister.
- **Activity & Diagnostics:** Per-route last successful `resume` / `record` / `checkpoint` table and live event log.
- **Security:** Binds strictly to `127.0.0.1`, enforces loopback `Origin` checks and a per-session `X-PM-Token` CSRF header on all writes, escapes all rendered repo/agent content, and never modifies `~/.t3/userdata/settings.json`.

---

## Recommended One-Time Setup for T3 Code (`serve --auto`)

> Project Memory **never** modifies `~/.t3/userdata/settings.json` automatically.

Because T3 Code Nightly (`0.1.16-nightly.20261212.6106`) registers MCP servers environment-wide (*"Every agent in this environment gets it"*), the cleanest setup is **one single auto-scoped server** configured once, plus a one-step onboard for each repo you opt in:

1. **Print your exact one-time T3 Code entry:**
   ```bash
   node dist/cli.js config --auto
   ```

2. **Add it once in T3 Code Nightly:**
   - Open main **Settings (`⌘,`) → Labs** and turn **ON** **`MCP gateway`** (required on `0.1.16-nightly.20261212.6106` for **Tools** to appear).
   - Click **Tools** under **Agents** (right below **Providers**), make sure the top scope picker is **All projects**, and click **Add an MCP server**.
   - **Name:** `project-memory`
   - **Command:** the absolute `node` path printed by `node dist/cli.js config --auto` (e.g., `/opt/homebrew/bin/node` on Apple Silicon macOS)
   - **Arguments, one per line:**
     ```text
     /path/to/rememory/dist/cli.js
     serve
     --auto
     ```
   - Click **Save**. Every thread sees just **6 tools total** (not `6 × N`). Any unregistered repo you open receives `SCOPE_UNREGISTERED` — never silently scanned or mixed across projects.

3. **Onboard any repo in one step** (registers it, auto-pins `README.md`, and installs the idempotent managed `AGENTS.md` policy block):
   ```bash
   # Dry-run preview first
   node dist/cli.js onboard "/path/to/your/repo" --dry-run

   # Opt in (or click "+ Register Project" in the Web UI)
   node dist/cli.js onboard "/path/to/your/repo"
   ```
   *(Pass `--routes antigravity` to also add a `GEMINI.md` companion block, `--approve-root "/path/to/worktrees"` for linked Git worktrees, or `--kind folder` for non-Git research folders.)*

4. **Optional per-project pinned mode (`serve --project <projectId>`):**
   If you use a T3 build with per-project MCP toggles (or prefer hard-pinning one MCP server per repo), run `register <path>` followed by `config <projectId>` to generate a pinned `serve --project <projectId>` entry.

---

## Supported T3 Code Routes (Priority Order)

All routes share the same per-project SQLite database. `provider`, `model`, `thread_id`, and `agent_session_id` are stored distinctly, labeled `supplied` / `self_reported` / `unknown`, never inferred from model names, and never used for authorization.

1. **Codex** via T3's Codex provider (`AGENTS.md`)
2. **Gemini 4 Neon** via T3's Google Antigravity provider (`AGENTS.md`, optional `GEMINI.md`)
3. **Claude** via the **same** Google Antigravity provider (no Anthropic login required)
4. **Grok** via T3's native Grok provider and separately **Grok CLI ACP** (`AGENTS.md`)
5. **Claude Code** via direct Anthropic provider (optional, not required; `CLAUDE.md`)

---

## Making Normal Use Automatic (3 Layers & Their Limits)

MCP registration exposes tools, but does not by itself force models to invoke them. Project Memory implements three complementary layers:

1. **Automatic Git Evidence (Reliable, deterministic):** On `pm_resume` and `pm_checkpoint`, captures verified HEAD, branch, commit delta, staged/unstaged/untracked filenames, and tracked HEAD Markdown snapshots (`README.md`, `PLAN.md`, `PROJECT_STATE.md`, `PROGRESS.md`, `docs/*.md`, pinned docs) without modifying the repo or running Git hooks (`-c core.hooksPath=/dev/null`). Works even if the prior agent crashed before checkpointing. *Limit:* Cannot infer *why* code changed or claim tests passed from a diff; missing notes are reported as unknown.
2. **Standing Agent Instructions (Best-effort model compliance):** Short MCP `initialize` instructions plus idempotent managed sections (`<!-- BEGIN PROJECT-MEMORY-POLICY -->`) generated from one canonical policy. Preview first, opt in explicitly, and roll back cleanly while preserving existing user text:
   ```bash
   # Preview only (writes nothing)
   node dist/cli.js instructions <projectId> --target "/path/to/repo" --routes all

   # Opt-in install (shared AGENTS.md + optional companion files)
   node dist/cli.js instructions <projectId> --target "/path/to/repo" --routes codex --install

   # Rollback (removes only the managed section)
   node dist/cli.js instructions <projectId> --target "/path/to/repo" --routes codex --rollback
   ```
   *Limit:* Models can still skip tool calls on short prompts or noisy contexts. **One-line manual fallback:** type `"Resume this project using Project Memory."` (no transcript copying).
3. **Opt-in Lifecycle Hook Adapters (Route-dependent, verify live):** Generates recursion-guarded (`PROJECT_MEMORY_HOOK_ACTIVE=1`), zero-LLM local shell hooks for Claude Code (`.claude/settings.local.json`) or Grok CLI (`.grok/hooks.json`):
   ```bash
   node dist/cli.js hooks <projectId> --target "/path/to/repo" --provider grok
   # Pass --install to opt in, or --rollback to remove
   ```
   *Limit:* Do **not** assume CLI hooks survive T3's provider adapters (e.g., isolated `GROK_HOME` or ACP wrappers). Verify live per route using `docs/T3_ACCEPTANCE_CHECKLIST.md` and `node dist/cli.js doctor <projectId>`.

---

## Exposed MCP Tools (Stable 6-Tool Surface)

No unrestricted SQL, shell, general filesystem, settings, arbitrary project selector, or deletion tools are exposed over MCP.

| Tool | Purpose |
| --- | --- |
| `pm_resume` | Returns compact brief (~300–500 words max), source refs, active overlaps, unresolved conflicts, verified Git snapshot, `memory_revision`, and scoped `session` handle. Safe to repeat (never marks work reviewed or advances baselines). |
| `pm_search` | Project-only SQLite FTS5 search. Defaults to current active/confirmed records; set `include_historical: true` for superseded/rejected entries with supersession labels. |
| `pm_begin` | Publishes, renews, or releases a time-limited advisory work notice (`intended_paths`). Warns on overlaps; does not lock files. Idempotent on `request_id`. |
| `pm_record` | Appends a finding, blocker, correction, test outcome, progress note, rejected approach, or proposed decision. Agents cannot confirm project-wide decisions or silently reverse accepted ones. Idempotent on `request_id`. |
| `pm_checkpoint` | Saves compact checkpoint with verified Git evidence and releases work notice. Rejects stale `expected_revision` with intervening changes + retry path (`pm_changes`). Preserves parallel independent tasks. |
| `pm_changes` | Returns other-session records/checkpoints/notices since `since_revision` plus current Git changes. |

---

## Local Human Review, Maintenance & Rollback

```bash
# Inspect what would be sent to an agent (privacy preview)
node dist/cli.js brief <projectId> --preview-shared

# Inspect recent records, checkpoints, notices, and per-route event log
node dist/cli.js activity <projectId>

# Review proposed decisions locally
node dist/cli.js review <projectId> list
node dist/cli.js review <projectId> accept <recordId> --reason "Confirmed README supersedes legacy plan"
node dist/cli.js review <projectId> reject <recordId> --reason "Out of scope"
node dist/cli.js review <projectId> supersede <oldRecordId> <newRecordId> --reason "Updated architecture"
node dist/cli.js review <projectId> set-authoritative-doc README.md
node dist/cli.js review <projectId> correct <recordId> --summary "Corrected tolerance is 0.35 px"

# Hard-delete a sensitive record locally (removes from SQLite AND FTS5 index)
node dist/cli.js review <projectId> purge <recordId> --reason "Removed accidental secret"

# Diagnostics (Node, Git, permissions, per-route last resume/record/checkpoint)
node dist/cli.js doctor [projectId]

# Consistent SQLite backup
node dist/cli.js backup <projectId>

# Unregister (supports --dry-run and --purge-data)
node dist/cli.js unregister <projectId> --dry-run
```

---

## Data Location & Privacy Boundaries

- **Storage location:** `~/Library/Application Support/ProjectMemory` (mode `0700`, SQLite files `0600`), overridable via `PROJECT_MEMORY_HOME`. Never stored inside your Git repos.
  - `registry.db` — registered projects, opaque IDs, canonical `git-common-dir`, approved roots.
  - `projects/<projectId>/memory.db` — isolated per-project SQLite WAL database + FTS5 index.
- **What stays local vs. what is shared:** All SQLite data stays strictly on your Mac. The **only** data leaving your machine is the compact brief / tool output returned to the requesting agent in T3, which T3 sends to that thread's model provider. Use `brief <projectId> --preview-shared` to inspect it first.
- **Untrusted data & path safety:** Tracked Markdown is read at `HEAD` via `git show`; untracked file contents, `.env*`, credentials, keys, symlinks escaping the repo, and `..` traversals are excluded. Detected prompt-injection directives in repo docs are stripped from excerpts and flagged.
- **Secret redaction limits:** Deterministic regex redaction strips common API keys, tokens, JWTs, bearer headers, private keys, and `API_KEY=...` assignments before persistence, FTS indexing, diagnostics, and output. **Limit:** Regex filtering cannot catch novel/custom secret formats, split secrets, or encoded blobs — never paste secrets into notes, and use `review <projectId> purge <recordId>` if sensitive text slips through.

---

## Troubleshooting

- **Missing tools in T3 thread:** Confirm the server is enabled for the active project in `Settings → Tools`, uses absolute `/opt/homebrew/bin/node` (not bare `node`, because GUI apps often lack `/opt/homebrew/bin` in `PATH`), and run `node dist/cli.js doctor <projectId>`. Inspect stderr if testing manually.
- **`SCOPE_AMBIGUOUS` error in linked worktrees:** When a Git repo has multiple worktrees, Project Memory refuses to guess which worktree is active and prohibits writes. Approve the worktrees parent directory (`approve-root <projectId> <worktreesDir>`) and pass `checkout_hint` to `pm_resume`.
- **`SCOPE_MISMATCH` on an identical folder name:** Intentional protection — two clones named `PartSketch` have different `git-common-dir` paths and cannot share memory.
- **Tool approval prompts blocking automatic calls:** In T3 Code, read-only calls (`pm_resume`, `pm_search`, `pm_changes`) and write calls (`pm_begin`, `pm_record`, `pm_checkpoint`) may require initial tool approval depending on your provider's permission mode.
- **Agent skipped `pm_resume` or `pm_checkpoint`:** Check `node dist/cli.js doctor <projectId>` to see the last successful call per route. Use the manual fallback `"Resume this project using Project Memory."` or install the managed `AGENTS.md` section via `instructions --install`.

---

## Artifacts Included

- [Sample generated brief](docs/sample-brief.md)
- [Live T3 Code acceptance checklist](docs/T3_ACCEPTANCE_CHECKLIST.md)
- SQL migrations: [migrations/registry/001_init.sql](migrations/registry/001_init.sql) and [migrations/project/001_init.sql](migrations/project/001_init.sql)
