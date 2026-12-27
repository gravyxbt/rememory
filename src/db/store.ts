import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getProjectDbPath } from '../paths.js';
import { redactStringArray, redactText } from '../redaction.js';
import type {
  CheckpointRecord,
  ClientMetadata,
  DocSnapshot,
  EventRecord,
  MemoryRecord,
  RecordKind,
  RecordState,
  ScopeLevel,
  SessionRecord,
  WorkNotice,
} from '../types.js';
import { openSqliteDatabase, runInTransaction, runWithBusyRetry } from './sqlite.js';

export interface CreateSessionInput {
  projectId: string;
  checkoutPath: string;
  branch: string | null;
  headSha: string | null;
  task: string;
  metadata?: Partial<ClientMetadata>;
}

export interface PublishWorkNoticeInput {
  sessionId: string;
  requestId: string;
  task: string;
  intendedPaths: string[];
  ttlSeconds?: number;
  release?: boolean;
}

export interface PublishWorkNoticeResult {
  notice: WorkNotice;
  overlaps: Array<{
    notice_id: string;
    session_id: string;
    checkout_path: string;
    branch: string | null;
    task: string;
    overlapping_paths: string[];
    expires_at: string;
  }>;
  replayed: boolean;
}

export interface AppendRecordInput {
  sessionId: string | null;
  requestId: string;
  kind: RecordKind;
  summary: string;
  rationale?: string;
  alternatives?: string[];
  evidence?: string[];
  scope?: ScopeLevel;
  correctsId?: string;
  requestedState?: 'proposed' | 'observed' | 'agent_reported';
  checkoutPath?: string | null;
  branch?: string | null;
  headSha?: string | null;
  allowHumanConfirmed?: boolean;
}

export interface AppendRecordResult {
  record: MemoryRecord;
  revision: number;
  replayed: boolean;
  warnings: string[];
}

export interface SaveCheckpointInput {
  sessionId: string;
  requestId: string;
  completed: string;
  nextAction: string;
  verification: string;
  blockers?: string[];
  expectedRevision: number;
  branch: string | null;
  headSha: string | null;
  dirtyPaths: string[];
  releaseNotice?: boolean;
}

export type SaveCheckpointResult =
  | {
      ok: true;
      replayed: boolean;
      revision: number;
      checkpoint: CheckpointRecord;
      notice_released: boolean;
    }
  | {
      ok: false;
      code: 'CONFLICT_STALE_REVISION';
      expected_revision: number;
      current_revision: number;
      intervening_records: MemoryRecord[];
      intervening_checkpoints: CheckpointRecord[];
      retry_hint: string;
    };

export interface SearchOptions {
  query: string;
  scope?: 'all' | 'project' | 'work';
  limit?: number;
  includeHistorical?: boolean;
  checkoutPath?: string;
}

function normalizeMetadata(meta?: Partial<ClientMetadata>): ClientMetadata {
  const provider = meta?.provider?.trim() || 'unknown';
  const model = meta?.model?.trim() || 'unknown';
  const thread_id = meta?.thread_id?.trim() || 'unknown';
  const agent_session_id = meta?.agent_session_id?.trim() || 'unknown';
  const anyKnown =
    provider !== 'unknown' ||
    model !== 'unknown' ||
    thread_id !== 'unknown' ||
    agent_session_id !== 'unknown';
  const metadata_source = meta?.metadata_source ?? (anyKnown ? 'self_reported' : 'unknown');
  return { provider, model, thread_id, agent_session_id, metadata_source };
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/["'()*:^~+-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^(AND|OR|NOT|NEAR)$/i.test(t));
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

function pathsOverlap(a: string[], b: string[]): string[] {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const listA = a.map(norm).filter(Boolean);
  const listB = b.map(norm).filter(Boolean);
  const hits = new Set<string>();
  for (const pa of listA) {
    for (const pb of listB) {
      if (pa === pb || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`)) {
        hits.add(pa.length >= pb.length ? pa : pb);
      }
    }
  }
  return [...hits];
}

export class ProjectMemoryStore {
  private readonly db: DatabaseSync;
  public readonly projectId: string;

  constructor(projectId: string, dbPath: string = getProjectDbPath(projectId)) {
    this.projectId = projectId;
    this.db = openSqliteDatabase(dbPath, 'project');
  }

  close(): void {
    this.db.close();
  }

  getRevision(): number {
    return runWithBusyRetry(() => {
      const row = this.db
        .prepare("SELECT value FROM project_meta WHERE key = 'revision'")
        .get() as { value: string } | undefined;
      return row ? Number.parseInt(row.value, 10) : 0;
    });
  }

  private bumpRevisionLocked(now: string): number {
    const row = this.db
      .prepare("SELECT value FROM project_meta WHERE key = 'revision'")
      .get() as { value: string } | undefined;
    const next = (row ? Number.parseInt(row.value, 10) : 0) + 1;
    this.db
      .prepare(
        `INSERT INTO project_meta (key, value, updated_at) VALUES ('revision', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(String(next), now);
    return next;
  }

  private insertEventLocked(params: {
    revision: number;
    eventType: string;
    session?: SessionRecord | null;
    metadata?: ClientMetadata;
    checkoutPath?: string | null;
    branch?: string | null;
    status?: string;
    details?: Record<string, unknown>;
    now: string;
  }): void {
    const meta = params.metadata ?? (params.session
      ? {
          provider: params.session.provider,
          model: params.session.model,
          thread_id: params.session.thread_id,
          agent_session_id: params.session.agent_session_id,
          metadata_source: params.session.metadata_source,
        }
      : normalizeMetadata());
    const eventId = `evt_${crypto.randomBytes(8).toString('hex')}`;
    const detailsText = redactText(JSON.stringify(params.details ?? {})).text;
    this.db
      .prepare(
        `INSERT INTO events (
          event_id, revision, event_type, session_id,
          provider, model, thread_id, agent_session_id, metadata_source,
          checkout_path, branch, status, details_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        params.revision,
        params.eventType,
        params.session?.session_id ?? null,
        meta.provider,
        meta.model,
        meta.thread_id,
        meta.agent_session_id,
        meta.metadata_source,
        params.checkoutPath ?? params.session?.checkout_path ?? null,
        params.branch ?? params.session?.branch ?? null,
        params.status ?? 'ok',
        detailsText,
        params.now,
      );
  }

  createSession(input: CreateSessionInput): SessionRecord {
    const now = new Date().toISOString();
    const meta = normalizeMetadata(input.metadata);
    const sessionId = `ses_${crypto.randomBytes(10).toString('hex')}`;
    const safeTask = redactText(input.task).text;

    return runInTransaction(this.db, () => {
      const rev = this.getRevision();
      this.db
        .prepare(
          `INSERT INTO sessions (
            session_id, project_id, checkout_path, branch, head_sha,
            provider, model, thread_id, agent_session_id, metadata_source,
            task, created_at, last_seen_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          sessionId,
          input.projectId,
          input.checkoutPath,
          input.branch,
          input.headSha,
          meta.provider,
          meta.model,
          meta.thread_id,
          meta.agent_session_id,
          meta.metadata_source,
          safeTask,
          now,
          now,
        );

      const session = this.getSessionLocked(sessionId)!;
      this.insertEventLocked({
        revision: rev,
        eventType: 'resume',
        session,
        details: { task: safeTask },
        now,
      });
      return session;
    });
  }

  getSession(sessionId: string): SessionRecord | null {
    return runWithBusyRetry(() => this.getSessionLocked(sessionId));
  }

  private getSessionLocked(sessionId: string): SessionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      session_id: String(row.session_id),
      project_id: String(row.project_id),
      checkout_path: String(row.checkout_path),
      branch: row.branch ? String(row.branch) : null,
      head_sha: row.head_sha ? String(row.head_sha) : null,
      provider: String(row.provider),
      model: String(row.model),
      thread_id: String(row.thread_id),
      agent_session_id: String(row.agent_session_id),
      metadata_source: row.metadata_source as SessionRecord['metadata_source'],
      task: String(row.task),
      created_at: String(row.created_at),
      last_seen_at: String(row.last_seen_at),
      ended_at: row.ended_at ? String(row.ended_at) : null,
    };
  }

  expireStaleWorkNotices(nowIso: string = new Date().toISOString()): number {
    return runInTransaction(this.db, () => {
      const info = this.db
        .prepare(
          `UPDATE work_notices
           SET status = 'expired'
           WHERE status = 'active' AND expires_at <= ?`,
        )
        .run(nowIso);
      return Number(info.changes ?? 0);
    });
  }

  publishWorkNotice(input: PublishWorkNoticeInput): PublishWorkNoticeResult {
    const now = new Date().toISOString();
    const ttl = Math.max(1, Math.min(input.ttlSeconds ?? 1800, 86400));
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    const safeTask = redactText(input.task).text;
    const cleanPaths = [...new Set(input.intendedPaths.map((p) => p.replace(/\\/g, '/').trim()).filter(Boolean))];

    return runInTransaction(this.db, () => {
      const cached = this.db
        .prepare('SELECT response_json FROM idempotency_keys WHERE request_id = ?')
        .get(input.requestId) as { response_json: string } | undefined;
      if (cached) {
        const parsed = JSON.parse(cached.response_json) as PublishWorkNoticeResult;
        return { ...parsed, replayed: true };
      }

      const session = this.getSessionLocked(input.sessionId);
      if (!session) {
        throw new Error(`Invalid session handle: ${input.sessionId}. Call pm_resume first.`);
      }

      // Expire any stale notices before checking overlaps
      this.db
        .prepare("UPDATE work_notices SET status = 'expired' WHERE status = 'active' AND expires_at <= ?")
        .run(now);

      // Update session heartbeat
      this.db
        .prepare('UPDATE sessions SET last_seen_at = ? WHERE session_id = ?')
        .run(now, session.session_id);

      const existingActive = this.db
        .prepare("SELECT * FROM work_notices WHERE session_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1")
        .get(session.session_id) as Record<string, unknown> | undefined;

      let noticeId: string;
      if (input.release) {
        if (existingActive) {
          noticeId = String(existingActive.notice_id);
          this.db
            .prepare("UPDATE work_notices SET status = 'released', released_at = ? WHERE notice_id = ?")
            .run(now, noticeId);
        } else {
          noticeId = `ntc_${crypto.randomBytes(8).toString('hex')}`;
          this.db
            .prepare(
              `INSERT INTO work_notices (
                notice_id, session_id, request_id, checkout_path, branch, task,
                intended_paths_json, status, created_at, renewed_at, expires_at, released_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, 'released', ?, ?, ?, ?)`,
            )
            .run(
              noticeId,
              session.session_id,
              input.requestId,
              session.checkout_path,
              session.branch,
              safeTask,
              JSON.stringify(cleanPaths),
              now,
              now,
              now,
              now,
            );
        }
      } else if (existingActive) {
        noticeId = String(existingActive.notice_id);
        const mergedPaths =
          cleanPaths.length > 0
            ? cleanPaths
            : (JSON.parse(String(existingActive.intended_paths_json || '[]')) as string[]);
        this.db
          .prepare(
            `UPDATE work_notices
             SET task = ?, intended_paths_json = ?, renewed_at = ?, expires_at = ?
             WHERE notice_id = ?`,
          )
          .run(safeTask, JSON.stringify(mergedPaths), now, expiresAt, noticeId);
      } else {
        noticeId = `ntc_${crypto.randomBytes(8).toString('hex')}`;
        this.db
          .prepare(
            `INSERT INTO work_notices (
              notice_id, session_id, request_id, checkout_path, branch, task,
              intended_paths_json, status, created_at, renewed_at, expires_at, released_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL)`,
          )
          .run(
            noticeId,
            session.session_id,
            input.requestId,
            session.checkout_path,
            session.branch,
            safeTask,
            JSON.stringify(cleanPaths),
            now,
            now,
            expiresAt,
          );
      }

      const notice = this.getWorkNoticeLocked(noticeId)!;

      // Find active notices from OTHER sessions
      const otherRows = this.db
        .prepare("SELECT * FROM work_notices WHERE status = 'active' AND session_id != ? AND expires_at > ?")
        .all(session.session_id, now) as Array<Record<string, unknown>>;

      const overlaps: PublishWorkNoticeResult['overlaps'] = [];
      for (const row of otherRows) {
        const otherPaths = JSON.parse(String(row.intended_paths_json || '[]')) as string[];
        const overlapPaths = pathsOverlap(notice.intended_paths, otherPaths);
        if (overlapPaths.length > 0) {
          overlaps.push({
            notice_id: String(row.notice_id),
            session_id: String(row.session_id),
            checkout_path: String(row.checkout_path),
            branch: row.branch ? String(row.branch) : null,
            task: String(row.task),
            overlapping_paths: overlapPaths,
            expires_at: String(row.expires_at),
          });
        }
      }

      const rev = this.getRevision();
      this.insertEventLocked({
        revision: rev,
        eventType: 'begin',
        session,
        details: {
          notice_id: notice.notice_id,
          intended_paths: notice.intended_paths,
          overlaps_count: overlaps.length,
          released: Boolean(input.release),
        },
        now,
      });

      const result: PublishWorkNoticeResult = {
        notice,
        overlaps,
        replayed: false,
      };
      this.db
        .prepare('INSERT OR IGNORE INTO idempotency_keys (request_id, tool_name, response_json, created_at) VALUES (?, ?, ?, ?)')
        .run(input.requestId, 'pm_begin', JSON.stringify(result), now);
      return result;
    });
  }

  private getWorkNoticeLocked(noticeId: string): WorkNotice | null {
    const row = this.db
      .prepare('SELECT * FROM work_notices WHERE notice_id = ?')
      .get(noticeId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateWorkNotice(row);
  }

  private hydrateWorkNotice(row: Record<string, unknown>): WorkNotice {
    return {
      notice_id: String(row.notice_id),
      session_id: String(row.session_id),
      request_id: row.request_id ? String(row.request_id) : null,
      checkout_path: String(row.checkout_path),
      branch: row.branch ? String(row.branch) : null,
      task: String(row.task),
      intended_paths: JSON.parse(String(row.intended_paths_json || '[]')) as string[],
      status: row.status as WorkNotice['status'],
      created_at: String(row.created_at),
      renewed_at: String(row.renewed_at),
      expires_at: String(row.expires_at),
      released_at: row.released_at ? String(row.released_at) : null,
    };
  }

  listActiveWorkNotices(nowIso: string = new Date().toISOString()): WorkNotice[] {
    return runWithBusyRetry(() => {
      const rows = this.db
        .prepare("SELECT * FROM work_notices WHERE status = 'active' AND expires_at > ? ORDER BY renewed_at DESC")
        .all(nowIso) as Array<Record<string, unknown>>;
      return rows.map((r) => this.hydrateWorkNotice(r));
    });
  }

  appendRecord(input: AppendRecordInput): AppendRecordResult {
    const now = new Date().toISOString();
    const warnings: string[] = [];

    const summaryR = redactText(input.summary);
    const rationaleR = input.rationale ? redactText(input.rationale) : { text: '', redacted: false, matches: [] };
    const altR = redactStringArray(input.alternatives ?? []);
    const evR = redactStringArray(input.evidence ?? []);
    const redacted = summaryR.redacted || rationaleR.redacted || altR.redacted || evR.redacted;
    const redactionMatches = [...new Set([...summaryR.matches, ...rationaleR.matches, ...altR.matches, ...evR.matches])];
    if (redacted) {
      warnings.push(`Likely secret(s) redacted before persistence: ${redactionMatches.join(', ')}`);
    }

    return runInTransaction(this.db, () => {
      const cached = this.db
        .prepare('SELECT response_json FROM idempotency_keys WHERE request_id = ?')
        .get(input.requestId) as { response_json: string } | undefined;
      if (cached) {
        const parsed = JSON.parse(cached.response_json) as AppendRecordResult;
        return { ...parsed, replayed: true };
      }

      const session = input.sessionId ? this.getSessionLocked(input.sessionId) : null;
      if (input.sessionId && !session) {
        throw new Error(`Invalid session handle: ${input.sessionId}. Call pm_resume first.`);
      }

      const isProjectWideKind =
        input.kind === 'decision' ||
        input.kind === 'constraint' ||
        input.kind === 'rejected_approach' ||
        input.kind === 'purpose';
      const scopeLevel: ScopeLevel = input.scope ?? (isProjectWideKind ? 'project' : 'work');

      // Enforce governance: agents cannot directly write human_confirmed project-wide decisions
      let state: RecordState;
      if (input.allowHumanConfirmed) {
        state = 'human_confirmed';
      } else if (scopeLevel === 'project' && (input.kind === 'decision' || input.kind === 'constraint' || input.kind === 'purpose')) {
        state = 'proposed';
        if (input.requestedState && input.requestedState !== 'proposed') {
          warnings.push('Project-wide decisions/constraints written by agents are stored as proposed and require local human review.');
        }
      } else {
        state = input.requestedState ?? (evR.items.length > 0 && input.kind === 'doc_conflict' ? 'observed' : 'agent_reported');
      }

      if (input.correctsId) {
        const target = this.db.prepare('SELECT id FROM records WHERE id = ?').get(input.correctsId);
        if (!target) {
          throw new Error(`Cannot link correction: target record ${input.correctsId} not found.`);
        }
      }

      const revision = this.bumpRevisionLocked(now);
      const id = `rec_${crypto.randomBytes(6).toString('hex')}`;
      const checkoutPath = input.checkoutPath ?? session?.checkout_path ?? null;
      const branch = input.branch ?? session?.branch ?? null;
      const headSha = input.headSha ?? session?.head_sha ?? null;

      this.db
        .prepare(
          `INSERT INTO records (
            id, revision, request_id, session_id, scope_level,
            checkout_path, branch, head_sha, kind, state,
            summary, rationale, alternatives_json, evidence_json,
            supersedes_id, corrects_id, review_reason,
            redacted, redaction_notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?)`,
        )
        .run(
          id,
          revision,
          input.requestId,
          session?.session_id ?? null,
          scopeLevel,
          checkoutPath,
          branch,
          headSha,
          input.kind,
          state,
          summaryR.text,
          input.rationale ? rationaleR.text : null,
          JSON.stringify(altR.items),
          JSON.stringify(evR.items),
          input.correctsId ?? null,
          redacted ? 1 : 0,
          redacted ? redactionMatches.join(', ') : null,
          now,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO records_fts (record_id, kind, summary, rationale, alternatives, evidence)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.kind,
          summaryR.text,
          input.rationale ? rationaleR.text : '',
          altR.items.join(' '),
          evR.items.join(' '),
        );

      if (session) {
        this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE session_id = ?').run(now, session.session_id);
      }

      this.insertEventLocked({
        revision,
        eventType: 'record',
        session,
        checkoutPath,
        branch,
        details: {
          record_id: id,
          kind: input.kind,
          scope_level: scopeLevel,
          state,
          redacted,
        },
        now,
      });

      const record = this.getRecordLocked(id)!;
      const result: AppendRecordResult = {
        record,
        revision,
        replayed: false,
        warnings,
      };
      this.db
        .prepare('INSERT OR IGNORE INTO idempotency_keys (request_id, tool_name, response_json, created_at) VALUES (?, ?, ?, ?)')
        .run(input.requestId, 'pm_record', JSON.stringify(result), now);
      return result;
    });
  }

  saveCheckpoint(input: SaveCheckpointInput): SaveCheckpointResult {
    const now = new Date().toISOString();
    const completedR = redactText(input.completed);
    const nextActionR = redactText(input.nextAction);
    const verificationR = redactText(input.verification);
    const blockersR = redactStringArray(input.blockers ?? []);
    const redacted = completedR.redacted || nextActionR.redacted || verificationR.redacted || blockersR.redacted;

    return runInTransaction(this.db, () => {
      const cached = this.db
        .prepare('SELECT response_json FROM idempotency_keys WHERE request_id = ?')
        .get(input.requestId) as { response_json: string } | undefined;
      if (cached) {
        const parsed = JSON.parse(cached.response_json) as SaveCheckpointResult;
        if (parsed.ok) {
          return { ...parsed, replayed: true };
        }
      }

      const session = this.getSessionLocked(input.sessionId);
      if (!session) {
        throw new Error(`Invalid session handle: ${input.sessionId}. Call pm_resume first.`);
      }

      const currentRev = this.getRevision();
      if (input.expectedRevision < currentRev) {
        const interveningRecords = (
          this.db
            .prepare('SELECT * FROM records WHERE revision > ? ORDER BY revision ASC')
            .all(input.expectedRevision) as Array<Record<string, unknown>>
        ).map((r) => this.hydrateRecord(r));

        const interveningCheckpoints = (
          this.db
            .prepare('SELECT * FROM checkpoints WHERE revision > ? ORDER BY revision ASC')
            .all(input.expectedRevision) as Array<Record<string, unknown>>
        ).map((c) => this.hydrateCheckpoint(c));

        // Conflict if another session mutated state since expectedRevision
        const externalRecords = interveningRecords.filter((r) => r.session_id !== session.session_id);
        const externalCheckpoints = interveningCheckpoints.filter((c) => c.session_id !== session.session_id);
        if (externalRecords.length > 0 || externalCheckpoints.length > 0) {
          this.insertEventLocked({
            revision: currentRev,
            eventType: 'checkpoint',
            session,
            status: 'conflict',
            details: {
              expected_revision: input.expectedRevision,
              current_revision: currentRev,
              external_records: externalRecords.length,
              external_checkpoints: externalCheckpoints.length,
            },
            now,
          });
          return {
            ok: false,
            code: 'CONFLICT_STALE_REVISION',
            expected_revision: input.expectedRevision,
            current_revision: currentRev,
            intervening_records: externalRecords,
            intervening_checkpoints: externalCheckpoints,
            retry_hint: `Call pm_changes(session, since_revision=${input.expectedRevision}), reconcile any relevant changes, then retry pm_checkpoint with expected_revision=${currentRev} and a new request_id.`,
          };
        }
      }

      const revision = this.bumpRevisionLocked(now);
      const checkpointId = `chk_${crypto.randomBytes(6).toString('hex')}`;
      this.db
        .prepare(
          `INSERT INTO checkpoints (
            checkpoint_id, revision, request_id, session_id,
            checkout_path, branch, head_sha, dirty_paths_json,
            completed, next_action, verification, blockers_json,
            redacted, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          checkpointId,
          revision,
          input.requestId,
          session.session_id,
          session.checkout_path,
          input.branch ?? session.branch,
          input.headSha ?? session.head_sha,
          JSON.stringify(input.dirtyPaths),
          completedR.text,
          nextActionR.text,
          verificationR.text,
          JSON.stringify(blockersR.items),
          redacted ? 1 : 0,
          now,
        );

      let noticeReleased = false;
      if (input.releaseNotice !== false) {
        const res = this.db
          .prepare(
            `UPDATE work_notices
             SET status = 'released', released_at = ?
             WHERE session_id = ? AND status = 'active'`,
          )
          .run(now, session.session_id);
        noticeReleased = Number(res.changes ?? 0) > 0;
      }

      this.db
        .prepare('UPDATE sessions SET last_seen_at = ?, ended_at = ? WHERE session_id = ?')
        .run(now, now, session.session_id);

      this.insertEventLocked({
        revision,
        eventType: 'checkpoint',
        session,
        branch: input.branch ?? session.branch,
        details: {
          checkpoint_id: checkpointId,
          notice_released: noticeReleased,
          redacted,
        },
        now,
      });

      const checkpoint = this.getCheckpointLocked(checkpointId)!;
      const result: SaveCheckpointResult = {
        ok: true,
        replayed: false,
        revision,
        checkpoint,
        notice_released: noticeReleased,
      };
      this.db
        .prepare('INSERT OR IGNORE INTO idempotency_keys (request_id, tool_name, response_json, created_at) VALUES (?, ?, ?, ?)')
        .run(input.requestId, 'pm_checkpoint', JSON.stringify(result), now);
      return result;
    });
  }

  searchRecords(opts: SearchOptions): MemoryRecord[] {
    return runWithBusyRetry(() => {
      const limit = Math.max(1, Math.min(opts.limit ?? 15, 50));
      const ftsQuery = sanitizeFtsQuery(opts.query);
      const includeHistorical = Boolean(opts.includeHistorical);
      const scope = opts.scope ?? 'all';

      const conditions: string[] = [];
      const params: Array<string | number> = [];

      if (scope !== 'all') {
        conditions.push('r.scope_level = ?');
        params.push(scope);
      }
      if (!includeHistorical) {
        conditions.push("r.state NOT IN ('rejected', 'superseded')");
      }

      let rows: Array<Record<string, unknown>>;
      if (ftsQuery) {
        const whereClause = conditions.length > 0 ? `AND ${conditions.join(' AND ')}` : '';
        rows = this.db
          .prepare(
            `SELECT r.*, bm25(records_fts) AS rank
             FROM records_fts
             JOIN records r ON r.id = records_fts.record_id
             WHERE records_fts MATCH ? ${whereClause}
             ORDER BY
               CASE r.state
                 WHEN 'human_confirmed' THEN 0
                 WHEN 'observed' THEN 1
                 WHEN 'agent_reported' THEN 2
                 WHEN 'proposed' THEN 3
                 ELSE 4
               END,
               rank ASC,
               r.revision DESC
             LIMIT ?`,
          )
          .all(ftsQuery, ...params, limit) as Array<Record<string, unknown>>;
      } else {
        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        rows = this.db
          .prepare(
            `SELECT r.* FROM records r
             ${whereClause}
             ORDER BY r.revision DESC
             LIMIT ?`,
          )
          .all(...params, limit) as Array<Record<string, unknown>>;
      }

      return rows.map((r) => this.hydrateRecord(r));
    });
  }

  getChangesSince(sinceRevision: number, excludeSessionId?: string): {
    current_revision: number;
    records: MemoryRecord[];
    checkpoints: CheckpointRecord[];
    active_notices: WorkNotice[];
  } {
    return runWithBusyRetry(() => {
      const now = new Date().toISOString();
      const current_revision = this.getRevision();
      const recRows = (
        excludeSessionId
          ? this.db
              .prepare('SELECT * FROM records WHERE revision > ? AND (session_id IS NULL OR session_id != ?) ORDER BY revision ASC')
              .all(sinceRevision, excludeSessionId)
          : this.db.prepare('SELECT * FROM records WHERE revision > ? ORDER BY revision ASC').all(sinceRevision)
      ) as Array<Record<string, unknown>>;

      const chkRows = (
        excludeSessionId
          ? this.db
              .prepare('SELECT * FROM checkpoints WHERE revision > ? AND session_id != ? ORDER BY revision ASC')
              .all(sinceRevision, excludeSessionId)
          : this.db.prepare('SELECT * FROM checkpoints WHERE revision > ? ORDER BY revision ASC').all(sinceRevision)
      ) as Array<Record<string, unknown>>;

      const noticeRows = (
        excludeSessionId
          ? this.db
              .prepare("SELECT * FROM work_notices WHERE status = 'active' AND expires_at > ? AND session_id != ? ORDER BY renewed_at DESC")
              .all(now, excludeSessionId)
          : this.db
              .prepare("SELECT * FROM work_notices WHERE status = 'active' AND expires_at > ? ORDER BY renewed_at DESC")
              .all(now)
      ) as Array<Record<string, unknown>>;

      return {
        current_revision,
        records: recRows.map((r) => this.hydrateRecord(r)),
        checkpoints: chkRows.map((c) => this.hydrateCheckpoint(c)),
        active_notices: noticeRows.map((n) => this.hydrateWorkNotice(n)),
      };
    });
  }

  listRecords(opts: { includeHistorical?: boolean; state?: RecordState; limit?: number } = {}): MemoryRecord[] {
    return runWithBusyRetry(() => {
      const limit = opts.limit ?? 100;
      const conds: string[] = [];
      const params: Array<string | number> = [];
      if (opts.state) {
        conds.push('state = ?');
        params.push(opts.state);
      } else if (!opts.includeHistorical) {
        conds.push("state NOT IN ('rejected', 'superseded')");
      }
      const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
      const rows = this.db
        .prepare(`SELECT * FROM records ${where} ORDER BY revision DESC LIMIT ?`)
        .all(...params, limit) as Array<Record<string, unknown>>;
      return rows.map((r) => this.hydrateRecord(r));
    });
  }

  listCheckpoints(limit = 20): CheckpointRecord[] {
    return runWithBusyRetry(() => {
      const rows = this.db
        .prepare('SELECT * FROM checkpoints ORDER BY revision DESC LIMIT ?')
        .all(limit) as Array<Record<string, unknown>>;
      return rows.map((r) => this.hydrateCheckpoint(r));
    });
  }

  getLatestCheckpointForScope(checkoutPath: string, branch: string | null): CheckpointRecord | null {
    return runWithBusyRetry(() => {
      const row = (
        branch
          ? this.db
              .prepare('SELECT * FROM checkpoints WHERE checkout_path = ? AND branch = ? ORDER BY revision DESC LIMIT 1')
              .get(checkoutPath, branch)
          : this.db
              .prepare('SELECT * FROM checkpoints WHERE checkout_path = ? ORDER BY revision DESC LIMIT 1')
              .get(checkoutPath)
      ) as Record<string, unknown> | undefined;
      return row ? this.hydrateCheckpoint(row) : null;
    });
  }

  listUncheckpointedSessions(excludeSessionId?: string): Array<{ session: SessionRecord; notice: WorkNotice | null }> {
    return runWithBusyRetry(() => {
      const rows = (
        excludeSessionId
          ? this.db
              .prepare(
                `SELECT s.* FROM sessions s
                 LEFT JOIN checkpoints c ON c.session_id = s.session_id
                 WHERE s.ended_at IS NULL AND c.checkpoint_id IS NULL AND s.session_id != ?
                 ORDER BY s.last_seen_at DESC LIMIT 10`,
              )
              .all(excludeSessionId)
          : this.db
              .prepare(
                `SELECT s.* FROM sessions s
                 LEFT JOIN checkpoints c ON c.session_id = s.session_id
                 WHERE s.ended_at IS NULL AND c.checkpoint_id IS NULL
                 ORDER BY s.last_seen_at DESC LIMIT 10`,
              )
              .all()
      ) as Array<Record<string, unknown>>;

      const results: Array<{ session: SessionRecord; notice: WorkNotice | null }> = [];
      for (const row of rows) {
        const session = this.getSessionLocked(String(row.session_id))!;
        const noticeRow = this.db
          .prepare('SELECT * FROM work_notices WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(session.session_id) as Record<string, unknown> | undefined;
        // Only flag sessions that actually began work or wrote records without checkpointing
        const recCount = (
          this.db.prepare('SELECT COUNT(*) as cnt FROM records WHERE session_id = ?').get(session.session_id) as {
            cnt: number;
          }
        ).cnt;
        if (noticeRow || recCount > 0) {
          results.push({
            session,
            notice: noticeRow ? this.hydrateWorkNotice(noticeRow) : null,
          });
        }
      }
      return results;
    });
  }

  getDocSnapshots(): DocSnapshot[] {
    return runWithBusyRetry(() => {
      const rows = this.db.prepare('SELECT * FROM doc_snapshots ORDER BY doc_path ASC').all() as Array<
        Record<string, unknown>
      >;
      return rows.map((row) => ({
        doc_path: String(row.doc_path),
        source_commit: String(row.source_commit),
        content_hash: String(row.content_hash),
        headings: JSON.parse(String(row.headings_json || '[]')) as string[],
        excerpt: String(row.excerpt || ''),
        links: JSON.parse(String(row.links_json || '[]')) as string[],
        injection_flags: JSON.parse(String(row.injection_flags_json || '[]')) as string[],
        redacted: Number(row.redacted) === 1,
        authoritative: Number(row.authoritative) === 1,
        scanned_at: String(row.scanned_at),
      }));
    });
  }

  upsertDocSnapshots(snapshots: DocSnapshot[]): void {
    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      const stmt = this.db.prepare(
        `INSERT INTO doc_snapshots (
          doc_path, source_commit, content_hash, headings_json,
          excerpt, links_json, injection_flags_json, redacted, authoritative, scanned_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_path) DO UPDATE SET
          source_commit = excluded.source_commit,
          content_hash = excluded.content_hash,
          headings_json = excluded.headings_json,
          excerpt = excluded.excerpt,
          links_json = excluded.links_json,
          injection_flags_json = excluded.injection_flags_json,
          redacted = excluded.redacted,
          authoritative = excluded.authoritative,
          scanned_at = excluded.scanned_at`,
      );
      for (const s of snapshots) {
        stmt.run(
          s.doc_path,
          s.source_commit,
          s.content_hash,
          JSON.stringify(s.headings),
          s.excerpt,
          JSON.stringify(s.links),
          JSON.stringify(s.injection_flags),
          s.redacted ? 1 : 0,
          s.authoritative ? 1 : 0,
          s.scanned_at || now,
        );
      }
    });
  }

  // --- Human Review & Local Maintenance Operations ---

  reviewAccept(recordId: string, reason?: string): MemoryRecord {
    const now = new Date().toISOString();
    return runInTransaction(this.db, () => {
      const existing = this.getRecordLocked(recordId);
      if (!existing) throw new Error(`Record not found: ${recordId}`);
      const revision = this.bumpRevisionLocked(now);
      const safeReason = reason ? redactText(reason).text : existing.review_reason;
      this.db
        .prepare(
          `UPDATE records
           SET state = 'human_confirmed', revision = ?, review_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(revision, safeReason ?? null, now, recordId);

      this.insertEventLocked({
        revision,
        eventType: 'review_accept',
        details: { record_id: recordId, reason: safeReason },
        now,
      });
      return this.getRecordLocked(recordId)!;
    });
  }

  reviewReject(recordId: string, reason?: string): MemoryRecord {
    const now = new Date().toISOString();
    return runInTransaction(this.db, () => {
      const existing = this.getRecordLocked(recordId);
      if (!existing) throw new Error(`Record not found: ${recordId}`);
      const revision = this.bumpRevisionLocked(now);
      const safeReason = reason ? redactText(reason).text : null;
      this.db
        .prepare(
          `UPDATE records
           SET state = 'rejected', revision = ?, review_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(revision, safeReason, now, recordId);

      this.insertEventLocked({
        revision,
        eventType: 'review_reject',
        details: { record_id: recordId, reason: safeReason },
        now,
      });
      return this.getRecordLocked(recordId)!;
    });
  }

  reviewSupersede(oldRecordId: string, newRecordId: string, reason?: string): {
    superseded: MemoryRecord;
    replacement: MemoryRecord;
  } {
    const now = new Date().toISOString();
    return runInTransaction(this.db, () => {
      const oldRec = this.getRecordLocked(oldRecordId);
      const newRec = this.getRecordLocked(newRecordId);
      if (!oldRec) throw new Error(`Old record not found: ${oldRecordId}`);
      if (!newRec) throw new Error(`New record not found: ${newRecordId}`);

      const revision = this.bumpRevisionLocked(now);
      const safeReason = reason ? redactText(reason).text : null;

      this.db
        .prepare(
          `UPDATE records
           SET state = 'superseded', review_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(safeReason ?? `Superseded by ${newRecordId}`, now, oldRecordId);

      this.db
        .prepare(
          `UPDATE records
           SET state = 'human_confirmed', supersedes_id = ?, revision = ?, review_reason = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(oldRecordId, revision, safeReason ?? `Supersedes ${oldRecordId}`, now, newRecordId);

      this.insertEventLocked({
        revision,
        eventType: 'review_supersede',
        details: { old_record_id: oldRecordId, new_record_id: newRecordId, reason: safeReason },
        now,
      });

      return {
        superseded: this.getRecordLocked(oldRecordId)!,
        replacement: this.getRecordLocked(newRecordId)!,
      };
    });
  }

  correctRecord(
    targetRecordId: string,
    summary: string,
    rationale?: string,
    evidence?: string[],
  ): MemoryRecord {
    const reqId = `human_correct_${crypto.randomBytes(8).toString('hex')}`;
    const res = this.appendRecord({
      sessionId: null,
      requestId: reqId,
      kind: 'correction',
      summary,
      rationale,
      evidence,
      correctsId: targetRecordId,
      allowHumanConfirmed: true,
    });
    return res.record;
  }

  /**
   * Hard-deletes a sensitive record locally from BOTH `records` and `records_fts`
   * (plus any cached idempotency response that may contain the sensitive text).
   */
  purgeRecord(recordId: string, reason: string): { purged: boolean; record_id: string } {
    const now = new Date().toISOString();
    return runInTransaction(this.db, () => {
      const existing = this.getRecordLocked(recordId);
      if (!existing) {
        return { purged: false, record_id: recordId };
      }
      const revision = this.bumpRevisionLocked(now);
      this.db.prepare('DELETE FROM records_fts WHERE record_id = ?').run(recordId);
      this.db.prepare('DELETE FROM records WHERE id = ?').run(recordId);
      if (existing.request_id) {
        this.db.prepare('DELETE FROM idempotency_keys WHERE request_id = ?').run(existing.request_id);
      }
      this.insertEventLocked({
        revision,
        eventType: 'purge',
        details: { purged_record_id: recordId, reason: redactText(reason).text },
        now,
      });
      return { purged: true, record_id: recordId };
    });
  }

  recordEvent(params: {
    eventType: string;
    sessionId?: string | null;
    status?: string;
    details?: Record<string, unknown>;
  }): void {
    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      const session = params.sessionId ? this.getSessionLocked(params.sessionId) : null;
      this.insertEventLocked({
        revision: this.getRevision(),
        eventType: params.eventType,
        session,
        status: params.status ?? 'ok',
        details: params.details,
        now,
      });
    });
  }

  listEvents(limit = 50): EventRecord[] {
    return runWithBusyRetry(() => {
      const rows = this.db
        .prepare('SELECT * FROM events ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(limit) as Array<Record<string, unknown>>;
      return rows.map((row) => ({
        event_id: String(row.event_id),
        revision: Number(row.revision),
        event_type: String(row.event_type),
        session_id: row.session_id ? String(row.session_id) : null,
        provider: String(row.provider),
        model: String(row.model),
        thread_id: String(row.thread_id),
        agent_session_id: String(row.agent_session_id),
        metadata_source: row.metadata_source as EventRecord['metadata_source'],
        checkout_path: row.checkout_path ? String(row.checkout_path) : null,
        branch: row.branch ? String(row.branch) : null,
        status: String(row.status),
        details: JSON.parse(String(row.details_json || '{}')) as Record<string, unknown>,
        created_at: String(row.created_at),
      }));
    });
  }

  getRouteDiagnostics(): Array<{
    provider: string;
    model: string;
    metadata_source: string;
    last_resume: string | null;
    last_record: string | null;
    last_checkpoint: string | null;
  }> {
    return runWithBusyRetry(() => {
      const rows = this.db
        .prepare(
          `SELECT
            provider,
            model,
            metadata_source,
            MAX(CASE WHEN event_type = 'resume' AND status = 'ok' THEN created_at END) AS last_resume,
            MAX(CASE WHEN event_type = 'record' AND status = 'ok' THEN created_at END) AS last_record,
            MAX(CASE WHEN event_type = 'checkpoint' AND status = 'ok' THEN created_at END) AS last_checkpoint
           FROM events
           WHERE event_type IN ('resume', 'record', 'checkpoint')
           GROUP BY provider, model, metadata_source
           ORDER BY COALESCE(last_checkpoint, last_record, last_resume) DESC`,
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        provider: String(r.provider),
        model: String(r.model),
        metadata_source: String(r.metadata_source),
        last_resume: r.last_resume ? String(r.last_resume) : null,
        last_record: r.last_record ? String(r.last_record) : null,
        last_checkpoint: r.last_checkpoint ? String(r.last_checkpoint) : null,
      }));
    });
  }

  private getRecordLocked(id: string): MemoryRecord | null {
    const row = this.db.prepare('SELECT * FROM records WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.hydrateRecord(row) : null;
  }

  private getCheckpointLocked(id: string): CheckpointRecord | null {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE checkpoint_id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.hydrateCheckpoint(row) : null;
  }

  private hydrateRecord(row: Record<string, unknown>): MemoryRecord {
    return {
      id: String(row.id),
      revision: Number(row.revision),
      request_id: row.request_id ? String(row.request_id) : null,
      session_id: row.session_id ? String(row.session_id) : null,
      scope_level: row.scope_level as ScopeLevel,
      checkout_path: row.checkout_path ? String(row.checkout_path) : null,
      branch: row.branch ? String(row.branch) : null,
      head_sha: row.head_sha ? String(row.head_sha) : null,
      kind: row.kind as RecordKind,
      state: row.state as RecordState,
      summary: String(row.summary),
      rationale: row.rationale ? String(row.rationale) : null,
      alternatives: JSON.parse(String(row.alternatives_json || '[]')) as string[],
      evidence: JSON.parse(String(row.evidence_json || '[]')) as string[],
      supersedes_id: row.supersedes_id ? String(row.supersedes_id) : null,
      corrects_id: row.corrects_id ? String(row.corrects_id) : null,
      review_reason: row.review_reason ? String(row.review_reason) : null,
      redacted: Number(row.redacted) === 1,
      redaction_notes: row.redaction_notes ? String(row.redaction_notes) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private hydrateCheckpoint(row: Record<string, unknown>): CheckpointRecord {
    return {
      checkpoint_id: String(row.checkpoint_id),
      revision: Number(row.revision),
      request_id: row.request_id ? String(row.request_id) : null,
      session_id: String(row.session_id),
      checkout_path: String(row.checkout_path),
      branch: row.branch ? String(row.branch) : null,
      head_sha: row.head_sha ? String(row.head_sha) : null,
      dirty_paths: JSON.parse(String(row.dirty_paths_json || '[]')) as string[],
      completed: String(row.completed),
      next_action: String(row.next_action),
      verification: String(row.verification),
      blockers: JSON.parse(String(row.blockers_json || '[]')) as string[],
      redacted: Number(row.redacted) === 1,
      created_at: String(row.created_at),
    };
  }
}
