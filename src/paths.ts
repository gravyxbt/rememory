import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getPackageRoot(): string {
  // src/paths.ts -> package root is .. ; dist/paths.js -> package root is ..
  return path.resolve(__dirname, '..');
}

export function getMigrationsDir(kind: 'registry' | 'project'): string {
  return path.join(getPackageRoot(), 'migrations', kind);
}

export function getAppHome(): string {
  const override = process.env.PROJECT_MEMORY_HOME?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'ProjectMemory');
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) {
    return path.join(xdg, 'project-memory');
  }
  return path.join(os.homedir(), '.local', 'share', 'project-memory');
}

export function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // Ignore on filesystems that don't support chmod
  }
}

export function ensurePrivateFile(filePath: string): void {
  if (fs.existsSync(filePath)) {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Ignore on filesystems that don't support chmod
    }
  }
}

export function getRegistryDbPath(): string {
  const home = getAppHome();
  ensurePrivateDir(home);
  return path.join(home, 'registry.db');
}

export function getProjectDir(projectId: string): string {
  if (!/^[a-z0-9_-]{4,64}$/.test(projectId)) {
    throw new Error(`Invalid project ID format: ${projectId}`);
  }
  const dir = path.join(getAppHome(), 'projects', projectId);
  ensurePrivateDir(dir);
  return dir;
}

export function getProjectDbPath(projectId: string): string {
  return path.join(getProjectDir(projectId), 'memory.db');
}

export function getBackupsDir(): string {
  const dir = path.join(getAppHome(), 'backups');
  ensurePrivateDir(dir);
  return dir;
}

export function canonicalizePath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  return fs.realpathSync.native(resolved);
}

export function isPathInside(parentPath: string, childPath: string): boolean {
  const rel = path.relative(parentPath, childPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const SENSITIVE_PATH_PATTERNS: RegExp[] = [
  /(^|\/)\.env($|\.)/i,
  /(^|\/)\.aws(\/|$)/i,
  /(^|\/)\.ssh(\/|$)/i,
  /(^|\/)\.gnupg(\/|$)/i,
  /(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx)$/i,
  /(^|\/)(secrets?|credentials?|passwords?|tokens?)\.(json|ya?ml|toml|txt|env|ini|cfg)$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.git-credentials$/i,
];

export function isSensitivePath(relOrAbsPath: string): boolean {
  const normalized = relOrAbsPath.replace(/\\/g, '/');
  return SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function resolveSafeRepoRelativePath(repoRoot: string, relPath: string): string | null {
  if (!relPath || path.isAbsolute(relPath)) {
    return null;
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  if (normalized.startsWith('../') || normalized === '..' || normalized.includes('\0')) {
    return null;
  }
  if (isSensitivePath(normalized)) {
    return null;
  }
  const candidate = path.resolve(repoRoot, normalized);
  if (!isPathInside(repoRoot, candidate)) {
    return null;
  }
  if (fs.existsSync(candidate)) {
    try {
      const real = fs.realpathSync.native(candidate);
      if (!isPathInside(repoRoot, real)) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return normalized;
}
