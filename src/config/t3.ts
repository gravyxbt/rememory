import fs from 'node:fs';
import path from 'node:path';
import { getPackageRoot } from '../paths.js';
import type { ProjectRegistration } from '../types.js';

export function resolveStableNodePath(): string {
  const candidates = ['/opt/homebrew/bin/node', '/usr/local/bin/node'];
  for (const candidate of candidates) {
    try {
      if (
        fs.existsSync(candidate) &&
        fs.realpathSync.native(candidate) === fs.realpathSync.native(process.execPath)
      ) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return process.execPath;
}

export interface T3ServerConfig {
  mode: 'http' | 'auto' | 'pinned';
  serverKey: string;
  url?: string;
  command: string;
  args: string[];
  argsOnePerLine: string;
  t3SettingsJsonSnippet: Record<string, unknown>;
  uiSteps: string[];
  versionNotes: string[];
}

export function buildT3HttpConfig(opts: { port?: number; host?: string } = {}): T3ServerConfig {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 4789;
  const url = `http://${host}:${port}/mcp`;
  const serverKey = 'project-memory';

  const t3SettingsJsonSnippet = {
    mcpServers: {
      [serverKey]: {
        enabled: true,
        transport: {
          type: 'http',
          url,
        },
      },
    },
  };

  const uiSteps = [
    `1. Install and start the permanent background daemon once: rememory daemon install --port ${port}`,
    `2. Open T3 Code Settings (Cmd+,) -> Labs and ensure "MCP gateway" is ON.`,
    `3. Under Agents -> Tools (scope: "All projects"), click "Add an MCP server" -> Remote / HTTP:`,
    `     Name: ${serverKey}`,
    `     URL:  ${url}`,
    `4. Click Save. Every T3 Code thread connects straight to the always-on local daemon — no per-session stdio spawning, and the Web UI is always live at http://${host}:${port}.`,
  ];

  const versionNotes = [
    'Recommended always-on daemon mode: runs once in the background via launchd (macOS) or systemd --user (Linux).',
    'Binds strictly to 127.0.0.1 with Host and Origin validation (loopback only, never exposed to your network).',
    'Exposes the same 6 project-scoped tools (pm_resume, pm_search, pm_begin, pm_record, pm_checkpoint, pm_changes) with isolated per-client sessions.',
  ];

  return {
    mode: 'http',
    serverKey,
    url,
    command: '',
    args: [],
    argsOnePerLine: '',
    t3SettingsJsonSnippet,
    uiSteps,
    versionNotes,
  };
}

export function buildT3AutoConfig(
  opts: { nodePath?: string; cliEntryPath?: string } = {},
): T3ServerConfig {
  const nodeExec = opts.nodePath ?? resolveStableNodePath();
  const cliEntry = opts.cliEntryPath ?? path.join(getPackageRoot(), 'dist', 'cli.js');
  const serverKey = 'project-memory';
  const args = [cliEntry, 'serve', '--auto'];

  const t3SettingsJsonSnippet = {
    mcpServers: {
      [serverKey]: {
        command: nodeExec,
        args,
      },
    },
  };

  const uiSteps = [
    `1. Open T3 Code Nightly main Settings (Cmd+,) -> Labs and turn ON "MCP gateway" (required on 0.1.16-nightly.20261212.6106 so Settings -> Tools appears).`,
    `2. In the Settings left sidebar under Agents, click Tools (right below Providers) and make sure the top scope dropdown is set to "All projects".`,
    `3. Click "Add an MCP server" -> Local command (stdio) ONCE for your whole Mac:`,
    `     Name:    ${serverKey}`,
    `     Command: ${nodeExec}`,
    `     Arguments (one per line):`,
    `       ${cliEntry}`,
    `       serve`,
    `       --auto`,
    `4. Click Save. You never need to edit T3 Settings again for new projects — just click "+ Register Project" in the Project Memory Chrome UI (or run 'project-memory onboard <path>') to opt a repo in.`,
    `5. Unregistered repos stay completely untouched and receive SCOPE_UNREGISTERED; registered repos are isolated into their own SQLite database.`,
  ];

  const versionNotes = [
    'Recommended for T3 Code Nightly 0.1.16-nightly.20261212.6106, where MCP servers in Settings -> Tools apply environment-wide ("Every agent in this environment gets it").',
    'Exposes only 6 tools total across all projects instead of 6 x N duplicate tools, while strictly opening ONLY the SQLite DB of the explicitly registered repo matching the active checkout.',
    'This CLI NEVER modifies ~/.t3/userdata/settings.json automatically; paste these values once into T3 Settings -> Tools.',
  ];

  return {
    mode: 'auto',
    serverKey,
    command: nodeExec,
    args,
    argsOnePerLine: args.join('\n'),
    t3SettingsJsonSnippet,
    uiSteps,
    versionNotes,
  };
}

export function buildT3Config(
  project: ProjectRegistration,
  opts: { nodePath?: string; cliEntryPath?: string } = {},
): T3ServerConfig {
  const nodeExec = opts.nodePath ?? resolveStableNodePath();
  const cliEntry = opts.cliEntryPath ?? path.join(getPackageRoot(), 'dist', 'cli.js');
  const shortSlug = project.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 16);
  const idSuffix = project.project_id.replace(/^pm_/, '').slice(0, 8);
  const serverKey = `pm-${shortSlug || 'project'}-${idSuffix}`.slice(0, 48);

  const args = [cliEntry, 'serve', '--project', project.project_id];

  const t3SettingsJsonSnippet = {
    mcpServers: {
      [serverKey]: {
        command: nodeExec,
        args,
      },
    },
  };

  const uiSteps = [
    `1. Open T3 Code Nightly main Settings (Cmd+,) -> Labs and turn ON "MCP gateway" (in 0.1.16-nightly.20261212.6106, Settings -> Tools stays hidden until MCP gateway is enabled).`,
    `2. In the Settings left sidebar under Agents, click Tools (right below Providers).`,
    `3. Set the top scope picker to "All projects" (required in 0.1.16-nightly.20261212.6106 to edit MCP servers).`,
    `4. Click "Add an MCP server" -> Local command (stdio).`,
    `5. Name / Key: ${serverKey}`,
    `6. Command: ${nodeExec}`,
    `7. Arguments (one per line):`,
    `     ${cliEntry}`,
    `     serve`,
    `     --project`,
    `     ${project.project_id}`,
    `8. If your T3 build supports per-project MCP toggles (newer main), enable this server ONLY for "${project.name}" (${project.primary_root}). For environment-wide T3 builds, prefer the single 'serve --auto' config ('project-memory config --auto').`,
  ];

  const versionNotes = [
    'Verified against T3 Code Nightly 0.1.16-nightly.20261212.6106: Settings -> Tools is hidden behind Settings -> Labs -> "MCP gateway", and Tools applies environment-wide.',
    'If you work on multiple projects in 0.1.16-nightly, use the single global "serve --auto" entry (project-memory config --auto) so every thread sees just 6 tools instead of 6 x N.',
    'This CLI NEVER modifies ~/.t3/userdata/settings.json automatically; copy the values above into T3 Settings -> Tools.',
  ];

  return {
    mode: 'pinned',
    serverKey,
    command: nodeExec,
    args,
    argsOnePerLine: args.join('\n'),
    t3SettingsJsonSnippet,
    uiSteps,
    versionNotes,
  };
}
