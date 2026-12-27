import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveStableNodePath } from '../config/t3.js';
import { ensurePrivateDir, getAppHome, getPackageRoot } from '../paths.js';

export const DAEMON_LABEL = 'com.rememory.daemon';
export const DEFAULT_DAEMON_PORT = 4789;

export interface DaemonPaths {
  platform: NodeJS.Platform;
  serviceFile: string;
  logsDir: string;
  stdoutLog: string;
  stderrLog: string;
  nodePath: string;
  cliEntry: string;
  workingDir: string;
  port: number;
  mcpUrl: string;
  uiUrl: string;
  healthUrl: string;
}

export interface DaemonHealthResponse {
  ok: boolean;
  pid?: number;
  port?: number;
  mcp_endpoint?: string;
  ui_url?: string;
  active_mcp_sessions?: number;
  uptime_seconds?: number;
  data_dir?: string;
}

export interface DaemonStatus {
  platform: NodeJS.Platform;
  installed: boolean;
  running: boolean;
  pid: number | null;
  serviceFile: string;
  mcpUrl: string;
  uiUrl: string;
  healthUrl: string;
  stdoutLog: string;
  stderrLog: string;
  health: DaemonHealthResponse | null;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function getDaemonPaths(port: number = DEFAULT_DAEMON_PORT): DaemonPaths {
  const appHome = getAppHome();
  const logsDir = path.join(appHome, 'logs');
  const serviceFile =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'LaunchAgents', `${DAEMON_LABEL}.plist`)
      : path.join(os.homedir(), '.config', 'systemd', 'user', 'rememory.service');

  return {
    platform: process.platform,
    serviceFile,
    logsDir,
    stdoutLog: path.join(logsDir, 'daemon.log'),
    stderrLog: path.join(logsDir, 'daemon.err.log'),
    nodePath: resolveStableNodePath(),
    cliEntry: path.join(getPackageRoot(), 'dist', 'cli.js'),
    workingDir: appHome,
    port,
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    uiUrl: `http://127.0.0.1:${port}`,
    healthUrl: `http://127.0.0.1:${port}/health`,
  };
}

export function buildLaunchAgentPlist(paths: DaemonPaths, envOverride?: Record<string, string>): string {
  const defaultPath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  const envEntries: Record<string, string> = {
    PATH: defaultPath,
    ...(process.env.PROJECT_MEMORY_HOME ? { PROJECT_MEMORY_HOME: process.env.PROJECT_MEMORY_HOME } : {}),
    ...(envOverride ?? {}),
  };

  const envXml = Object.entries(envEntries)
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join('\n');

  const programArgs = [
    paths.nodePath,
    paths.cliEntry,
    'serve',
    '--http',
    '--port',
    String(paths.port),
  ]
    .map((arg) => `    <string>${xmlEscape(arg)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(DAEMON_LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs}
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(paths.workingDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(paths.stdoutLog)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(paths.stderrLog)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
</dict>
</plist>
`;
}

export function buildSystemdUserUnit(paths: DaemonPaths): string {
  const quoteArg = (a: string) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const execStart = [
    quoteArg(paths.nodePath),
    quoteArg(paths.cliEntry),
    'serve',
    '--http',
    '--port',
    String(paths.port),
  ].join(' ');
  const envLine = process.env.PROJECT_MEMORY_HOME
    ? `Environment="PROJECT_MEMORY_HOME=${process.env.PROJECT_MEMORY_HOME}"\n`
    : '';

  return `[Unit]
Description=Rememory Local MCP Server and Web Console
After=network.target

[Service]
Type=simple
WorkingDirectory=${paths.workingDir}
${envLine}ExecStart=${execStart}
Restart=always
RestartSec=2
StandardOutput=append:${paths.stdoutLog}
StandardError=append:${paths.stderrLog}

[Install]
WantedBy=default.target
`;
}

function getLaunchctlDomain(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  return `gui/${uid}`;
}

export async function probeDaemonHealth(
  port: number = DEFAULT_DAEMON_PORT,
  timeoutMs: number = 1500,
): Promise<DaemonHealthResponse | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as DaemonHealthResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealth(port: number, maxWaitMs: number = 6000): Promise<DaemonHealthResponse | null> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const health = await probeDaemonHealth(port, 800);
    if (health) return health;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

function parseLaunchctlPid(): number | null {
  try {
    const out = execFileSync('launchctl', ['print', `${getLaunchctlDomain()}/${DAEMON_LABEL}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = out.match(/\bpid\s*=\s*(\d+)/);
    return match ? Number.parseInt(match[1]!, 10) : null;
  } catch {
    return null;
  }
}

export async function getDaemonStatus(port: number = DEFAULT_DAEMON_PORT): Promise<DaemonStatus> {
  const paths = getDaemonPaths(port);
  const installed = fs.existsSync(paths.serviceFile);
  const health = await probeDaemonHealth(port);
  const launchdPid = process.platform === 'darwin' ? parseLaunchctlPid() : null;
  const pid = health?.pid ?? launchdPid;

  return {
    platform: process.platform,
    installed,
    running: Boolean(health),
    pid,
    serviceFile: paths.serviceFile,
    mcpUrl: paths.mcpUrl,
    uiUrl: paths.uiUrl,
    healthUrl: paths.healthUrl,
    stdoutLog: paths.stdoutLog,
    stderrLog: paths.stderrLog,
    health,
  };
}

export async function installDaemon(opts: {
  port?: number;
  dryRun?: boolean;
} = {}): Promise<{
  dryRun: boolean;
  paths: DaemonPaths;
  serviceContent: string;
  status: DaemonStatus | null;
}> {
  const port = opts.port ?? DEFAULT_DAEMON_PORT;
  const dryRun = Boolean(opts.dryRun);
  const paths = getDaemonPaths(port);

  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error(
      `Automatic background daemon install is supported on macOS (launchd) and Linux (systemd --user). On ${process.platform}, run 'rememory serve --http --port ${port}' with your OS service manager.`,
    );
  }

  const serviceContent =
    process.platform === 'darwin' ? buildLaunchAgentPlist(paths) : buildSystemdUserUnit(paths);

  if (dryRun) {
    return { dryRun: true, paths, serviceContent, status: null };
  }

  ensurePrivateDir(paths.workingDir);
  ensurePrivateDir(paths.logsDir);
  fs.mkdirSync(path.dirname(paths.serviceFile), { recursive: true });
  fs.writeFileSync(paths.serviceFile, serviceContent, { mode: 0o644 });

  if (process.platform === 'darwin') {
    const domain = getLaunchctlDomain();
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${DAEMON_LABEL}`], {
        stdio: 'ignore',
      });
    } catch {
      // Not previously loaded — safe to ignore
    }
    execFileSync('launchctl', ['bootstrap', domain, paths.serviceFile], {
      stdio: 'pipe',
    });
    execFileSync('launchctl', ['kickstart', '-k', `${domain}/${DAEMON_LABEL}`], {
      stdio: 'pipe',
    });
  } else {
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'pipe' });
    execFileSync('systemctl', ['--user', 'enable', '--now', 'rememory.service'], { stdio: 'pipe' });
  }

  await waitForHealth(port, 6000);
  const status = await getDaemonStatus(port);
  return { dryRun: false, paths, serviceContent, status };
}

export async function uninstallDaemon(opts: {
  port?: number;
  dryRun?: boolean;
} = {}): Promise<{
  dryRun: boolean;
  removed: boolean;
  serviceFile: string;
}> {
  const port = opts.port ?? DEFAULT_DAEMON_PORT;
  const dryRun = Boolean(opts.dryRun);
  const paths = getDaemonPaths(port);
  const existed = fs.existsSync(paths.serviceFile);

  if (dryRun) {
    return { dryRun: true, removed: existed, serviceFile: paths.serviceFile };
  }

  if (process.platform === 'darwin') {
    const domain = getLaunchctlDomain();
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${DAEMON_LABEL}`], {
        stdio: 'ignore',
      });
    } catch {
      // Already unloaded
    }
  } else if (process.platform === 'linux') {
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', 'rememory.service'], {
        stdio: 'ignore',
      });
    } catch {
      // Already disabled
    }
  }

  if (existed) {
    fs.unlinkSync(paths.serviceFile);
  }
  return { dryRun: false, removed: existed, serviceFile: paths.serviceFile };
}

export async function restartDaemon(port: number = DEFAULT_DAEMON_PORT): Promise<DaemonStatus> {
  const paths = getDaemonPaths(port);
  if (!fs.existsSync(paths.serviceFile)) {
    throw new Error(`Daemon service file not found at ${paths.serviceFile}. Run 'rememory daemon install' first.`);
  }
  if (process.platform === 'darwin') {
    const domain = getLaunchctlDomain();
    execFileSync('launchctl', ['kickstart', '-k', `${domain}/${DAEMON_LABEL}`], {
      stdio: 'pipe',
    });
  } else if (process.platform === 'linux') {
    execFileSync('systemctl', ['--user', 'restart', 'rememory.service'], { stdio: 'pipe' });
  } else {
    throw new Error(`Unsupported platform for daemon restart: ${process.platform}`);
  }
  await waitForHealth(port, 6000);
  return getDaemonStatus(port);
}

export function readDaemonLogs(opts: { port?: number; lines?: number } = {}): {
  stdoutPath: string;
  stderrPath: string;
  stdout: string;
  stderr: string;
} {
  const paths = getDaemonPaths(opts.port ?? DEFAULT_DAEMON_PORT);
  const lines = opts.lines ?? 50;
  const tailFile = (filePath: string): string => {
    if (!fs.existsSync(filePath)) return '';
    const content = fs.readFileSync(filePath, 'utf8');
    const allLines = content.split('\n');
    return allLines.slice(-lines).join('\n').trimEnd();
  };
  return {
    stdoutPath: paths.stdoutLog,
    stderrPath: paths.stderrLog,
    stdout: tailFile(paths.stdoutLog),
    stderr: tailFile(paths.stderrLog),
  };
}
