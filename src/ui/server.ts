import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { compileBrief } from '../brief/compiler.js';
import { buildT3AutoConfig, buildT3Config, resolveStableNodePath } from '../config/t3.js';
import { ProjectRegistry } from '../db/registry.js';
import { ProjectMemoryStore } from '../db/store.js';
import { collectGitEvidence } from '../git/evidence.js';
import { listGitWorktrees } from '../git/identity.js';
import { getAppHome, getPackageRoot, getProjectDbPath, getRegistryDbPath } from '../paths.js';
import { HttpMcpRouter } from '../mcp/http.js';
import {
  applyInstructionEdits,
  planInstructionEdits,
  type InstructionRouteGroup,
} from '../policy/instructions.js';
import type { ProjectKind, RecordKind } from '../types.js';
import { renderUiHtml } from './page.js';

export interface StartUiServerOptions {
  port?: number;
  host?: string;
  enableMcp?: boolean;
}

export interface RunningUiServer {
  server: http.Server;
  url: string;
  mcpUrl: string | null;
  port: number;
  token: string;
  getActiveMcpSessions: () => number;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 256 * 1024;

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('Expected JSON object body'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function isAllowedLoopbackOrigin(origin: string | undefined, expectedPort: number): boolean {
  if (!origin) return true;
  return (
    origin === `http://127.0.0.1:${expectedPort}` ||
    origin === `http://localhost:${expectedPort}`
  );
}

function withProjectSummary(registry: ProjectRegistry) {
  const projects = registry.listProjects(false);
  return projects.map((p) => {
    const store = new ProjectMemoryStore(p.project_id);
    try {
      store.expireStaleWorkNotices();
      const proposedCount = store.listRecords({ state: 'proposed', limit: 200 }).length;
      const activeNotices = store.listActiveWorkNotices();
      const revision = store.getRevision();
      const rootExists = fs.existsSync(p.primary_root);
      const worktrees = p.kind === 'git' && rootExists ? listGitWorktrees(p.primary_root) : [p.primary_root];
      return {
        ...p,
        root_exists: rootExists,
        revision,
        proposed_count: proposedCount,
        active_notices_count: activeNotices.length,
        worktrees,
      };
    } finally {
      store.close();
    }
  });
}

export async function startUiServer(opts: StartUiServerOptions = {}): Promise<RunningUiServer> {
  const host = opts.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`Refusing to bind Project Memory UI to non-loopback host: ${host}`);
  }
  const requestedPort = opts.port ?? 4789;
  const enableMcp = opts.enableMcp !== false;
  const mcpRouter = enableMcp ? new HttpMcpRouter() : null;
  const startedAtMs = Date.now();
  const csrfToken = crypto.randomBytes(24).toString('hex');
  let boundPort = requestedPort;

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`);
      const pathname = urlObj.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Streamable HTTP MCP endpoint (/mcp)
      if (mcpRouter && pathname === '/mcp') {
        await mcpRouter.handleRequest(req, res, boundPort);
        return;
      }

      // Lightweight daemon health endpoint (GET /health)
      if (pathname === '/health' && method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          service: 'rememory',
          pid: process.pid,
          port: boundPort,
          ui_url: `http://${host}:${boundPort}`,
          mcp_endpoint: mcpRouter ? `http://${host}:${boundPort}/mcp` : null,
          active_mcp_sessions: mcpRouter ? mcpRouter.activeSessionCount : 0,
          uptime_seconds: Math.floor((Date.now() - startedAtMs) / 1000),
          data_dir: getAppHome(),
        });
        return;
      }

      // Enforce loopback Origin check on all API requests
      if (pathname.startsWith('/api/')) {
        if (!isAllowedLoopbackOrigin(req.headers.origin, boundPort)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
          return;
        }
        // Require CSRF token header for all mutating endpoints
        if (method !== 'GET' && method !== 'HEAD') {
          const headerToken = req.headers['x-pm-token'];
          if (headerToken !== csrfToken) {
            sendJson(res, 403, { ok: false, error: 'Missing or invalid X-PM-Token' });
            return;
          }
        }
      }

      // Serve main single-page web app
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = renderUiHtml({ csrfToken, appHome: getAppHome() });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none';",
        });
        res.end(html);
        return;
      }

      if (pathname === '/api/health' && method === 'GET') {
        const gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
        const appHome = getAppHome();
        const homeStat = fs.existsSync(appHome) ? fs.statSync(appHome) : null;
        sendJson(res, 200, {
          ok: true,
          node_version: process.version,
          node_path: resolveStableNodePath(),
          git_version: gitVersion,
          cli_entry: path.join(getPackageRoot(), 'dist', 'cli.js'),
          data_dir: appHome,
          data_dir_mode: homeStat ? (homeStat.mode & 0o777).toString(8) : 'missing',
          registry_db: getRegistryDbPath(),
          pid: process.pid,
          mcp_endpoint: mcpRouter ? `http://${host}:${boundPort}/mcp` : null,
          active_mcp_sessions: mcpRouter ? mcpRouter.activeSessionCount : 0,
          uptime_seconds: Math.floor((Date.now() - startedAtMs) / 1000),
        });
        return;
      }

      const registry = new ProjectRegistry();
      try {
        // List projects
        if (pathname === '/api/projects' && method === 'GET') {
          sendJson(res, 200, { ok: true, projects: withProjectSummary(registry) });
          return;
        }

        // Register a project (supports dryRun)
        if (pathname === '/api/projects/register' && method === 'POST') {
          const body = await readJsonBody(req);
          const targetPath = String(body.targetPath ?? '').trim();
          if (!targetPath) {
            sendJson(res, 400, { ok: false, error: 'targetPath is required' });
            return;
          }
          const kindRaw = body.kind ? String(body.kind) : undefined;
          const kind = kindRaw === 'git' || kindRaw === 'folder' ? (kindRaw as ProjectKind) : undefined;
          const approvedRoots = Array.isArray(body.approvedRoots)
            ? body.approvedRoots.map(String).filter(Boolean)
            : [];
          const pinnedDocs = Array.isArray(body.pinnedDocs)
            ? body.pinnedDocs.map(String).filter(Boolean)
            : [];
          const autoPinReadme = body.autoPinReadme === true;
          if (autoPinReadme && fs.existsSync(path.join(path.resolve(targetPath), 'README.md')) && !pinnedDocs.includes('README.md')) {
            pinnedDocs.push('README.md');
          }
          const dryRun = Boolean(body.dryRun);
          const installAgentsMd = body.installAgentsMd === true;
          const installGeminiMd = body.installGeminiMd === true;

          const result = registry.registerProject({
            targetPath,
            name: body.name ? String(body.name) : undefined,
            kind,
            approvedRoots,
            pinnedDocs,
            dryRun,
          });

          let instructionEdits: ReturnType<typeof planInstructionEdits> = [];
          if (installAgentsMd || installGeminiMd) {
            const routes: InstructionRouteGroup = installGeminiMd ? 'antigravity' : 'codex';
            instructionEdits = planInstructionEdits({
              project: result.project,
              targetRepoPath: result.project.primary_root,
              routes,
              rollback: false,
            });
            if (!result.dryRun) {
              applyInstructionEdits(instructionEdits);
            }
          }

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

          sendJson(res, 200, { ok: true, ...result, instructionEdits });
          return;
        }

        // Project-specific routes: /api/projects/:projectId/...
        const projMatch = /^\/api\/projects\/([a-z0-9_-]{4,64})(?:\/(.+))?$/.exec(pathname);
        if (!projMatch) {
          sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
          return;
        }
        const projectId = projMatch[1]!;
        const subRoute = projMatch[2] ?? '';
        const project = registry.getProject(projectId);
        if (!project || project.status !== 'active') {
          sendJson(res, 404, { ok: false, error: `Project not found or inactive: ${projectId}` });
          return;
        }

        // GET /api/projects/:id/overview?checkout=...&task=...
        if (subRoute === 'overview' && method === 'GET') {
          const checkoutParam = urlObj.searchParams.get('checkout')?.trim() || project.primary_root;
          const taskParam = urlObj.searchParams.get('task')?.trim() || 'Inspect current project state';
          const validated = registry.validateCheckoutForProject(project, [checkoutParam]);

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
            const allCheckpoints = store.listCheckpoints(30);
            const otherCheckpoints = allCheckpoints.filter(
              (c) =>
                c.checkout_path !== validated.checkoutPath ||
                (git.branch && c.branch && c.branch !== git.branch),
            );
            const records = store.listRecords({ includeHistorical: true, limit: 200 });
            const activeNotices = store.listActiveWorkNotices();
            const uncheckpointed = store.listUncheckpointedSessions();
            const revision = store.getRevision();

            const brief = compileBrief({
              project,
              task: taskParam,
              checkoutPath: validated.checkoutPath,
              git,
              revision,
              records: records.filter((r) => r.state !== 'rejected' && r.state !== 'superseded'),
              latestScopeCheckpoint: exactCheckpoint,
              otherScopeCheckpoints: otherCheckpoints,
              activeNotices,
              uncheckpointedSessions: uncheckpointed,
            });

            const worktrees =
              project.kind === 'git' && fs.existsSync(project.primary_root)
                ? listGitWorktrees(project.primary_root)
                : [project.primary_root];

            sendJson(res, 200, {
              ok: true,
              project,
              db_path: getProjectDbPath(project.project_id),
              revision,
              worktrees,
              selected_checkout: validated.checkoutPath,
              brief,
              git,
              latest_scope_checkpoint: exactCheckpoint,
              checkpoints: allCheckpoints,
              records,
              active_notices: activeNotices,
              uncheckpointed_sessions: uncheckpointed,
              events: store.listEvents(60),
              route_diagnostics: store.getRouteDiagnostics(),
              t3_auto_config: buildT3AutoConfig(),
              t3_config: buildT3Config(project),
            });
          } finally {
            store.close();
          }
          return;
        }

        // GET /api/projects/:id/search?q=...&scope=...&historical=true|false
        if (subRoute === 'search' && method === 'GET') {
          const query = urlObj.searchParams.get('q') ?? '';
          const scopeRaw = urlObj.searchParams.get('scope') ?? 'all';
          const scope = scopeRaw === 'project' || scopeRaw === 'work' ? scopeRaw : 'all';
          const includeHistorical = urlObj.searchParams.get('historical') === 'true';
          const limit = Number.parseInt(urlObj.searchParams.get('limit') ?? '30', 10);
          const store = new ProjectMemoryStore(project.project_id);
          try {
            const records = store.searchRecords({ query, scope, limit, includeHistorical });
            sendJson(res, 200, { ok: true, count: records.length, records });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/records (local human entry -> human_confirmed for project-wide or work)
        if (subRoute === 'records' && method === 'POST') {
          const body = await readJsonBody(req);
          const summary = String(body.summary ?? '').trim();
          const kind = String(body.kind ?? 'decision') as RecordKind;
          if (!summary) {
            sendJson(res, 400, { ok: false, error: 'summary is required' });
            return;
          }
          const scope = body.scope === 'work' ? 'work' : body.scope === 'project' ? 'project' : undefined;
          const rationale = body.rationale ? String(body.rationale).trim() : undefined;
          const alternatives = Array.isArray(body.alternatives)
            ? body.alternatives.map(String).map((s) => s.trim()).filter(Boolean)
            : [];
          const evidence = Array.isArray(body.evidence)
            ? body.evidence.map(String).map((s) => s.trim()).filter(Boolean)
            : [];

          const store = new ProjectMemoryStore(project.project_id);
          try {
            const result = store.appendRecord({
              sessionId: null,
              requestId: `ui_human_${crypto.randomBytes(8).toString('hex')}`,
              kind,
              summary,
              rationale,
              alternatives,
              evidence,
              scope,
              checkoutPath: project.primary_root,
              allowHumanConfirmed: true,
            });
            sendJson(res, 200, { ok: true, ...result });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/review/accept
        if (subRoute === 'review/accept' && method === 'POST') {
          const body = await readJsonBody(req);
          const recordId = String(body.recordId ?? '').trim();
          if (!recordId) {
            sendJson(res, 400, { ok: false, error: 'recordId is required' });
            return;
          }
          const store = new ProjectMemoryStore(project.project_id);
          try {
            const updated = store.reviewAccept(recordId, body.reason ? String(body.reason) : undefined);
            sendJson(res, 200, { ok: true, record: updated });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/review/reject
        if (subRoute === 'review/reject' && method === 'POST') {
          const body = await readJsonBody(req);
          const recordId = String(body.recordId ?? '').trim();
          if (!recordId) {
            sendJson(res, 400, { ok: false, error: 'recordId is required' });
            return;
          }
          const store = new ProjectMemoryStore(project.project_id);
          try {
            const updated = store.reviewReject(recordId, body.reason ? String(body.reason) : undefined);
            sendJson(res, 200, { ok: true, record: updated });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/review/supersede
        if (subRoute === 'review/supersede' && method === 'POST') {
          const body = await readJsonBody(req);
          const oldRecordId = String(body.oldRecordId ?? '').trim();
          const newRecordId = String(body.newRecordId ?? '').trim();
          if (!oldRecordId || !newRecordId) {
            sendJson(res, 400, { ok: false, error: 'oldRecordId and newRecordId are required' });
            return;
          }
          const store = new ProjectMemoryStore(project.project_id);
          try {
            const resObj = store.reviewSupersede(oldRecordId, newRecordId, body.reason ? String(body.reason) : undefined);
            sendJson(res, 200, { ok: true, ...resObj });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/review/correct
        if (subRoute === 'review/correct' && method === 'POST') {
          const body = await readJsonBody(req);
          const recordId = String(body.recordId ?? '').trim();
          const summary = String(body.summary ?? '').trim();
          if (!recordId || !summary) {
            sendJson(res, 400, { ok: false, error: 'recordId and summary are required' });
            return;
          }
          const store = new ProjectMemoryStore(project.project_id);
          try {
            const rec = store.correctRecord(
              recordId,
              summary,
              body.rationale ? String(body.rationale) : undefined,
            );
            sendJson(res, 200, { ok: true, record: rec });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/review/purge
        if (subRoute === 'review/purge' && method === 'POST') {
          const body = await readJsonBody(req);
          const recordId = String(body.recordId ?? '').trim();
          const reason = String(body.reason ?? 'local sensitive data removal').trim();
          if (!recordId) {
            sendJson(res, 400, { ok: false, error: 'recordId is required' });
            return;
          }
          const store = new ProjectMemoryStore(project.project_id);
          try {
            const result = store.purgeRecord(recordId, reason);
            sendJson(res, 200, { ok: true, ...result });
          } finally {
            store.close();
          }
          return;
        }

        // POST /api/projects/:id/authoritative-doc
        if (subRoute === 'authoritative-doc' && method === 'POST') {
          const body = await readJsonBody(req);
          const docPath = body.docPath ? String(body.docPath).trim() : null;
          const updated = registry.setAuthoritativeDoc(projectId, docPath);
          sendJson(res, 200, { ok: true, project: updated });
          return;
        }

        // POST /api/projects/:id/pin-doc
        if (subRoute === 'pin-doc' && method === 'POST') {
          const body = await readJsonBody(req);
          const docPath = String(body.docPath ?? '').trim();
          if (!docPath) {
            sendJson(res, 400, { ok: false, error: 'docPath is required' });
            return;
          }
          const updated = registry.addPinnedDoc(projectId, docPath);
          sendJson(res, 200, { ok: true, project: updated });
          return;
        }

        // POST /api/projects/:id/approve-root
        if (subRoute === 'approve-root' && method === 'POST') {
          const body = await readJsonBody(req);
          const rootPath = String(body.rootPath ?? '').trim();
          if (!rootPath) {
            sendJson(res, 400, { ok: false, error: 'rootPath is required' });
            return;
          }
          const updated = registry.addApprovedRoot(projectId, rootPath, body.label ? String(body.label) : 'approved');
          sendJson(res, 200, { ok: true, project: updated });
          return;
        }

        // POST /api/projects/:id/instructions (preview | install | rollback)
        if (subRoute === 'instructions' && method === 'POST') {
          const body = await readJsonBody(req);
          const routes = (String(body.routes ?? 'all') as InstructionRouteGroup);
          const mode = String(body.mode ?? 'preview');
          const targetRepoPath = project.primary_root;
          const edits = planInstructionEdits({
            project,
            targetRepoPath,
            routes,
            rollback: mode === 'rollback',
          });
          if (mode === 'install' || mode === 'rollback') {
            applyInstructionEdits(edits);
          }
          sendJson(res, 200, { ok: true, mode, edits });
          return;
        }

        // POST /api/projects/:id/backup
        if (subRoute === 'backup' && method === 'POST') {
          const backup = registry.backupProject(projectId);
          sendJson(res, 200, { ok: true, ...backup });
          return;
        }

        // POST /api/projects/:id/unregister
        if (subRoute === 'unregister' && method === 'POST') {
          const body = await readJsonBody(req);
          const resObj = registry.unregisterProject(projectId, {
            purgeData: Boolean(body.purgeData),
            dryRun: Boolean(body.dryRun),
          });
          sendJson(res, 200, { ok: true, ...resObj });
          return;
        }

        sendJson(res, 404, { ok: false, error: `Unknown project endpoint: ${subRoute}` });
      } finally {
        registry.close();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { ok: false, error: message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        boundPort = addr.port;
      }
      resolve();
    });
  });

  return {
    server,
    port: boundPort,
    url: `http://${host}:${boundPort}`,
    mcpUrl: mcpRouter ? `http://${host}:${boundPort}/mcp` : null,
    token: csrfToken,
    getActiveMcpSessions: () => (mcpRouter ? mcpRouter.activeSessionCount : 0),
    close: async () => {
      if (mcpRouter) {
        await mcpRouter.closeAll();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
