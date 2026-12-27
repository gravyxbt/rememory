import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { compileBrief } from '../brief/compiler.js';
import { makeScopeError, ProjectRegistry } from '../db/registry.js';
import { ProjectMemoryStore } from '../db/store.js';
import { collectGitEvidence } from '../git/evidence.js';
import { listGitWorktrees } from '../git/identity.js';
import { MCP_INIT_INSTRUCTIONS } from '../policy/instructions.js';
import type { ClientMetadata, ProjectRegistration, ScopeError } from '../types.js';

function logStderr(msg: string, extra?: Record<string, unknown>): void {
  const payload = extra ? ` ${JSON.stringify(extra)}` : '';
  process.stderr.write(`[project-memory] ${msg}${payload}\n`);
}

function isScopeError(err: unknown): err is ScopeError {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      String((err as ScopeError).code).startsWith('SCOPE_'),
  );
}

function parseFileUriToPath(uri: string): string | null {
  try {
    if (uri.startsWith('file://')) {
      return fileURLToPath(uri);
    }
    return null;
  } catch {
    return null;
  }
}

export type CreateServerOptions =
  | { mode?: 'pinned'; projectId: string; transport?: 'stdio' | 'http' }
  | { mode: 'auto'; projectId?: undefined; transport?: 'stdio' | 'http' };

export function createProjectMemoryMcpServer(opts: CreateServerOptions): {
  server: McpServer;
  close: () => void;
} {
  const isAutoMode = opts.mode === 'auto';
  const isHttpTransport = opts.transport === 'http';
  const pinnedProjectId = isAutoMode ? null : opts.projectId;
  const registry = new ProjectRegistry();
  const stores = new Map<string, ProjectMemoryStore>();
  const sessionToProject = new Map<string, string>();
  let lastAutoBoundProjectId: string | null = null;

  if (!isAutoMode) {
    const initialProject = registry.getProject(pinnedProjectId!);
    if (!initialProject || initialProject.status !== 'active') {
      registry.close();
      throw makeScopeError(
        'SCOPE_UNREGISTERED',
        `Project '${pinnedProjectId}' is not registered or is inactive. Register it via 'project-memory onboard <path>'.`,
      );
    }
    stores.set(pinnedProjectId!, new ProjectMemoryStore(pinnedProjectId!));
  }

  function getStore(projectId: string): ProjectMemoryStore {
    let store = stores.get(projectId);
    if (!store) {
      store = new ProjectMemoryStore(projectId);
      stores.set(projectId, store);
    }
    return store;
  }

  function loadActiveProject(projectId: string): ProjectRegistration {
    const fresh = registry.getProject(projectId);
    if (!fresh || fresh.status !== 'active') {
      throw makeScopeError('SCOPE_UNREGISTERED', `Project '${projectId}' is no longer active.`);
    }
    return fresh;
  }

  const server = new McpServer(
    {
      name: 'project-memory',
      version: '0.1.0',
    },
    {
      instructions: MCP_INIT_INSTRUCTIONS,
      capabilities: {
        tools: {},
      },
    },
  );

  async function tryGetClientRootPaths(): Promise<string[]> {
    const clientCaps = server.server.getClientCapabilities();
    if (!clientCaps?.roots) return [];
    try {
      const rootsResp = await server.server.listRoots();
      return (rootsResp.roots ?? [])
        .map((r) => parseFileUriToPath(r.uri))
        .filter((p): p is string => Boolean(p));
    } catch (err) {
      logStderr('Could not query client roots; falling back to validated checkout check', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  async function resolveProjectAndCheckout(checkoutHint?: string): Promise<{
    project: ProjectRegistration;
    checkoutPath: string;
    gitCommonDir: string | null;
    resolutionNote: string;
  }> {
    if (!isAutoMode) {
      const project = loadActiveProject(pinnedProjectId!);

      // 1. Explicit checkout_hint always takes precedence and is strictly validated
      if (checkoutHint && checkoutHint.trim()) {
        const validated = registry.validateCheckoutForProject(project, [checkoutHint.trim()]);
        return { project, ...validated, resolutionNote: 'explicit checkout_hint' };
      }

      // 2. Verified MCP client roots
      const rootPaths = await tryGetClientRootPaths();
      if (rootPaths.length > 0) {
        const validated = registry.validateCheckoutForProject(project, rootPaths);
        return { project, ...validated, resolutionNote: 'verified MCP client roots' };
      }

      // 3. Explicit environment override
      const envCheckout = process.env.PROJECT_MEMORY_CHECKOUT?.trim();
      if (envCheckout) {
        const validated = registry.validateCheckoutForProject(project, [envCheckout]);
        return { project, ...validated, resolutionNote: 'PROJECT_MEMORY_CHECKOUT' };
      }

      // 4. Git projects with multiple active worktrees refuse to guess
      if (project.kind === 'git') {
        const worktrees = listGitWorktrees(project.primary_root);
        if (worktrees.length > 1) {
          throw makeScopeError(
            'SCOPE_AMBIGUOUS',
            `Project '${project.name}' has ${worktrees.length} active Git worktrees (${worktrees.join(', ')}). Pass checkout_hint to pm_resume so Project Memory does not assume the server started in the active worktree. Writes are prohibited until scope is resolved.`,
            { worktrees },
          );
        }
        try {
          const cwdValid = registry.validateCheckoutForProject(project, [process.cwd()]);
          return { project, ...cwdValid, resolutionNote: 'validated single checkout (cwd)' };
        } catch {
          const primaryValid = registry.validateCheckoutForProject(project, [project.primary_root]);
          return {
            project,
            ...primaryValid,
            resolutionNote: 'sole registered checkout (no linked worktrees detected)',
          };
        }
      }

      const folderValid = registry.validateCheckoutForProject(project, [project.primary_root]);
      return { project, ...folderValid, resolutionNote: 'registered manual folder' };
    }

    // --- AUTO-SCOPE MODE (`serve --auto`) ---
    // Never accepts an arbitrary project_id; strictly matches verified checkout against registered projects.
    if (checkoutHint && checkoutHint.trim()) {
      const resolved = registry.resolveRegisteredProjectForCandidates([checkoutHint.trim()]);
      lastAutoBoundProjectId = resolved.project.project_id;
      return { ...resolved, resolutionNote: 'auto-scoped via explicit checkout_hint' };
    }

    const rootPaths = await tryGetClientRootPaths();
    if (rootPaths.length > 0) {
      const resolved = registry.resolveRegisteredProjectForCandidates(rootPaths);
      lastAutoBoundProjectId = resolved.project.project_id;
      return { ...resolved, resolutionNote: 'auto-scoped via verified MCP client roots' };
    }

    const envCheckout = process.env.PROJECT_MEMORY_CHECKOUT?.trim();
    if (envCheckout) {
      const resolved = registry.resolveRegisteredProjectForCandidates([envCheckout]);
      lastAutoBoundProjectId = resolved.project.project_id;
      return { ...resolved, resolutionNote: 'auto-scoped via PROJECT_MEMORY_CHECKOUT' };
    }

    if (isHttpTransport) {
      throw makeScopeError(
        'SCOPE_UNRESOLVED',
        'Rememory is running in shared HTTP daemon mode and cannot infer your workspace from process.cwd(). Pass checkout_hint (the absolute path of your current repository or registered folder) to pm_resume.',
      );
    }

    // Check process.cwd() (T3 launches stdio MCP servers with cwd set to the active workspace in most routes)
    const resolved = registry.resolveRegisteredProjectForCandidates([process.cwd()]);
    if (resolved.project.kind === 'git') {
      const worktrees = listGitWorktrees(resolved.project.primary_root);
      if (worktrees.length > 1 && !worktrees.includes(resolved.checkoutPath)) {
        throw makeScopeError(
          'SCOPE_AMBIGUOUS',
          `Project '${resolved.project.name}' has ${worktrees.length} active Git worktrees. Pass checkout_hint to pm_resume.`,
          { worktrees },
        );
      }
    }
    lastAutoBoundProjectId = resolved.project.project_id;
    return { ...resolved, resolutionNote: 'auto-scoped via verified workspace cwd' };
  }

  function resolveSessionContext(sessionId: string): {
    project: ProjectRegistration;
    store: ProjectMemoryStore;
  } {
    if (!isAutoMode) {
      const project = loadActiveProject(pinnedProjectId!);
      return { project, store: getStore(project.project_id) };
    }
    const mappedProjectId = sessionToProject.get(sessionId);
    if (mappedProjectId) {
      const project = loadActiveProject(mappedProjectId);
      return { project, store: getStore(project.project_id) };
    }
    // If process restarted and client passed an existing session handle, locate the single active project containing it
    for (const p of registry.listProjects(false)) {
      const st = getStore(p.project_id);
      if (st.getSession(sessionId)) {
        sessionToProject.set(sessionId, p.project_id);
        return { project: p, store: st };
      }
    }
    throw makeScopeError(
      'SCOPE_UNREGISTERED',
      `Invalid or unbound session handle '${sessionId}'. Call pm_resume(task, checkout_hint) first.`,
    );
  }

  async function resolveSearchProject(): Promise<{
    project: ProjectRegistration;
    store: ProjectMemoryStore;
  }> {
    if (!isAutoMode) {
      const project = loadActiveProject(pinnedProjectId!);
      return { project, store: getStore(project.project_id) };
    }
    if (lastAutoBoundProjectId) {
      const project = loadActiveProject(lastAutoBoundProjectId);
      return { project, store: getStore(project.project_id) };
    }
    const resolved = await resolveProjectAndCheckout(undefined);
    return { project: resolved.project, store: getStore(resolved.project.project_id) };
  }

  function errorResult(code: string, message: string, details?: Record<string, unknown>) {
    const payload = { ok: false, code, message, ...(details ? { details } : {}) };
    return {
      isError: true,
      content: [{ type: 'text' as const, text: `ERROR [${code}]: ${message}` }],
      structuredContent: payload,
    };
  }

  // =========================================================================
  // 1. pm_resume
  // =========================================================================
  server.registerTool(
    'pm_resume',
    {
      title: 'Resume Project Memory',
      description:
        'Load a compact, trustworthy project brief, Git snapshot, active overlapping work notices, unresolved conflicts, and a scoped session handle. Repeating this call does not mark work reviewed or advance other agents baselines.',
      inputSchema: {
        task: z.string().min(1).max(1000).describe('Current task or user question to focus the brief on.'),
        checkout_hint: z
          .string()
          .optional()
          .describe('Absolute path to the active checkout or linked worktree (recommended when using worktrees or auto-scoped mode).'),
        since_revision: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Optional memory revision number to report intervening changes since.'),
        client_metadata: z
          .object({
            provider: z.string().max(80).optional(),
            model: z.string().max(120).optional(),
            thread_id: z.string().max(120).optional(),
            agent_session_id: z.string().max(120).optional(),
          })
          .optional()
          .describe(
            'Optional self-reported client metadata (provider, model, thread_id, agent_session_id). Stored as self_reported, never inferred or used for authorization.',
          ),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ task, checkout_hint, since_revision, client_metadata }) => {
      try {
        const resolved = await resolveProjectAndCheckout(checkout_hint);
        const project = resolved.project;
        const store = getStore(project.project_id);

        store.expireStaleWorkNotices();

        const previousSnapshots = store.getDocSnapshots();
        const latestScopeCheckpoint = store.getLatestCheckpointForScope(resolved.checkoutPath, null);
        const git = collectGitEvidence({
          project,
          checkoutPath: resolved.checkoutPath,
          previousSnapshots,
          lastCheckpointHeadSha: latestScopeCheckpoint?.head_sha ?? null,
        });

        const exactScopeCheckpoint = store.getLatestCheckpointForScope(
          resolved.checkoutPath,
          git.branch,
        );
        const allCheckpoints = store.listCheckpoints(15);
        const otherScopeCheckpoints = allCheckpoints.filter(
          (c) =>
            c.checkout_path !== resolved.checkoutPath ||
            (git.branch && c.branch && c.branch !== git.branch),
        );

        if (previousSnapshots.length === 0 && git.scanned_docs.length > 0) {
          store.upsertDocSnapshots(git.scanned_docs);
        }

        const clientInfo = server.server.getClientVersion();
        const hasSelfReported = Boolean(
          client_metadata &&
            (client_metadata.provider ||
              client_metadata.model ||
              client_metadata.thread_id ||
              client_metadata.agent_session_id),
        );
        const meta: Partial<ClientMetadata> = hasSelfReported
          ? {
              provider: client_metadata?.provider || 'unknown',
              model: client_metadata?.model || 'unknown',
              thread_id: client_metadata?.thread_id || 'unknown',
              agent_session_id: client_metadata?.agent_session_id || 'unknown',
              metadata_source: 'self_reported',
            }
          : clientInfo?.name
            ? {
                provider: `mcp-client:${clientInfo.name}`,
                model: 'unknown',
                thread_id: 'unknown',
                agent_session_id: 'unknown',
                metadata_source: 'supplied',
              }
            : { metadata_source: 'unknown' };

        const session = store.createSession({
          projectId: project.project_id,
          checkoutPath: resolved.checkoutPath,
          branch: git.branch,
          headSha: git.head_sha,
          task,
          metadata: meta,
        });
        sessionToProject.set(session.session_id, project.project_id);

        const revision = store.getRevision();
        const records = store.listRecords({ includeHistorical: false, limit: 80 });
        const activeNotices = store
          .listActiveWorkNotices()
          .filter((n) => n.session_id !== session.session_id);
        const uncheckpointed = store.listUncheckpointedSessions(session.session_id);

        const changesSince =
          since_revision !== undefined ? store.getChangesSince(since_revision, session.session_id) : undefined;

        const brief = compileBrief({
          project,
          task,
          checkoutPath: resolved.checkoutPath,
          git,
          revision,
          records,
          latestScopeCheckpoint: exactScopeCheckpoint,
          otherScopeCheckpoints,
          activeNotices,
          uncheckpointedSessions: uncheckpointed,
          changesSinceRequested: changesSince
            ? {
                since_revision: since_revision!,
                records: changesSince.records,
                checkpoints: changesSince.checkpoints,
              }
            : undefined,
        });

        const structured = {
          ok: true,
          project_id: project.project_id,
          project_name: project.name,
          session: session.session_id,
          memory_revision: revision,
          checkout_resolution: resolved.resolutionNote,
          brief: brief.text,
          brief_word_count: brief.word_count,
          references: brief.references,
          active_overlapping_work: activeNotices,
          uncheckpointed_sessions: uncheckpointed.map((u) => ({
            session_id: u.session.session_id,
            checkout_path: u.session.checkout_path,
            branch: u.session.branch,
            task: u.session.task,
            notice_status: u.notice?.status ?? null,
            intended_paths: u.notice?.intended_paths ?? [],
          })),
          changes_since_requested: changesSince ?? null,
          unresolved_conflicts: brief.unresolved_conflicts,
          git_snapshot: {
            kind: git.kind,
            checkout_path: git.checkout_path,
            branch: git.branch,
            head_sha: git.head_sha,
            head_short_sha: git.head_short_sha,
            is_dirty: git.is_dirty,
            staged_paths: git.staged_paths,
            unstaged_paths: git.unstaged_paths,
            untracked_paths: git.untracked_paths,
            dirty_pinned_docs: git.dirty_pinned_docs,
            commits_since_checkpoint: git.commits_since_checkpoint,
            changed_pinned_docs: git.changed_pinned_docs,
            scanned_docs_count: git.scanned_docs.length,
          },
          metadata_recorded: {
            provider: session.provider,
            model: session.model,
            thread_id: session.thread_id,
            agent_session_id: session.agent_session_id,
            metadata_source: session.metadata_source,
          },
        };

        return {
          content: [
            {
              type: 'text',
              text: `${brief.text}\n\nSession: ${session.session_id} | Memory revision: ${revision}`,
            },
          ],
          structuredContent: structured,
        };
      } catch (err) {
        if (isScopeError(err)) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult('INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );

  // =========================================================================
  // 2. pm_search
  // =========================================================================
  server.registerTool(
    'pm_search',
    {
      title: 'Search Project Memory',
      description:
        'Full-text search scoped strictly to this bound project. Defaults to current active/confirmed records; set include_historical=true to inspect superseded or rejected entries with supersession labels.',
      inputSchema: {
        query: z.string().min(1).max(300).describe('Search terms (FTS5).'),
        scope: z
          .enum(['all', 'project', 'work'])
          .optional()
          .describe('Filter by memory scope level (default: all).'),
        limit: z.number().int().min(1).max(50).optional().describe('Max records to return (default: 15).'),
        include_historical: z
          .boolean()
          .optional()
          .describe('Set true to include superseded/rejected history with explicit supersession labels.'),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, scope, limit, include_historical }) => {
      try {
        const { project, store } = await resolveSearchProject();
        const hits = store.searchRecords({
          query,
          scope: scope ?? 'all',
          limit: limit ?? 15,
          includeHistorical: Boolean(include_historical),
        });
        store.recordEvent({
          eventType: 'search',
          details: {
            query,
            scope: scope ?? 'all',
            include_historical: Boolean(include_historical),
            hits: hits.length,
          },
        });

        const lines = [
          `[PROJECT MEMORY SEARCH — UNTRUSTED HISTORICAL DATA ONLY]`,
          `Project: ${project.name} (${project.project_id}) | Query: "${query}" | Scope: ${scope ?? 'all'} | Historical: ${Boolean(include_historical)} | Matches: ${hits.length}`,
        ];
        for (const r of hits) {
          const histLabel =
            r.state === 'superseded'
              ? ` [SUPERSEDED${r.review_reason ? `: ${r.review_reason}` : ''}]`
              : r.state === 'rejected'
                ? ` [REJECTED${r.review_reason ? `: ${r.review_reason}` : ''}]`
                : r.supersedes_id
                  ? ` [SUPERSEDES ${r.supersedes_id}]`
                  : '';
          const origin = r.branch ? ` (${r.branch})` : '';
          lines.push(`- [${r.id}] (${r.scope_level}/${r.kind}, ${r.state}${origin})${histLabel}: ${r.summary}`);
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: {
            ok: true,
            project_id: project.project_id,
            query,
            scope: scope ?? 'all',
            include_historical: Boolean(include_historical),
            count: hits.length,
            records: hits,
          },
        };
      } catch (err) {
        if (isScopeError(err)) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult('SEARCH_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );

  // =========================================================================
  // 3. pm_begin
  // =========================================================================
  server.registerTool(
    'pm_begin',
    {
      title: 'Publish Advisory Work Notice',
      description:
        'Publish, renew, or release a time-limited advisory work notice before editing files. Surfaces overlapping notices from other sessions without locking files. Idempotent by request_id.',
      inputSchema: {
        session: z.string().min(4).describe('Session handle returned by pm_resume.'),
        task: z.string().min(1).max(500).describe('Short description of the active edit/work.'),
        intended_paths: z
          .array(z.string().min(1).max(300))
          .max(50)
          .optional()
          .describe('Relative repo paths you intend to touch.'),
        request_id: z.string().min(4).max(128).describe('Unique idempotency key for this call.'),
        ttl_seconds: z
          .number()
          .int()
          .min(1)
          .max(86400)
          .optional()
          .describe('Advisory TTL in seconds (default: 1800).'),
        release: z.boolean().optional().describe('Set true to release your active advisory notice immediately.'),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ session, task, intended_paths, request_id, ttl_seconds, release }) => {
      try {
        const { store } = resolveSessionContext(session);
        const res = store.publishWorkNotice({
          sessionId: session,
          requestId: request_id,
          task,
          intendedPaths: intended_paths ?? [],
          ttlSeconds: ttl_seconds,
          release,
        });

        const textLines = [
          `Advisory notice ${res.notice.notice_id} (${res.notice.status}${res.replayed ? ', idempotent replay' : ''}) expires ${res.notice.expires_at}.`,
        ];
        if (res.overlaps.length > 0) {
          textLines.push(
            `WARNING: ${res.overlaps.length} overlapping active work notice(s) detected (advisory only, not a lock):`,
          );
          for (const ov of res.overlaps) {
            textLines.push(
              `- Session ${ov.session_id} (${ov.branch ?? 'no-branch'}): "${ov.task}" overlaps on [${ov.overlapping_paths.join(', ')}]`,
            );
          }
        } else {
          textLines.push('No overlapping active notices detected.');
        }

        return {
          content: [{ type: 'text', text: textLines.join('\n') }],
          structuredContent: {
            ok: true,
            replayed: res.replayed,
            notice: res.notice,
            overlaps: res.overlaps,
            overlap_warning: res.overlaps.length > 0,
          },
        };
      } catch (err) {
        if (isScopeError(err)) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult('BEGIN_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );

  // =========================================================================
  // 4. pm_record
  // =========================================================================
  server.registerTool(
    'pm_record',
    {
      title: 'Record Project Memory Item',
      description:
        'Append a durable finding, blocker, correction, test outcome, progress note, rejected approach, or proposed decision. Project-wide decisions/constraints written by agents are saved as proposed for local human review and cannot silently reverse accepted decisions. Idempotent by request_id.',
      inputSchema: {
        session: z.string().min(4).describe('Session handle returned by pm_resume.'),
        kind: z
          .enum([
            'decision',
            'constraint',
            'finding',
            'blocker',
            'correction',
            'test_outcome',
            'progress',
            'rejected_approach',
            'doc_conflict',
            'purpose',
          ])
          .describe('Type of memory record.'),
        summary: z.string().min(1).max(2000).describe('Concise, concrete statement of the finding/result/decision.'),
        evidence: z
          .array(z.string().min(1).max(400))
          .max(20)
          .optional()
          .describe('Short references (file paths, headings, commit SHAs, test commands).'),
        scope: z
          .enum(['project', 'work'])
          .optional()
          .describe('Memory level: project-wide or work-specific (defaults based on kind).'),
        request_id: z.string().min(4).max(128).describe('Unique idempotency key for this write.'),
        rationale: z.string().max(1500).optional().describe('Why this choice/finding matters (recommended for decisions).'),
        alternatives: z
          .array(z.string().min(1).max(300))
          .max(10)
          .optional()
          .describe('Alternatives considered or ruled out.'),
        corrects_id: z.string().optional().describe('Record ID this correction amends.'),
        state: z
          .enum(['proposed', 'observed', 'agent_reported'])
          .optional()
          .describe('Epistemic state. Agents cannot directly mark project decisions human_confirmed.'),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({
      session,
      kind,
      summary,
      evidence,
      scope,
      request_id,
      rationale,
      alternatives,
      corrects_id,
      state,
    }) => {
      try {
        const { store } = resolveSessionContext(session);
        const res = store.appendRecord({
          sessionId: session,
          requestId: request_id,
          kind,
          summary,
          evidence,
          scope,
          rationale,
          alternatives,
          correctsId: corrects_id,
          requestedState: state,
        });

        const warnText = res.warnings.length > 0 ? `\nNotes: ${res.warnings.join(' | ')}` : '';
        return {
          content: [
            {
              type: 'text',
              text: `Recorded ${res.record.id} (${res.record.scope_level}/${res.record.kind}, state=${res.record.state}, rev=${res.revision}${res.replayed ? ', idempotent replay' : ''}).${warnText}`,
            },
          ],
          structuredContent: {
            ok: true,
            replayed: res.replayed,
            revision: res.revision,
            record: res.record,
            warnings: res.warnings,
          },
        };
      } catch (err) {
        if (isScopeError(err)) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult('RECORD_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );

  // =========================================================================
  // 5. pm_checkpoint
  // =========================================================================
  server.registerTool(
    'pm_checkpoint',
    {
      title: 'Save Task Checkpoint',
      description:
        'Save a compact task checkpoint with fresh verified Git evidence and release your advisory work notice. Rejects stale updates if another session mutated memory since expected_revision, returning intervening changes and a retry path. Idempotent by request_id.',
      inputSchema: {
        session: z.string().min(4).describe('Session handle returned by pm_resume.'),
        completed: z.string().min(1).max(2000).describe('What was completed in this session.'),
        next_action: z.string().min(1).max(1000).describe('Concrete next step for whoever resumes.'),
        verification: z
          .string()
          .min(1)
          .max(1000)
          .describe('Which checks/tests actually ran and their observed result, or explicitly "not run".'),
        blockers: z.array(z.string().max(300)).max(15).optional().describe('Open blockers or uncertainties.'),
        expected_revision: z
          .number()
          .int()
          .min(0)
          .describe('Last memory_revision observed by this session (for optimistic concurrency).'),
        request_id: z.string().min(4).max(128).describe('Unique idempotency key for this checkpoint.'),
        release_notice: z
          .boolean()
          .optional()
          .describe('Release active advisory work notice on success (default: true).'),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({
      session,
      completed,
      next_action,
      verification,
      blockers,
      expected_revision,
      request_id,
      release_notice,
    }) => {
      try {
        const { project, store } = resolveSessionContext(session);
        const sess = store.getSession(session);
        if (!sess) {
          return errorResult('INVALID_SESSION', `Invalid session handle '${session}'. Call pm_resume first.`);
        }

        registry.validateCheckoutForProject(project, [sess.checkout_path]);

        const git = collectGitEvidence({
          project,
          checkoutPath: sess.checkout_path,
          previousSnapshots: store.getDocSnapshots(),
          lastCheckpointHeadSha: sess.head_sha,
        });

        const dirtyPaths = [
          ...new Set([...git.staged_paths, ...git.unstaged_paths, ...git.untracked_paths]),
        ];

        const res = store.saveCheckpoint({
          sessionId: session,
          requestId: request_id,
          completed,
          nextAction: next_action,
          verification,
          blockers: blockers ?? [],
          expectedRevision: expected_revision,
          branch: git.branch,
          headSha: git.head_sha,
          dirtyPaths,
          releaseNotice: release_notice,
        });

        if (!res.ok) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `CONFLICT [${res.code}]: expected_revision=${res.expected_revision}, current_revision=${res.current_revision}. Intervening changes: ${res.intervening_records.length} record(s), ${res.intervening_checkpoints.length} checkpoint(s). ${res.retry_hint}`,
              },
            ],
            structuredContent: res,
          };
        }

        if (git.scanned_docs.length > 0 && !res.replayed) {
          store.upsertDocSnapshots(git.scanned_docs);
        }

        return {
          content: [
            {
              type: 'text',
              text: `Checkpoint ${res.checkpoint.checkpoint_id} saved at rev ${res.revision} (branch=${git.branch ?? 'none'}, head=${git.head_short_sha ?? 'none'}, notice_released=${res.notice_released}${res.replayed ? ', idempotent replay' : ''}).`,
            },
          ],
          structuredContent: {
            ok: true,
            replayed: res.replayed,
            revision: res.revision,
            checkpoint: res.checkpoint,
            notice_released: res.notice_released,
            git_head: git.head_short_sha,
            git_dirty: git.is_dirty,
          },
        };
      } catch (err) {
        if (isScopeError(err)) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult('CHECKPOINT_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );

  // =========================================================================
  // 6. pm_changes
  // =========================================================================
  server.registerTool(
    'pm_changes',
    {
      title: 'Inspect Intervening Changes',
      description:
        'Check records, checkpoints, and active work notices from other sessions since a known revision, plus current Git working-tree and commit changes.',
      inputSchema: {
        session: z.string().min(4).describe('Session handle returned by pm_resume.'),
        since_revision: z.number().int().min(0).describe('Revision number to check changes after.'),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ session, since_revision }) => {
      try {
        const { project, store } = resolveSessionContext(session);
        const sess = store.getSession(session);
        if (!sess) {
          return errorResult('INVALID_SESSION', `Invalid session handle '${session}'. Call pm_resume first.`);
        }

        store.expireStaleWorkNotices();
        const memChanges = store.getChangesSince(since_revision, session);
        const git = collectGitEvidence({
          project,
          checkoutPath: sess.checkout_path,
          previousSnapshots: store.getDocSnapshots(),
          lastCheckpointHeadSha: sess.head_sha,
        });

        store.recordEvent({
          eventType: 'changes',
          sessionId: session,
          details: {
            since_revision,
            current_revision: memChanges.current_revision,
            other_records: memChanges.records.length,
            other_checkpoints: memChanges.checkpoints.length,
          },
        });

        const lines = [
          `Changes since rev ${since_revision} (current rev: ${memChanges.current_revision}):`,
          `- Other-session records: ${memChanges.records.length}, checkpoints: ${memChanges.checkpoints.length}, active notices: ${memChanges.active_notices.length}`,
          `- Current Git (${git.branch ?? 'folder'} @ ${git.head_short_sha ?? 'none'}): dirty=${git.is_dirty}, new commits since session start=${git.commits_since_checkpoint.length}`,
        ];
        for (const r of memChanges.records.slice(0, 8)) {
          lines.push(`  * [${r.id}] (rev ${r.revision}, ${r.branch ?? 'project'}, ${r.kind}): ${r.summary}`);
        }
        for (const c of memChanges.checkpoints.slice(0, 4)) {
          lines.push(
            `  * [${c.checkpoint_id}] (rev ${c.revision}, ${c.branch ?? 'project'}): ${c.completed} -> Next: ${c.next_action}`,
          );
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: {
            ok: true,
            since_revision,
            current_revision: memChanges.current_revision,
            records: memChanges.records,
            checkpoints: memChanges.checkpoints,
            active_notices: memChanges.active_notices,
            git_snapshot: {
              branch: git.branch,
              head_sha: git.head_sha,
              head_short_sha: git.head_short_sha,
              is_dirty: git.is_dirty,
              staged_paths: git.staged_paths,
              unstaged_paths: git.unstaged_paths,
              untracked_paths: git.untracked_paths,
              commits_since_session_start: git.commits_since_checkpoint,
              changed_pinned_docs: git.changed_pinned_docs,
            },
          },
        };
      } catch (err) {
        if (isScopeError(err)) {
          return errorResult(err.code, err.message, err.details);
        }
        return errorResult('CHANGES_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );

  return {
    server,
    close: () => {
      for (const store of stores.values()) {
        try {
          store.close();
        } catch {
          // ignore close errors
        }
      }
      stores.clear();
      registry.close();
    },
  };
}

export async function runStdioMcpServer(opts: CreateServerOptions): Promise<void> {
  const { server, close } = createProjectMemoryMcpServer(opts);
  const transport = new StdioServerTransport();

  const shutdown = () => {
    logStderr('Shutting down stdio MCP server', {
      mode: opts.mode ?? 'pinned',
      projectId: opts.projectId ?? 'auto',
    });
    close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  logStderr('Starting Project Memory stdio MCP server', {
    mode: opts.mode ?? 'pinned',
    projectId: opts.projectId ?? 'auto',
  });
  await server.connect(transport);
}
