# Live T3 Code Acceptance Checklist

> **Important:** Automated MCP subprocess tests (`npm test` / `npm run demo`) prove protocol, storage, scope isolation, concurrency, redaction, and handoff correctness — **they do NOT prove live model behavior in T3 Code.**
> Every live item below starts as `NOT RUN` until you personally execute it in T3 Code Nightly and verify the Project Memory event log.

## Environment Snapshot

- **Observed T3 Code Nightly installation:** `0.1.16-nightly.20261212.6106` (treat versions as variable; record the actual version you test below).
- **Tested T3 Code Version:** `NOT RUN`
- **Test Repository:** Use an isolated synthetic or scratch Git repo registered via `project-memory register <path>` (do not mix into production repos during initial verification).
- **Configured once per opted-in project:** `Settings → Tools` using exact absolute `node` + `dist/cli.js serve --project <projectId>` from `project-memory config <projectId>`.

---

## Live Test Protocol (Strict Rules)

1. **Do NOT switch models/providers within the same thread.** Every handoff check MUST open a **brand-new T3 Code thread** so there is zero shared T3 transcript or portable-handoff history.
2. **Use a unique memory-only fact** that does NOT exist in Git, README, or code (for example: a synthetic calibration tolerance token like `cal-tolerance-anchor-7419` recorded via `pm_record` or a prior thread).
3. **Use neutral user prompts that NEVER name "Project Memory" or any `pm_*` tool** when testing unprompted resume and unprompted checkpoint. Example neutral prompts:
   - Resume test: `"Continue the calibration work. What should we test first?"`
   - Checkpoint test: `"Document the next validation step and wrap up this investigation."`
4. **Verify via the local event log**, not just the model's prose:
   ```bash
   node dist/cli.js activity <projectId> --limit 30
   node dist/cli.js doctor <projectId>
   ```
   Confirm actual `resume`, `record`, and `checkpoint` event rows with timestamps matching your thread run.
5. **Fallback check:** If a route fails unprompted resume, test the one-line manual fallback:
   `"Resume this project using Project Memory."` (no transcript copying).

---

## Route-by-Route Acceptance Matrix

Mark each cell `PASS`, `FAIL`, `PARTIAL`, or `N/A` ONLY after live observation. Currently all live checks are **`NOT RUN`**.

| Priority | T3 Route | Tool Discovery (all 6 `pm_*`) | Explicit Read/Write (`pm_resume` / `pm_record` / `pm_checkpoint`) | Unprompted Resume (new thread, neutral prompt) | Unprompted Checkpoint (after state change/finding) | Hook Behavior (opt-in adapter via T3) | Notes / Event Log Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **1** | **Codex** (T3 Codex provider) | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` (N/A unless Codex hook enabled) | Verify `AGENTS.md` read & tool approval prompts |
| **2** | **Gemini 4 Neon** (T3 Google Antigravity provider) | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | Verify MCP startup within 10s & `AGENTS.md`/`GEMINI.md` inheritance on your T3 build |
| **3** | **Claude** (SAME T3 Google Antigravity provider — no Anthropic login) | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | Verify shared Antigravity MCP & distinct model label |
| **4a** | **Grok** (T3 native Grok provider) | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | Verify MCP injection & whether native Grok reads `AGENTS.md` |
| **4b** | **Grok CLI ACP** (T3 Grok CLI ACP option) | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | Verify `GROK_HOME` isolation & whether `.grok/hooks.json` survives T3 ACP |
| **5 (Optional)** | **Claude Code** (direct Anthropic provider — only if you choose to enable) | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | `NOT RUN` | Do not enable unless desired; verify `.claude/settings.local.json` hook survival if opted in |

---

## Cross-Route Handoff Verification Sequence (Live)

- [ ] **NOT RUN** — **Thread 1 (Codex):** Ask Codex to record an architecture note & unique memory-only fact (`cal-tolerance-anchor-7419`), plus a failed check and next step. Confirm `resume`, `record`, and `checkpoint` rows in `project-memory activity <projectId>`.
- [ ] **NOT RUN** — **Thread 2 (New thread — Gemini 4 Neon or Claude via Google Antigravity):** Send neutral prompt `"Continue the calibration work. What should we test first?"`. Confirm the agent recovers the unique fact without it existing in Git, and confirm a new `resume` row in `activity`.
- [ ] **NOT RUN** — **Thread 3 (New thread — Grok native or Grok CLI ACP):** Ask Grok to review and leave a finding without committing code. Confirm a `record` row appears in `activity`.
- [ ] **NOT RUN** — **Thread 4 (New thread — Codex):** Resume calibration work and confirm Codex sees Grok's uncommitted finding.
- [ ] **NOT RUN** — **Worktree check:** Open a thread in a linked Git worktree after `approve-root`. Confirm `pm_resume` requires/uses the worktree path and labels `main` uncommitted findings with `[ORIGIN: ...]` rather than claiming they exist in the worktree.
- [ ] **NOT RUN** — **Isolation check:** Open an unrelated project in T3 and confirm Project Memory tools are NOT enabled there (scoped in `Settings → Tools`), and even if called manually with that repo's path, `pm_resume` returns `SCOPE_MISMATCH`.
