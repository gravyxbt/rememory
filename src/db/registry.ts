import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalizePath,
  getBackupsDir,
  getProjectDbPath,
  getProjectDir,
  getRegistryDbPath,
  isPathInside,
} from '../paths.js';
import type { ApprovedRoot, ProjectKind, ProjectRegistration, ScopeError } from '../types.js';
import { detectGitIdentity } from '../git/identity.js';
import { openSqliteDatabase, runInTransaction } from './sqlite.js';

export function makeScopeError(
  code: ScopeError['code'],
  message: string,
  details?: Record<string, unknown>,
): ScopeError {
  const err = new Error(message) as ScopeError;
  err.code = code;
  err.details = details;
  return err;
}

export interface RegisterProjectInput {
  targetPath: string;
  name?: string;
  kind?: ProjectKind;
  approvedRoots?: string[];
  pinnedDocs?: string[];
  dryRun?: boolean;
}

export interface RegisterProjectResult {
  project: ProjectRegistration;
  created: boolean;
  dryRun: boolean;
}

export class ProjectRegistry {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = getRegistryDbPath()) {
    this.db = openSqliteDatabase(dbPath, 'registry');
  }

  close(): void {
    this.db.close();
  }

  registerProject(input: RegisterProjectInput): RegisterProjectResult {
    const canonicalTarget = canonicalizePath(input.targetPath);
    if (!fs.existsSync(canonicalTarget) || !fs.statSync(canonicalTarget).isDirectory()) {
      throw makeScopeError('SCOPE_PATH_FORBIDDEN', `Target path is not an existing directory: ${input.targetPath}`);
    }

    const gitInfo = input.kind === 'folder' ? null : detectGitIdentity(canonicalTarget);
    if (input.kind === 'git' && !gitInfo) {
      throw makeScopeError('SCOPE_MISMATCH', `Requested kind=git, but path is not inside a Git repository: ${canonicalTarget}`);
    }

    const kind: ProjectKind = gitInfo ? 'git' : 'folder';
    const primaryRoot = gitInfo ? gitInfo.toplevel : canonicalTarget;
    const gitCommonDir = gitInfo ? gitInfo.gitCommonDir : null;
    const name = input.name?.trim() || path.basename(primaryRoot);

    const extraRoots: string[] = [];
    for (const r of input.approvedRoots ?? []) {
      const resolved = canonicalizePath(r);
      if (!fs.statSync(resolved).isDirectory()) {
        throw makeScopeError('SCOPE_PATH_FORBIDDEN', `Approved root is not a directory: ${r}`);
      }
      extraRoots.push(resolved);
    }

    const pinnedDocs = [...new Set((input.pinnedDocs ?? []).map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '')))];

    // Check if already registered
    const existing = gitCommonDir
      ? this.findByGitCommonDir(gitCommonDir)
      : this.findByPrimaryRoot(primaryRoot);

    if (input.dryRun) {
      const now = new Date().toISOString();
      const fakeId = existing?.project_id ?? `pm_${crypto.randomBytes(8).toString('hex')}`;
      const roots: ApprovedRoot[] = [
        ...(existing?.approved_roots ?? []),
        { id: 0, project_id: fakeId, root_path: primaryRoot, label: 'primary', created_at: now },
        ...extraRoots.map((rp, idx) => ({
          id: idx + 1,
          project_id: fakeId,
          root_path: rp,
          label: 'approved',
          created_at: now,
        })),
      ];
      const dedupRoots = Array.from(new Map(roots.map((r) => [r.root_path, r])).values());
      return {
        created: !existing,
        dryRun: true,
        project: {
          project_id: fakeId,
          name: existing?.name ?? name,
          kind,
          git_common_dir: gitCommonDir,
          primary_root: primaryRoot,
          authoritative_doc: existing?.authoritative_doc ?? null,
          pinned_docs: existing ? [...new Set([...existing.pinned_docs, ...pinnedDocs])] : pinnedDocs,
          status: 'active',
          created_at: existing?.created_at ?? now,
          updated_at: now,
          approved_roots: dedupRoots,
        },
      };
    }

    const now = new Date().toISOString();
    let projectId = existing?.project_id ?? `pm_${crypto.randomBytes(8).toString('hex')}`;
    const created = !existing;

    runInTransaction(this.db, () => {
      if (existing) {
        const mergedPinned = [...new Set([...existing.pinned_docs, ...pinnedDocs])];
        this.db
          .prepare(
            `UPDATE projects
             SET name = ?, primary_root = ?, pinned_docs_json = ?, status = 'active', updated_at = ?
             WHERE project_id = ?`,
          )
          .run(input.name?.trim() || existing.name, primaryRoot, JSON.stringify(mergedPinned), now, existing.project_id);
        projectId = existing.project_id;
      } else {
        this.db
          .prepare(
            `INSERT INTO projects (
              project_id, name, kind, git_common_dir, primary_root,
              authoritative_doc, pinned_docs_json, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, NULL, ?, 'active', ?, ?)`,
          )
          .run(projectId, name, kind, gitCommonDir, primaryRoot, JSON.stringify(pinnedDocs), now, now);
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO approved_roots (project_id, root_path, label, created_at)
           VALUES (?, ?, 'primary', ?)`,
        )
        .run(projectId, primaryRoot, now);

      for (const rp of extraRoots) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO approved_roots (project_id, root_path, label, created_at)
             VALUES (?, ?, 'approved', ?)`,
          )
          .run(projectId, rp, now);
      }
    });

    // Ensure the per-project database is initialized immediately on registration
    const projDb = openSqliteDatabase(getProjectDbPath(projectId), 'project');
    projDb.close();

    return {
      project: this.getProject(projectId)!,
      created,
      dryRun: false,
    };
  }

  addApprovedRoot(projectId: string, rootPath: string, label = 'approved'): ProjectRegistration {
    const project = this.getProject(projectId);
    if (!project || project.status !== 'active') {
      throw makeScopeError('SCOPE_UNREGISTERED', `Unknown or inactive project ID: ${projectId}`);
    }
    const canonical = canonicalizePath(rootPath);
    if (!fs.statSync(canonical).isDirectory()) {
      throw makeScopeError('SCOPE_PATH_FORBIDDEN', `Approved root is not a directory: ${rootPath}`);
    }
    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO approved_roots (project_id, root_path, label, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(projectId, canonical, label, now);
      this.db
        .prepare('UPDATE projects SET updated_at = ? WHERE project_id = ?')
        .run(now, projectId);
    });
    return this.getProject(projectId)!;
  }

  setAuthoritativeDoc(projectId: string, docPath: string | null): ProjectRegistration {
    const project = this.getProject(projectId);
    if (!project) {
      throw makeScopeError('SCOPE_UNREGISTERED', `Unknown project ID: ${projectId}`);
    }
    const normalized = docPath ? docPath.replace(/\\/g, '/').replace(/^\/+/, '') : null;
    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      this.db
        .prepare('UPDATE projects SET authoritative_doc = ?, updated_at = ? WHERE project_id = ?')
        .run(normalized, now, projectId);
    });
    return this.getProject(projectId)!;
  }

  addPinnedDoc(projectId: string, docPath: string): ProjectRegistration {
    const project = this.getProject(projectId);
    if (!project) {
      throw makeScopeError('SCOPE_UNREGISTERED', `Unknown project ID: ${projectId}`);
    }
    const normalized = docPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const merged = [...new Set([...project.pinned_docs, normalized])];
    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      this.db
        .prepare('UPDATE projects SET pinned_docs_json = ?, updated_at = ? WHERE project_id = ?')
        .run(JSON.stringify(merged), now, projectId);
    });
    return this.getProject(projectId)!;
  }

  getProject(projectId: string): ProjectRegistration | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE project_id = ?')
      .get(projectId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateProject(row);
  }

  findByGitCommonDir(gitCommonDir: string): ProjectRegistration | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE git_common_dir = ?')
      .get(gitCommonDir) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateProject(row);
  }

  findByPrimaryRoot(primaryRoot: string): ProjectRegistration | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE primary_root = ?')
      .get(primaryRoot) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateProject(row);
  }

  listProjects(includeUnregistered = false): ProjectRegistration[] {
    const rows = (
      includeUnregistered
        ? this.db.prepare('SELECT * FROM projects ORDER BY created_at DESC').all()
        : this.db.prepare("SELECT * FROM projects WHERE status = 'active' ORDER BY created_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateProject(r));
  }

  unregisterProject(
    projectId: string,
    opts: { purgeData?: boolean; dryRun?: boolean } = {},
  ): { project: ProjectRegistration; purged: boolean; dryRun: boolean } {
    const project = this.getProject(projectId);
    if (!project) {
      throw makeScopeError('SCOPE_UNREGISTERED', `Unknown project ID: ${projectId}`);
    }
    if (opts.dryRun) {
      return { project, purged: Boolean(opts.purgeData), dryRun: true };
    }
    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      if (opts.purgeData) {
        this.db.prepare('DELETE FROM projects WHERE project_id = ?').run(projectId);
      } else {
        this.db
          .prepare("UPDATE projects SET status = 'unregistered', updated_at = ? WHERE project_id = ?")
          .run(now, projectId);
      }
    });
    if (opts.purgeData) {
      const dir = getProjectDir(projectId);
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { project, purged: Boolean(opts.purgeData), dryRun: false };
  }

  backupProject(projectId: string, outDir?: string): { backupDir: string; files: string[] } {
    const project = this.getProject(projectId);
    if (!project) {
      throw makeScopeError('SCOPE_UNREGISTERED', `Unknown project ID: ${projectId}`);
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const targetDir = path.resolve(outDir ?? path.join(getBackupsDir(), `${projectId}-${stamp}`));
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });

    const dbDest = path.join(targetDir, 'memory.db');
    const projDb = openSqliteDatabase(getProjectDbPath(projectId), 'project');
    try {
      const escapedDest = dbDest.replace(/'/g, "''");
      projDb.exec(`VACUUM INTO '${escapedDest}'`);
    } finally {
      projDb.close();
    }

    const manifestPath = path.join(targetDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          backed_up_at: new Date().toISOString(),
          project,
          files: ['memory.db', 'manifest.json'],
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    return { backupDir: targetDir, files: [dbDest, manifestPath] };
  }

  validateCheckoutForProject(
    project: ProjectRegistration,
    candidatePaths: string[],
  ): { checkoutPath: string; gitCommonDir: string | null } {
    if (project.status !== 'active') {
      throw makeScopeError('SCOPE_UNREGISTERED', `Project ${project.project_id} is not active.`);
    }

    const uniqueValid = new Map<string, { checkoutPath: string; gitCommonDir: string | null }>();
    const rejectionReasons: string[] = [];

    for (const rawCandidate of candidatePaths) {
      if (!rawCandidate) continue;
      let canonical: string;
      try {
        canonical = canonicalizePath(rawCandidate);
      } catch {
        rejectionReasons.push(`Path does not exist: ${rawCandidate}`);
        continue;
      }

      if (project.kind === 'folder') {
        const insideApproved = project.approved_roots.some((r) => isPathInside(r.root_path, canonical));
        if (!insideApproved) {
          rejectionReasons.push(`Path ${canonical} is outside approved folder roots for ${project.project_id}`);
          continue;
        }
        uniqueValid.set(project.primary_root, {
          checkoutPath: project.primary_root,
          gitCommonDir: null,
        });
        continue;
      }

      // Git project validation: must match canonical git-common-dir AND live under an approved root
      const gitInfo = detectGitIdentity(canonical);
      if (!gitInfo) {
        rejectionReasons.push(`Path ${canonical} is not inside a Git checkout`);
        continue;
      }
      if (gitInfo.gitCommonDir !== project.git_common_dir) {
        rejectionReasons.push(
          `Git repository mismatch at ${gitInfo.toplevel}: canonical git-common-dir (${gitInfo.gitCommonDir}) does not match registered project ${project.project_id} (${project.git_common_dir}). Unrelated clones are isolated.`,
        );
        continue;
      }
      const insideApproved = project.approved_roots.some((r) =>
        isPathInside(r.root_path, gitInfo.toplevel),
      );
      if (!insideApproved) {
        rejectionReasons.push(
          `Linked worktree ${gitInfo.toplevel} belongs to this Git repository but is not under an approved root. Run 'project-memory approve-root ${project.project_id} "${path.dirname(gitInfo.toplevel)}"' to approve it.`,
        );
        continue;
      }

      uniqueValid.set(gitInfo.toplevel, {
        checkoutPath: gitInfo.toplevel,
        gitCommonDir: gitInfo.gitCommonDir,
      });
    }

    if (uniqueValid.size === 1) {
      return [...uniqueValid.values()][0]!;
    }
    if (uniqueValid.size > 1) {
      throw makeScopeError(
        'SCOPE_AMBIGUOUS',
        `Multiple checkouts matched (${[...uniqueValid.keys()].join(', ')}). Pass an explicit checkout_hint to pm_resume; writes are prohibited while scope is ambiguous.`,
        { candidates: [...uniqueValid.keys()] },
      );
    }

    throw makeScopeError(
      'SCOPE_MISMATCH',
      rejectionReasons.length > 0
        ? rejectionReasons.join(' | ')
        : `No valid checkout supplied for project ${project.project_id}. Pass checkout_hint pointing to an approved checkout.`,
      { projectId: project.project_id, rejectionReasons },
    );
  }

  /**
   * Auto-scope resolution for `serve --auto`: resolves a candidate checkout path
   * to the single explicitly registered active project that owns it.
   * Never auto-enrolls unregistered repos; enforces git-common-dir + approved roots.
   */
  resolveRegisteredProjectForCandidates(
    candidatePaths: string[],
  ): { project: ProjectRegistration; checkoutPath: string; gitCommonDir: string | null } {
    const activeProjects = this.listProjects(false);
    const matched = new Map<
      string,
      { project: ProjectRegistration; checkoutPath: string; gitCommonDir: string | null }
    >();
    const rejectionReasons: string[] = [];

    for (const rawCandidate of candidatePaths) {
      if (!rawCandidate) continue;
      let canonical: string;
      try {
        canonical = canonicalizePath(rawCandidate);
      } catch {
        rejectionReasons.push(`Path does not exist: ${rawCandidate}`);
        continue;
      }

      const gitInfo = detectGitIdentity(canonical);
      if (gitInfo) {
        const gitProj = this.findByGitCommonDir(gitInfo.gitCommonDir);
        if (gitProj && gitProj.status === 'active') {
          const insideApproved = gitProj.approved_roots.some((r) =>
            isPathInside(r.root_path, gitInfo.toplevel),
          );
          if (!insideApproved) {
            rejectionReasons.push(
              `Linked worktree ${gitInfo.toplevel} belongs to "${gitProj.name}" (${gitProj.project_id}) but is not under an approved root. Approve it via 'project-memory approve-root ${gitProj.project_id} "${path.dirname(gitInfo.toplevel)}"'.`,
            );
            continue;
          }
          matched.set(`${gitProj.project_id}:${gitInfo.toplevel}`, {
            project: gitProj,
            checkoutPath: gitInfo.toplevel,
            gitCommonDir: gitInfo.gitCommonDir,
          });
          continue;
        }
        // Fallback: check if explicitly registered as a manual folder project
        const folderMatches = activeProjects.filter(
          (p) =>
            p.kind === 'folder' &&
            p.approved_roots.some((r) => isPathInside(r.root_path, canonical)),
        );
        if (folderMatches.length === 1) {
          const fp = folderMatches[0]!;
          matched.set(`${fp.project_id}:${fp.primary_root}`, {
            project: fp,
            checkoutPath: fp.primary_root,
            gitCommonDir: null,
          });
          continue;
        }
        rejectionReasons.push(
          `Repository at ${gitInfo.toplevel} is not registered in Project Memory. Onboard it via 'project-memory onboard "${gitInfo.toplevel}"' or the local Web UI.`,
        );
        continue;
      }

      // Non-Git path: match against registered folder projects (longest matching root wins)
      const folderMatches = activeProjects
        .filter(
          (p) =>
            p.kind === 'folder' &&
            p.approved_roots.some((r) => isPathInside(r.root_path, canonical)),
        )
        .sort((a, b) => b.primary_root.length - a.primary_root.length);

      if (folderMatches.length > 0) {
        const best = folderMatches[0]!;
        matched.set(`${best.project_id}:${best.primary_root}`, {
          project: best,
          checkoutPath: best.primary_root,
          gitCommonDir: null,
        });
      } else {
        rejectionReasons.push(
          `Folder ${canonical} is not registered in Project Memory. Onboard it via 'project-memory onboard "${canonical}"' or the local Web UI.`,
        );
      }
    }

    if (matched.size === 1) {
      return [...matched.values()][0]!;
    }
    if (matched.size > 1) {
      const labels = [...matched.values()].map((m) => `${m.project.name} (${m.checkoutPath})`);
      throw makeScopeError(
        'SCOPE_AMBIGUOUS',
        `Multiple registered checkouts matched (${labels.join(', ')}). Pass an explicit checkout_hint to pm_resume; writes are prohibited while scope is ambiguous.`,
        { matches: labels },
      );
    }

    throw makeScopeError(
      'SCOPE_UNREGISTERED',
      rejectionReasons.length > 0
        ? rejectionReasons.join(' | ')
        : 'No registered Project Memory repo matched the active workspace. Pass checkout_hint or onboard this repo first.',
      { rejectionReasons },
    );
  }

  private hydrateProject(row: Record<string, unknown>): ProjectRegistration {
    const projectId = String(row.project_id);
    const roots = this.db
      .prepare('SELECT id, project_id, root_path, label, created_at FROM approved_roots WHERE project_id = ? ORDER BY id ASC')
      .all(projectId) as unknown as ApprovedRoot[];

    return {
      project_id: projectId,
      name: String(row.name),
      kind: row.kind as ProjectKind,
      git_common_dir: row.git_common_dir ? String(row.git_common_dir) : null,
      primary_root: String(row.primary_root),
      authoritative_doc: row.authoritative_doc ? String(row.authoritative_doc) : null,
      pinned_docs: JSON.parse(String(row.pinned_docs_json || '[]')) as string[],
      status: row.status as 'active' | 'unregistered',
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      approved_roots: roots,
    };
  }
}
