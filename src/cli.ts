#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { compileBrief } from './brief/compiler.js';
import { buildT3AutoConfig, buildT3Config, buildT3HttpConfig, resolveStableNodePath } from './config/t3.js';
import {
  DEFAULT_DAEMON_PORT,
  getDaemonStatus,
  installDaemon,
  readDaemonLogs,
  restartDaemon,
  uninstallDaemon,
} from './daemon/manager.js';
import { ProjectRegistry } from './db/registry.js';
import { ProjectMemoryStore } from './db/store.js';
import { createPartSketchFixtures } from './fixtures/partsketch.js';
import { collectGitEvidence } from './git/evidence.js';
import { runStdioMcpServer } from './mcp/server.js';
import { getAppHome, getPackageRoot, getProjectDbPath, getRegistryDbPath } from './paths.js';
import {
  applyInstructionEdits,
  buildHookAdapterPlan,
  planInstructionEdits,
  type InstructionRouteGroup,
} from './policy/instructions.js';
import { startUiServer } from './ui/server.js';
import type { ProjectKind } from './types.js';

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean | string[]>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean | string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        pushFlag(flags, key, val);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          pushFlag(flags, key, next);
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function pushFlag(flags: Record<string, string | boolean | string[]>, key: string, val: string): void {
  const cur = flags[key];
  if (cur === undefined) {
    flags[key] = val;
  } else if (Array.isArray(cur)) {
    cur.push(val);
  } else if (typeof cur === 'string') {
    flags[key] = [cur, val];
  } else {
    flags[key] = val;
  }
}

function getStringFlag(flags: ParsedArgs['flags'], key: string): string | undefined {
  const v = flags[key];
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v[v.length - 1];
  return undefined;
}

function getArrayFlag(flags: ParsedArgs['flags'], key: string): string[] {
  const v = flags[key];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [v];
  return [];
}

function getBoolFlag(flags: ParsedArgs['flags'], key: string): boolean {
  return flags[key] === true || flags[key] === 'true';
}

function printUsage(): void {
  const usage = `Rememory — Shared Project Memory for T3 Code (local stdio MCP server + CLI)

Usage:
  rememory <command> [options]

Commands:
  daemon install [--port 4789] [--dry-run]     Install & start always-on background daemon (launchd on macOS, systemd on Linux)
  daemon status [--port 4789] [--json]         Check background daemon status, PID, MCP URL, and Web UI health
  daemon restart [--port 4789]                 Restart the installed background daemon
  daemon uninstall [--port 4789] [--dry-run]   Stop and remove the background daemon service
  daemon logs [--lines 50]                     Print recent daemon stdout/stderr logs
  serve --http [--port 4789] [--host 127.0.0.1]
                                               Run unified Streamable HTTP MCP (/mcp) + Web UI (/) server in foreground
  serve --auto | --project <projectId>         Run stdio MCP server (auto-scoped for registered repos, or pinned to one project)
  onboard <path> [--name <n>] [--kind git|folder] [--approve-root <dir>]... [--routes codex|antigravity|all] [--no-instructions] [--dry-run]
                                               One-step project opt-in: register, pin README.md, and install managed AGENTS.md policy
  register <path> [--name <n>] [--kind git|folder] [--approve-root <dir>]... [--pin <doc>]... [--dry-run]
  approve-root <projectId> <dir> [--label <l>] Approve an additional root (e.g. parent dir for linked worktrees)
  list [--all]                                 List registered projects
  config [--http | --auto | <projectId>] [--port 4789] [--format all|ui|json]
                                               Generate copyable T3 Settings -> Tools config (never edits live T3 files)
  instructions <projectId> [--target <dir>] [--routes all|codex|antigravity|grok|claude] [--install] [--rollback] [--dry-run]
  hooks <projectId> [--target <dir>] [--provider claude|grok] [--install] [--rollback] [--dry-run]
  brief <projectId> [--checkout <dir>] [--task <text>] [--preview-shared]
  activity <projectId> [--limit <n>]           Inspect recent records, checkpoints, notices, and events
  review <projectId> list
  review <projectId> accept <recordId> [--reason <text>]
  review <projectId> reject <recordId> [--reason <text>]
  review <projectId> supersede <oldRecordId> <newRecordId> [--reason <text>]
  review <projectId> set-authoritative-doc <docPath>
  review <projectId> correct <recordId> --summary <text> [--rationale <text>]
  review <projectId> purge <recordId> --reason <text>
  doctor [projectId]                           Check environment, permissions, registrations, and per-route diagnostics
  backup <projectId> [--out <dir>]             Create a consistent SQLite backup + manifest
  unregister <projectId> [--purge-data] [--dry-run]
  ui [--port 4789] [--open] [--demo]           Launch local 127.0.0.1 Web GUI for Chrome (optional --demo sandbox)
`;
  process.stdout.write(usage);
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || cmd === 'help' || getBoolFlag(flags, 'help')) {
    printUsage();
    return;
  }

  if (cmd === 'daemon') {
    const sub = positional[1] ?? 'status';
    const port = Number.parseInt(getStringFlag(flags, 'port') ?? String(DEFAULT_DAEMON_PORT), 10);
    const dryRun = getBoolFlag(flags, 'dry-run');
    const jsonOut = getBoolFlag(flags, 'json');

    if (sub === 'install') {
      const res = await installDaemon({ port, dryRun });
      if (jsonOut) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else if (res.dryRun) {
        process.stdout.write(`[DRY-RUN] Would write service file: ${res.paths.serviceFile}\n\n${res.serviceContent}`);
      } else {
        process.stdout.write(`Installed and started Rememory background daemon.\n`);
        process.stdout.write(`  Service:  ${res.paths.serviceFile}\n`);
        process.stdout.write(`  Running:  ${res.status?.running ? 'yes' : 'no'}${res.status?.pid ? ` (PID ${res.status.pid})` : ''}\n`);
        process.stdout.write(`  MCP URL:  ${res.paths.mcpUrl}\n`);
        process.stdout.write(`  Web UI:   ${res.paths.uiUrl}\n`);
        process.stdout.write(`  Logs:     ${res.paths.stdoutLog}\n`);
      }
      return;
    }

    if (sub === 'uninstall') {
      const res = await uninstallDaemon({ port, dryRun });
      if (jsonOut) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(
          `${res.dryRun ? '[DRY-RUN] ' : ''}${res.removed ? 'Removed' : 'Not installed:'} ${res.serviceFile}\n`,
        );
      }
      return;
    }

    if (sub === 'restart') {
      const status = await restartDaemon(port);
      if (jsonOut) {
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      } else {
        process.stdout.write(
          `Restarted Rememory daemon: running=${status.running}${status.pid ? ` (PID ${status.pid})` : ''} | MCP=${status.mcpUrl} | UI=${status.uiUrl}\n`,
        );
      }
      return;
    }

    if (sub === 'logs') {
      const lines = Number.parseInt(getStringFlag(flags, 'lines') ?? '50', 10);
      const logs = readDaemonLogs({ port, lines });
      if (jsonOut) {
        process.stdout.write(`${JSON.stringify(logs, null, 2)}\n`);
      } else {
        process.stdout.write(`=== stdout (${logs.stdoutPath}) ===\n${logs.stdout || '(empty)'}\n\n`);
        process.stdout.write(`=== stderr (${logs.stderrPath}) ===\n${logs.stderr || '(empty)'}\n`);
      }
      return;
    }

    if (sub === 'status') {
      const status = await getDaemonStatus(port);
      if (jsonOut) {
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      } else {
        process.stdout.write(`=== Rememory Background Daemon ===\n`);
        process.stdout.write(`  Installed: ${status.installed ? 'yes' : 'no'} (${status.serviceFile})\n`);
        process.stdout.write(`  Running:   ${status.running ? 'yes' : 'no'}${status.pid ? ` (PID ${status.pid})` : ''}\n`);
        process.stdout.write(`  MCP URL:   ${status.mcpUrl}\n`);
        process.stdout.write(`  Web UI:    ${status.uiUrl}\n`);
        if (status.health) {
          process.stdout.write(`  Sessions:  ${status.health.active_mcp_sessions ?? 0} active MCP session(s)\n`);
          process.stdout.write(`  Uptime:    ${status.health.uptime_seconds ?? 0}s\n`);
        }
        process.stdout.write(`  Logs:      ${status.stdoutLog}\n`);
      }
      return;
    }

    throw new Error(`Unknown daemon subcommand: ${sub}. Use install|status|restart|uninstall|logs.`);
  }

  if (cmd === 'serve') {
    const httpMode = getBoolFlag(flags, 'http');
    const autoMode = getBoolFlag(flags, 'auto');
    const projectId = getStringFlag(flags, 'project');
    const modeCount = [httpMode, autoMode, Boolean(projectId)].filter(Boolean).length;
    if (modeCount > 1) {
      process.stderr.write('ERROR: serve accepts only one of --http, --auto, or --project <projectId>\n');
      process.exit(1);
    }
    if (modeCount === 0) {
      process.stderr.write('ERROR: serve requires --http, --auto, or --project <projectId>\n');
      process.exit(1);
    }
    if (httpMode) {
      const port = Number.parseInt(getStringFlag(flags, 'port') ?? String(DEFAULT_DAEMON_PORT), 10);
      const host = getStringFlag(flags, 'host') ?? '127.0.0.1';
      const running = await startUiServer({ port, host, enableMcp: true });
      process.stdout.write(`Rememory daemon listening on ${running.url}\n`);
      process.stdout.write(`  MCP endpoint: ${running.mcpUrl}\n`);
      process.stdout.write(`  Web UI:       ${running.url}\n`);
      process.stdout.write(`  Data dir:     ${getAppHome()}\n`);

      let closing = false;
      const shutdown = async () => {
        if (closing) return;
        closing = true;
        await running.close();
        process.exit(0);
      };
      process.on('SIGINT', () => { void shutdown(); });
      process.on('SIGTERM', () => { void shutdown(); });
      await new Promise(() => {});
      return;
    }
    await runStdioMcpServer(autoMode ? { mode: 'auto' } : { mode: 'pinned', projectId: projectId! });
    return;
  }

  if (cmd === 'ui') {
    const port = Number.parseInt(getStringFlag(flags, 'port') ?? '4789', 10);
    const shouldOpen = getBoolFlag(flags, 'open');
    const demoMode = getBoolFlag(flags, 'demo');
    let demoTempRoot: string | null = null;

    if (demoMode) {
      demoTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'project-memory-ui-demo-'));
      process.env.PROJECT_MEMORY_HOME = path.join(demoTempRoot, 'app-home');
      const fixtures = createPartSketchFixtures(path.join(demoTempRoot, 'repos'));
      const reg = new ProjectRegistry();
      try {
        const res = reg.registerProject({
          targetPath: fixtures.mainRepo,
          approvedRoots: [fixtures.worktreesRoot],
          pinnedDocs: ['README.md', 'PLAN.md', 'docs/calibration.md'],
        });
        const pid = res.project.project_id;
        const store = new ProjectMemoryStore(pid);
        try {
          const git = collectGitEvidence({
            project: res.project,
            checkoutPath: res.project.primary_root,
            previousSnapshots: [],
          });
          if (git.scanned_docs.length > 0) store.upsertDocSnapshots(git.scanned_docs);

          const sesA = store.createSession({
            projectId: pid,
            checkoutPath: fixtures.mainRepo,
            branch: git.branch,
            headSha: git.head_sha,
            task: 'Implement standalone calibration worker',
            metadata: { provider: 'codex-t3', model: 'gpt-5-codex', thread_id: 'thr_demo_1', metadata_source: 'self_reported' },
          });
          const dec1 = store.appendRecord({
            sessionId: sesA.session_id,
            requestId: 'ui-demo-dec-1',
            kind: 'decision',
            scope: 'project',
            summary: 'Keep photo calibration in a standalone worker service instead of inside the main app.',
            rationale: 'Isolates heavy OpenCV/sharp image-processing dependencies from the main UI bundle.',
            alternatives: ['Embed photo calibration directly in main app (legacy PLAN.md)'],
            evidence: ['README.md#Architecture', 'PLAN.md#Photo Calibration'],
          });
          store.reviewAccept(dec1.record.id, 'Confirmed README supersedes legacy PLAN.md.');
          reg.setAuthoritativeDoc(pid, 'README.md');

          const fail = store.appendRecord({
            sessionId: sesA.session_id,
            requestId: 'ui-demo-fail-1',
            kind: 'test_outcome',
            scope: 'work',
            summary: 'Calibration checkerboard check FAILED on fixtures/lens_24mm.json: 1.42 px error (> 0.45 px max).',
            evidence: ['docs/calibration.md', 'src/calibration.ts'],
          });
          store.saveCheckpoint({
            sessionId: sesA.session_id,
            requestId: 'ui-demo-chk-1',
            completed: 'Confirmed standalone worker architecture and ran baseline lens_24mm fixture.',
            verification: 'lens_24mm check FAILED (1.42 px vs 0.45 px limit).',
            nextAction: 'Inspect radial distortion matrix normalization in src/calibration.ts and re-run lens_24mm.',
            blockers: ['Reprojection error exceeds 0.45 px'],
            expectedRevision: fail.revision,
            branch: git.branch,
            headSha: git.head_sha,
            dirtyPaths: [],
          });

          const sesB = store.createSession({
            projectId: pid,
            checkoutPath: fixtures.mainRepo,
            branch: git.branch,
            headSha: git.head_sha,
            task: 'Review distortion matrix math and propose IPC protocol',
            metadata: { provider: 'antigravity-t3', model: 'gemini-4-neon', thread_id: 'thr_demo_2', metadata_source: 'self_reported' },
          });
          store.appendRecord({
            sessionId: sesB.session_id,
            requestId: 'ui-demo-find-1',
            kind: 'finding',
            scope: 'work',
            summary: 'Uncommitted review finding: calibrateLens omits tangential k2 coefficient, causing 1.42 px drift.',
            evidence: ['src/calibration.ts'],
          });
          store.appendRecord({
            sessionId: sesB.session_id,
            requestId: 'ui-demo-prop-1',
            kind: 'decision',
            scope: 'project',
            summary: 'Use local Unix domain socket IPC between PartSketch UI and calibration worker.',
            rationale: 'Avoids loopback TCP port collisions and lowers binary frame overhead.',
            alternatives: ['Local HTTP JSON server on localhost'],
            evidence: ['docs/calibration.md'],
          });
          store.publishWorkNotice({
            sessionId: sesB.session_id,
            requestId: 'ui-demo-notice-1',
            task: 'Fixing tangential k2 distortion coefficient',
            intendedPaths: ['src/calibration.ts'],
            ttlSeconds: 3600,
          });
        } finally {
          store.close();
        }
        reg.registerProject({ targetPath: fixtures.researchFolder, kind: 'folder' });
      } finally {
        reg.close();
      }
      process.stdout.write(`[DEMO MODE] Using isolated synthetic PartSketch data in ${demoTempRoot}\n`);
    }

    const running = await startUiServer({ port });
    process.stdout.write(`Rememory Web UI running locally at: ${running.url}\n`);
    process.stdout.write(`Data directory: ${getAppHome()}\n`);
    process.stdout.write(`Press Ctrl+C to stop.\n`);

    if (shouldOpen && process.platform === 'darwin') {
      try {
        const child = spawn('open', ['-a', 'Google Chrome', running.url], {
          detached: true,
          stdio: 'ignore',
        });
        child.on('error', () => {
          spawn('open', [running.url], { detached: true, stdio: 'ignore' }).unref();
        });
        child.unref();
      } catch {
        // Ignore browser launch errors
      }
    }

    const shutdown = async () => {
      await running.close();
      if (demoTempRoot) {
        fs.rmSync(demoTempRoot, { recursive: true, force: true });
      }
      process.exit(0);
    };
    process.on('SIGINT', () => { void shutdown(); });
    process.on('SIGTERM', () => { void shutdown(); });
    await new Promise(() => {});
    return;
  }

  const jsonOutput = getBoolFlag(flags, 'json');
  const registry = new ProjectRegistry();
  try {
    switch (cmd) {
      case 'onboard': {
        const targetPath = positional[1];
        if (!targetPath) {
          throw new Error(
            'Usage: project-memory onboard <path> [--name <name>] [--kind git|folder] [--approve-root <dir>] [--routes codex|antigravity|all] [--no-instructions] [--dry-run]',
          );
        }
        const kindRaw = getStringFlag(flags, 'kind');
        const kind = kindRaw === 'git' || kindRaw === 'folder' ? (kindRaw as ProjectKind) : undefined;
        const dryRun = getBoolFlag(flags, 'dry-run');
        const pinnedDocs = [...getArrayFlag(flags, 'pin')];
        const resolvedTarget = path.resolve(targetPath);
        if (fs.existsSync(path.join(resolvedTarget, 'README.md')) && !pinnedDocs.includes('README.md')) {
          pinnedDocs.push('README.md');
        }

        const regResult = registry.registerProject({
          targetPath,
          name: getStringFlag(flags, 'name'),
          kind,
          approvedRoots: getArrayFlag(flags, 'approve-root'),
          pinnedDocs,
          dryRun,
        });

        if (!dryRun) {
          const store = new ProjectMemoryStore(regResult.project.project_id);
          try {
            const git = collectGitEvidence({
              project: regResult.project,
              checkoutPath: regResult.project.primary_root,
              previousSnapshots: store.getDocSnapshots(),
            });
            if (git.scanned_docs.length > 0) {
              store.upsertDocSnapshots(git.scanned_docs);
            }
          } finally {
            store.close();
          }
        }

        const skipInstructions = getBoolFlag(flags, 'no-instructions');
        const routes = (getStringFlag(flags, 'routes') ?? 'codex') as InstructionRouteGroup;
        const edits = skipInstructions
          ? []
          : planInstructionEdits({
              project: regResult.project,
              targetRepoPath: regResult.project.primary_root,
              routes,
              rollback: false,
            });
        if (!dryRun && !skipInstructions) {
          applyInstructionEdits(edits);
        }

        const output = {
          dryRun,
          project: regResult.project,
          created: regResult.created,
          instructionEdits: edits,
          t3AutoConfig: buildT3AutoConfig(),
        };

        if (jsonOutput) {
          process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
        } else {
          const p = regResult.project;
          process.stdout.write(
            `${dryRun ? '[DRY-RUN] ' : ''}Onboarded "${p.name}" (${p.project_id}, ${p.kind})\n`,
          );
          process.stdout.write(`  primary_root: ${p.primary_root}\n`);
          if (p.pinned_docs.length > 0) {
            process.stdout.write(`  pinned_docs:  ${p.pinned_docs.join(', ')}\n`);
          }
          if (edits.length > 0) {
            for (const e of edits) {
              process.stdout.write(`  instructions: [${e.action}] ${e.absPath}\n`);
            }
          }
          process.stdout.write(
            `\nReady for T3 Code! If you haven't added the one-time 'project-memory' (serve --auto) server to T3 Settings -> Tools yet, run:\n  project-memory config --auto\n`,
          );
        }
        break;
      }

      case 'register': {
        const targetPath = positional[1];
        if (!targetPath) throw new Error('Usage: project-memory register <path> [--name <name>] [--kind git|folder] [--approve-root <dir>] [--pin <doc>] [--dry-run]');
        const kindRaw = getStringFlag(flags, 'kind');
        const kind = kindRaw === 'git' || kindRaw === 'folder' ? (kindRaw as ProjectKind) : undefined;
        const result = registry.registerProject({
          targetPath,
          name: getStringFlag(flags, 'name'),
          kind,
          approvedRoots: getArrayFlag(flags, 'approve-root'),
          pinnedDocs: getArrayFlag(flags, 'pin'),
          dryRun: getBoolFlag(flags, 'dry-run'),
        });

        // Seed initial doc snapshot on real registration
        if (!result.dryRun) {
          const store = new ProjectMemoryStore(result.project.project_id);
          try {
            const git = collectGitEvidence({
              project: result.project,
              checkoutPath: result.project.primary_root,
              previousSnapshots: store.getDocSnapshots(),
            });
            if (git.scanned_docs.length > 0) {
              store.upsertDocSnapshots(git.scanned_docs);
            }
          } finally {
            store.close();
          }
        }

        if (jsonOutput) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          const p = result.project;
          process.stdout.write(
            `${result.dryRun ? '[DRY-RUN] ' : ''}${result.created ? 'Registered' : 'Updated'} project "${p.name}"\n`,
          );
          process.stdout.write(`  project_id:     ${p.project_id}\n`);
          process.stdout.write(`  kind:           ${p.kind}\n`);
          process.stdout.write(`  primary_root:   ${p.primary_root}\n`);
          if (p.git_common_dir) process.stdout.write(`  git_common_dir: ${p.git_common_dir}\n`);
          process.stdout.write(`  approved_roots: ${p.approved_roots.map((r) => r.root_path).join(', ')}\n`);
          if (p.pinned_docs.length > 0) process.stdout.write(`  pinned_docs:    ${p.pinned_docs.join(', ')}\n`);
          process.stdout.write(`  data_dir:       ${getAppHome()}\n`);
          if (!result.dryRun) {
            process.stdout.write(`\nNext: run 'project-memory config ${p.project_id}' to get copyable T3 Settings -> Tools entries.\n`);
          }
        }
        break;
      }

      case 'approve-root': {
        const projectId = positional[1];
        const dirPath = positional[2];
        if (!projectId || !dirPath) throw new Error('Usage: project-memory approve-root <projectId> <dir> [--label <label>]');
        const updated = registry.addApprovedRoot(projectId, dirPath, getStringFlag(flags, 'label') ?? 'approved');
        if (jsonOutput) {
          process.stdout.write(`${JSON.stringify(updated, null, 2)}\n`);
        } else {
          process.stdout.write(`Approved roots for ${updated.project_id}:\n`);
          for (const r of updated.approved_roots) {
            process.stdout.write(`  - [${r.label}] ${r.root_path}\n`);
          }
        }
        break;
      }

      case 'list': {
        const projects = registry.listProjects(getBoolFlag(flags, 'all'));
        if (jsonOutput) {
          process.stdout.write(`${JSON.stringify(projects, null, 2)}\n`);
        } else if (projects.length === 0) {
          process.stdout.write('No projects registered.\n');
        } else {
          for (const p of projects) {
            process.stdout.write(
              `${p.project_id}  [${p.status}/${p.kind}]  ${p.name}  (${p.primary_root})\n`,
            );
          }
        }
        break;
      }

      case 'config': {
        const httpFlag = getBoolFlag(flags, 'http') || positional[1] === '--http';
        const autoFlag = getBoolFlag(flags, 'auto') || positional[1] === '--auto';
        const port = Number.parseInt(getStringFlag(flags, 'port') ?? String(DEFAULT_DAEMON_PORT), 10);
        const targetProjectId = !httpFlag && !autoFlag ? positional[1] : undefined;
        const cfg = httpFlag
          ? buildT3HttpConfig({ port })
          : targetProjectId
            ? (() => {
                const project = registry.getProject(targetProjectId);
                if (!project) throw new Error(`Unknown project ID: ${targetProjectId}`);
                return buildT3Config(project);
              })()
            : buildT3AutoConfig();
        const titleLabel = httpFlag
          ? `Always-On Local Background Daemon (HTTP MCP at ${cfg.url})`
          : targetProjectId
            ? `Pinned Project (${targetProjectId})`
            : 'Global Auto-Scoped Stdio Server (ONE-TIME setup for all opted-in projects)';
        const fmt = getStringFlag(flags, 'format') ?? 'all';
        if (jsonOutput || fmt === 'json') {
          process.stdout.write(`${JSON.stringify(cfg.t3SettingsJsonSnippet, null, 2)}\n`);
        } else if (fmt === 'ui') {
          process.stdout.write(`${cfg.uiSteps.join('\n')}\n`);
        } else {
          process.stdout.write(`=== T3 Code Settings -> Tools: ${titleLabel} ===\n\n`);
          process.stdout.write(`${cfg.uiSteps.join('\n')}\n\n`);
          if (cfg.url) {
            process.stdout.write(`MCP Endpoint URL:\n${cfg.url}\n\n`);
          } else {
            process.stdout.write(`Arguments (one per line for T3 Code UI):\n${cfg.argsOnePerLine}\n\n`);
          }
          process.stdout.write(`Copyable JSON snippet (for reference; never auto-written to ~/.t3/userdata/settings.json):\n`);
          process.stdout.write(`${JSON.stringify(cfg.t3SettingsJsonSnippet, null, 2)}\n\n`);
          process.stdout.write(`Version & compatibility notes:\n`);
          for (const note of cfg.versionNotes) {
            process.stdout.write(`  - ${note}\n`);
          }
        }
        break;
      }

      case 'instructions': {
        const projectId = positional[1];
        if (!projectId) throw new Error('Usage: project-memory instructions <projectId> [--target <dir>] [--routes all|codex|antigravity|grok|claude] [--install] [--rollback] [--dry-run]');
        const project = registry.getProject(projectId);
        if (!project) throw new Error(`Unknown project ID: ${projectId}`);
        const targetDir = path.resolve(getStringFlag(flags, 'target') ?? project.primary_root);
        const routes = (getStringFlag(flags, 'routes') ?? 'all') as InstructionRouteGroup;
        const rollback = getBoolFlag(flags, 'rollback');
        const install = getBoolFlag(flags, 'install') && !getBoolFlag(flags, 'dry-run');
        const edits = planInstructionEdits({ project, targetRepoPath: targetDir, routes, rollback });

        if (install || (rollback && !getBoolFlag(flags, 'dry-run'))) {
          applyInstructionEdits(edits);
        }

        if (jsonOutput) {
          process.stdout.write(`${JSON.stringify({ applied: install || (rollback && !getBoolFlag(flags, 'dry-run')), edits }, null, 2)}\n`);
        } else {
          const modeLabel = rollback
            ? getBoolFlag(flags, 'dry-run')
              ? 'ROLLBACK DRY-RUN'
              : 'ROLLBACK APPLIED'
            : install
              ? 'INSTALLED'
              : 'PREVIEW ONLY (pass --install to write managed sections)';
          process.stdout.write(`=== Standing Instructions [${modeLabel}] for "${project.name}" ===\n`);
          for (const e of edits) {
            process.stdout.write(`\nFile: ${e.absPath}\n`);
            process.stdout.write(`  Action: ${e.action} | Routes: ${e.routes.join(', ')}\n`);
            process.stdout.write(`  Why:    ${e.rationale}\n`);
            if (!install && !rollback) {
              process.stdout.write(`--- Preview ---\n${e.previewContent}--- End Preview ---\n`);
            }
          }
        }
        break;
      }

      case 'hooks': {
        const projectId = positional[1];
        if (!projectId) throw new Error('Usage: project-memory hooks <projectId> [--target <dir>] [--provider claude|grok] [--install] [--rollback] [--dry-run]');
        const project = registry.getProject(projectId);
        if (!project) throw new Error(`Unknown project ID: ${projectId}`);
        const targetDir = path.resolve(getStringFlag(flags, 'target') ?? project.primary_root);
        const provider = (getStringFlag(flags, 'provider') ?? 'grok') as 'claude' | 'grok';
        const cliEntryPath = path.join(getPackageRoot(), 'dist', 'cli.js');
        const plan = buildHookAdapterPlan({
          project,
          targetRepoPath: targetDir,
          provider,
          nodeExecPath: resolveStableNodePath(),
          cliEntryPath,
        });
        const rollback = getBoolFlag(flags, 'rollback');
        const dryRun = getBoolFlag(flags, 'dry-run');
        const install = getBoolFlag(flags, 'install') && !dryRun;

        if (rollback && !dryRun) {
          if (fs.existsSync(plan.scriptPath)) fs.unlinkSync(plan.scriptPath);
          if (fs.existsSync(plan.settingsPath)) fs.unlinkSync(plan.settingsPath);
          process.stdout.write(`Rolled back ${provider} hook files:\n  - ${plan.scriptPath}\n  - ${plan.settingsPath}\n`);
        } else if (install) {
          fs.mkdirSync(path.dirname(plan.scriptPath), { recursive: true });
          fs.writeFileSync(plan.scriptPath, plan.scriptContent, { mode: 0o755 });
          fs.mkdirSync(path.dirname(plan.settingsPath), { recursive: true });
          fs.writeFileSync(plan.settingsPath, `${JSON.stringify(plan.settingsSnippet, null, 2)}\n`, 'utf8');
          process.stdout.write(`Installed opt-in ${provider} hook adapter:\n  - ${plan.scriptPath}\n  - ${plan.settingsPath}\nCaveat: ${plan.caveat}\n`);
        } else {
          process.stdout.write(`=== Opt-in Hook Adapter Preview (${provider}) — pass --install to write ===\n`);
          process.stdout.write(`Caveat: ${plan.caveat}\n\n`);
          process.stdout.write(`Script path: ${plan.scriptPath}\n${plan.scriptContent}\n`);
          process.stdout.write(`Config path: ${plan.settingsPath}\n${JSON.stringify(plan.settingsSnippet, null, 2)}\n`);
        }
        break;
      }

      case 'brief': {
        const projectId = positional[1];
        if (!projectId) throw new Error('Usage: project-memory brief <projectId> [--checkout <dir>] [--task <text>] [--preview-shared]');
        const project = registry.getProject(projectId);
        if (!project) throw new Error(`Unknown project ID: ${projectId}`);
        const checkout = getStringFlag(flags, 'checkout') ?? project.primary_root;
        const validated = registry.validateCheckoutForProject(project, [checkout]);
        const task = getStringFlag(flags, 'task') ?? 'Resume current project work';
        const store = new ProjectMemoryStore(project.project_id);
        try {
          store.expireStaleWorkNotices();
          const prevSnaps = store.getDocSnapshots();
          const latestAny = store.getLatestCheckpointForScope(validated.checkoutPath, null);
          const git = collectGitEvidence({
            project,
            checkoutPath: validated.checkoutPath,
            previousSnapshots: prevSnaps,
            lastCheckpointHeadSha: latestAny?.head_sha ?? null,
          });
          const exactCheckpoint = store.getLatestCheckpointForScope(validated.checkoutPath, git.branch);
          const otherCheckpoints = store
            .listCheckpoints(15)
            .filter((c) => c.checkout_path !== validated.checkoutPath || (git.branch && c.branch && c.branch !== git.branch));
          const compiled = compileBrief({
            project,
            task,
            checkoutPath: validated.checkoutPath,
            git,
            revision: store.getRevision(),
            records: store.listRecords({ includeHistorical: false, limit: 80 }),
            latestScopeCheckpoint: exactCheckpoint,
            otherScopeCheckpoints: otherCheckpoints,
            activeNotices: store.listActiveWorkNotices(),
            uncheckpointedSessions: store.listUncheckpointedSessions(),
          });

          if (jsonOutput) {
            process.stdout.write(`${JSON.stringify(compiled, null, 2)}\n`);
          } else {
            if (getBoolFlag(flags, 'preview-shared')) {
              process.stdout.write(
                `=== PRIVACY PREVIEW: Exact brief payload that would be returned to an agent (and potentially sent to its model provider) ===\n`,
              );
              process.stdout.write(`Word count: ${compiled.word_count} | References: ${compiled.references.length}\n\n`);
            }
            process.stdout.write(`${compiled.text}\n`);
          }
        } finally {
          store.close();
        }
        break;
      }

      case 'activity': {
        const projectId = positional[1];
        if (!projectId) throw new Error('Usage: project-memory activity <projectId> [--limit <n>]');
        const project = registry.getProject(projectId);
        if (!project) throw new Error(`Unknown project ID: ${projectId}`);
        const limit = Number.parseInt(getStringFlag(flags, 'limit') ?? '20', 10);
        const store = new ProjectMemoryStore(project.project_id);
        try {
          store.expireStaleWorkNotices();
          const payload = {
            project_id: project.project_id,
            revision: store.getRevision(),
            records: store.listRecords({ includeHistorical: true, limit }),
            checkpoints: store.listCheckpoints(limit),
            active_notices: store.listActiveWorkNotices(),
            events: store.listEvents(limit),
          };
          if (jsonOutput) {
            process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
          } else {
            process.stdout.write(`=== Activity for "${project.name}" (${project.project_id}) | Rev ${payload.revision} ===\n`);
            process.stdout.write(`\nRecords (${payload.records.length}):\n`);
            for (const r of payload.records) {
              process.stdout.write(`  - [${r.id}] rev=${r.revision} (${r.scope_level}/${r.kind}, ${r.state}) ${r.summary}\n`);
            }
            process.stdout.write(`\nCheckpoints (${payload.checkpoints.length}):\n`);
            for (const c of payload.checkpoints) {
              process.stdout.write(`  - [${c.checkpoint_id}] rev=${c.revision} (${c.branch ?? 'folder'}) ${c.completed} | Next: ${c.next_action}\n`);
            }
            process.stdout.write(`\nActive Work Notices (${payload.active_notices.length}):\n`);
            for (const n of payload.active_notices) {
              process.stdout.write(`  - [${n.notice_id}] ${n.branch ?? 'folder'}: ${n.task} [${n.intended_paths.join(', ')}] exp=${n.expires_at}\n`);
            }
            process.stdout.write(`\nRecent Events (${payload.events.length}):\n`);
            for (const e of payload.events.slice(0, 15)) {
              process.stdout.write(
                `  - ${e.created_at} [${e.event_type}/${e.status}] provider=${e.provider} model=${e.model} (${e.metadata_source}) rev=${e.revision}\n`,
              );
            }
          }
        } finally {
          store.close();
        }
        break;
      }

      case 'review': {
        const projectId = positional[1];
        const sub = positional[2] ?? 'list';
        if (!projectId) throw new Error('Usage: project-memory review <projectId> <list|accept|reject|supersede|set-authoritative-doc|correct|purge> ...');
        const project = registry.getProject(projectId);
        if (!project) throw new Error(`Unknown project ID: ${projectId}`);
        const store = new ProjectMemoryStore(project.project_id);
        try {
          if (sub === 'list') {
            const proposed = store.listRecords({ state: 'proposed', limit: 50 });
            const confirmed = store.listRecords({ state: 'human_confirmed', limit: 50 });
            if (jsonOutput) {
              process.stdout.write(`${JSON.stringify({ proposed, confirmed }, null, 2)}\n`);
            } else {
              process.stdout.write(`Proposed items awaiting review (${proposed.length}):\n`);
              for (const r of proposed) {
                process.stdout.write(`  - [${r.id}] (${r.kind}) ${r.summary}\n`);
                if (r.rationale) process.stdout.write(`      Rationale: ${r.rationale}\n`);
                if (r.evidence.length > 0) process.stdout.write(`      Evidence:  ${r.evidence.join(', ')}\n`);
              }
              process.stdout.write(`\nConfirmed project items (${confirmed.length}):\n`);
              for (const r of confirmed) {
                process.stdout.write(`  - [${r.id}] (${r.kind}) ${r.summary}\n`);
              }
            }
          } else if (sub === 'accept') {
            const recordId = positional[3];
            if (!recordId) throw new Error('Usage: project-memory review <projectId> accept <recordId> [--reason <text>]');
            const updated = store.reviewAccept(recordId, getStringFlag(flags, 'reason'));
            process.stdout.write(jsonOutput ? `${JSON.stringify(updated, null, 2)}\n` : `Accepted [${updated.id}] -> state=${updated.state}\n`);
          } else if (sub === 'reject') {
            const recordId = positional[3];
            if (!recordId) throw new Error('Usage: project-memory review <projectId> reject <recordId> [--reason <text>]');
            const updated = store.reviewReject(recordId, getStringFlag(flags, 'reason'));
            process.stdout.write(jsonOutput ? `${JSON.stringify(updated, null, 2)}\n` : `Rejected [${updated.id}] -> state=${updated.state}\n`);
          } else if (sub === 'supersede') {
            const oldId = positional[3];
            const newId = positional[4];
            if (!oldId || !newId) throw new Error('Usage: project-memory review <projectId> supersede <oldId> <newId> [--reason <text>]');
            const res = store.reviewSupersede(oldId, newId, getStringFlag(flags, 'reason'));
            process.stdout.write(
              jsonOutput
                ? `${JSON.stringify(res, null, 2)}\n`
                : `Superseded [${res.superseded.id}] with [${res.replacement.id}]\n`,
            );
          } else if (sub === 'set-authoritative-doc') {
            const docPath = positional[3];
            if (!docPath) throw new Error('Usage: project-memory review <projectId> set-authoritative-doc <docPath>');
            const updated = registry.setAuthoritativeDoc(projectId, docPath);
            process.stdout.write(
              jsonOutput
                ? `${JSON.stringify(updated, null, 2)}\n`
                : `Set authoritative document for ${projectId} to ${updated.authoritative_doc}\n`,
            );
          } else if (sub === 'correct') {
            const targetId = positional[3];
            const summary = getStringFlag(flags, 'summary');
            if (!targetId || !summary) throw new Error('Usage: project-memory review <projectId> correct <recordId> --summary <text> [--rationale <text>]');
            const rec = store.correctRecord(targetId, summary, getStringFlag(flags, 'rationale'), getArrayFlag(flags, 'evidence'));
            process.stdout.write(
              jsonOutput
                ? `${JSON.stringify(rec, null, 2)}\n`
                : `Recorded correction [${rec.id}] linked to [${targetId}]\n`,
            );
          } else if (sub === 'purge') {
            const targetId = positional[3];
            const reason = getStringFlag(flags, 'reason') ?? 'local sensitive data removal';
            if (!targetId) throw new Error('Usage: project-memory review <projectId> purge <recordId> --reason <text>');
            const res = store.purgeRecord(targetId, reason);
            process.stdout.write(
              jsonOutput
                ? `${JSON.stringify(res, null, 2)}\n`
                : `Purged [${targetId}] from SQLite records and FTS5 index (purged=${res.purged}).\n`,
            );
          } else {
            throw new Error(`Unknown review subcommand: ${sub}`);
          }
        } finally {
          store.close();
        }
        break;
      }

      case 'doctor': {
        const projectId = positional[1];
        const appHome = getAppHome();
        const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
        const projects = projectId ? [registry.getProject(projectId)].filter(Boolean) : registry.listProjects(false);
        const homeStat = fs.existsSync(appHome) ? fs.statSync(appHome) : null;
        const homeMode = homeStat ? (homeStat.mode & 0o777).toString(8) : 'missing';

        const report: Record<string, unknown> = {
          node_version: process.version,
          node_path: resolveStableNodePath(),
          git_version: gitVersion,
          cli_entry: path.join(getPackageRoot(), 'dist', 'cli.js'),
          data_dir: appHome,
          data_dir_mode: homeMode,
          registry_db: getRegistryDbPath(),
          projects: projects.map((p) => {
            const store = new ProjectMemoryStore(p!.project_id);
            try {
              return {
                project_id: p!.project_id,
                name: p!.name,
                kind: p!.kind,
                primary_root: p!.primary_root,
                primary_root_exists: fs.existsSync(p!.primary_root),
                db_path: getProjectDbPath(p!.project_id),
                revision: store.getRevision(),
                route_diagnostics: store.getRouteDiagnostics(),
              };
            } finally {
              store.close();
            }
          }),
        };

        if (jsonOutput) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          process.stdout.write(`=== Project Memory Doctor ===\n`);
          process.stdout.write(`Node:      ${report.node_version} (${report.node_path})\n`);
          process.stdout.write(`Git:       ${report.git_version}\n`);
          process.stdout.write(`CLI Entry: ${report.cli_entry}\n`);
          process.stdout.write(`Data Dir:  ${report.data_dir} (mode ${report.data_dir_mode})\n`);
          const projList = report.projects as Array<{
            project_id: string;
            name: string;
            kind: string;
            primary_root: string;
            primary_root_exists: boolean;
            revision: number;
            route_diagnostics: Array<{
              provider: string;
              model: string;
              metadata_source: string;
              last_resume: string | null;
              last_record: string | null;
              last_checkpoint: string | null;
            }>;
          }>;
          process.stdout.write(`Registered Projects: ${projList.length}\n`);
          for (const p of projList) {
            process.stdout.write(
              `\n- ${p.name} (${p.project_id}, ${p.kind}, rev=${p.revision}, root_ok=${p.primary_root_exists})\n`,
            );
            if (p.route_diagnostics.length === 0) {
              process.stdout.write(`    Route diagnostics: no MCP calls recorded yet.\n`);
            } else {
              process.stdout.write(`    Route diagnostics (most recent successful calls):\n`);
              for (const rd of p.route_diagnostics) {
                process.stdout.write(
                  `      * provider=${rd.provider} | model=${rd.model} [${rd.metadata_source}] -> resume=${rd.last_resume ?? 'none'}, record=${rd.last_record ?? 'none'}, checkpoint=${rd.last_checkpoint ?? 'none'}\n`,
                );
              }
            }
          }
        }
        break;
      }

      case 'backup': {
        const projectId = positional[1];
        if (!projectId) throw new Error('Usage: project-memory backup <projectId> [--out <dir>]');
        const res = registry.backupProject(projectId, getStringFlag(flags, 'out'));
        process.stdout.write(
          jsonOutput
            ? `${JSON.stringify(res, null, 2)}\n`
            : `Backup created at ${res.backupDir}\n  Files: ${res.files.join(', ')}\n`,
        );
        break;
      }

      case 'unregister': {
        const projectId = positional[1];
        if (!projectId) throw new Error('Usage: project-memory unregister <projectId> [--purge-data] [--dry-run]');
        const res = registry.unregisterProject(projectId, {
          purgeData: getBoolFlag(flags, 'purge-data'),
          dryRun: getBoolFlag(flags, 'dry-run'),
        });
        process.stdout.write(
          jsonOutput
            ? `${JSON.stringify(res, null, 2)}\n`
            : `${res.dryRun ? '[DRY-RUN] ' : ''}Unregistered "${res.project.name}" (${projectId}, purged=${res.purged}). Remember to also remove the entry in T3 Settings -> Tools.\n`,
        );
        break;
      }

      default:
        throw new Error(`Unknown command: ${cmd}. Run 'project-memory help' for usage.`);
    }
  } finally {
    registry.close();
  }
}

main().catch((err) => {
  process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
