import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { canonicalizePath } from '../paths.js';

export interface GitIdentity {
  toplevel: string;
  gitCommonDir: string;
  gitDir: string;
}

const SAFE_GIT_ARGS = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

export function runGitSafe(cwd: string, args: string[], timeoutMs = 8000): string {
  return execFileSync('git', [...SAFE_GIT_ARGS, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
      HOME: process.env.HOME || '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      LC_ALL: 'C',
    },
  });
}

export function detectGitIdentity(targetPath: string): GitIdentity | null {
  try {
    const out = runGitSafe(targetPath, [
      'rev-parse',
      '--show-toplevel',
      '--git-common-dir',
      '--git-dir',
    ]).trim();
    const lines = out.split(/\r?\n/);
    if (lines.length < 3) return null;
    const toplevel = canonicalizePath(lines[0]!);
    const rawCommon = lines[1]!;
    const rawGitDir = lines[2]!;
    const gitCommonDir = canonicalizePath(
      path.isAbsolute(rawCommon) ? rawCommon : path.resolve(targetPath, rawCommon),
    );
    const gitDir = canonicalizePath(
      path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(targetPath, rawGitDir),
    );
    return { toplevel, gitCommonDir, gitDir };
  } catch {
    return null;
  }
}

export function listGitWorktrees(repoPath: string): string[] {
  try {
    const out = runGitSafe(repoPath, ['worktree', 'list', '--porcelain']);
    const paths: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) {
        const raw = line.slice('worktree '.length).trim();
        try {
          paths.push(canonicalizePath(raw));
        } catch {
          // ignore pruned/missing worktrees
        }
      }
    }
    return paths;
  } catch {
    return [];
  }
}
