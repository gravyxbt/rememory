export type ProjectKind = 'git' | 'folder';

export type ScopeLevel = 'project' | 'work';

export type RecordKind =
  | 'decision'
  | 'constraint'
  | 'finding'
  | 'blocker'
  | 'correction'
  | 'test_outcome'
  | 'progress'
  | 'rejected_approach'
  | 'doc_conflict'
  | 'purpose';

export type RecordState =
  | 'proposed'
  | 'observed'
  | 'agent_reported'
  | 'human_confirmed'
  | 'rejected'
  | 'superseded';

export type MetadataSource = 'supplied' | 'self_reported' | 'unknown';

export type RouteId =
  | 'codex-t3'
  | 'antigravity-gemini-t3'
  | 'antigravity-claude-t3'
  | 'grok-native-t3'
  | 'grok-acp-t3'
  | 'claude-code-direct-t3';

export interface ClientMetadata {
  provider: string;
  model: string;
  thread_id: string;
  agent_session_id: string;
  metadata_source: MetadataSource;
}

export interface ProjectRegistration {
  project_id: string;
  name: string;
  kind: ProjectKind;
  git_common_dir: string | null;
  primary_root: string;
  authoritative_doc: string | null;
  pinned_docs: string[];
  status: 'active' | 'unregistered';
  created_at: string;
  updated_at: string;
  approved_roots: ApprovedRoot[];
}

export interface ApprovedRoot {
  id: number;
  project_id: string;
  root_path: string;
  label: string;
  created_at: string;
}

export interface SessionRecord {
  session_id: string;
  project_id: string;
  checkout_path: string;
  branch: string | null;
  head_sha: string | null;
  provider: string;
  model: string;
  thread_id: string;
  agent_session_id: string;
  metadata_source: MetadataSource;
  task: string;
  created_at: string;
  last_seen_at: string;
  ended_at: string | null;
}

export interface MemoryRecord {
  id: string;
  revision: number;
  request_id: string | null;
  session_id: string | null;
  scope_level: ScopeLevel;
  checkout_path: string | null;
  branch: string | null;
  head_sha: string | null;
  kind: RecordKind;
  state: RecordState;
  summary: string;
  rationale: string | null;
  alternatives: string[];
  evidence: string[];
  supersedes_id: string | null;
  corrects_id: string | null;
  review_reason: string | null;
  redacted: boolean;
  redaction_notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkNotice {
  notice_id: string;
  session_id: string;
  request_id: string | null;
  checkout_path: string;
  branch: string | null;
  task: string;
  intended_paths: string[];
  status: 'active' | 'released' | 'expired';
  created_at: string;
  renewed_at: string;
  expires_at: string;
  released_at: string | null;
}

export interface CheckpointRecord {
  checkpoint_id: string;
  revision: number;
  request_id: string | null;
  session_id: string;
  checkout_path: string;
  branch: string | null;
  head_sha: string | null;
  dirty_paths: string[];
  completed: string;
  next_action: string;
  verification: string;
  blockers: string[];
  redacted: boolean;
  created_at: string;
}

export interface DocSnapshot {
  doc_path: string;
  source_commit: string;
  content_hash: string;
  headings: string[];
  excerpt: string;
  links: string[];
  injection_flags: string[];
  redacted: boolean;
  authoritative: boolean;
  scanned_at: string;
}

export interface EventRecord {
  event_id: string;
  revision: number;
  event_type: string;
  session_id: string | null;
  provider: string;
  model: string;
  thread_id: string;
  agent_session_id: string;
  metadata_source: MetadataSource;
  checkout_path: string | null;
  branch: string | null;
  status: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface CommitSummary {
  sha: string;
  short_sha: string;
  subject: string;
  date: string;
}

export interface DocConflict {
  kind: 'competing_plan' | 'changed_since_snapshot' | 'dirty_pinned_doc';
  paths: string[];
  description: string;
  authoritative_doc: string | null;
}

export interface GitSnapshot {
  kind: ProjectKind;
  checkout_path: string;
  git_common_dir: string | null;
  branch: string | null;
  head_sha: string | null;
  head_short_sha: string | null;
  is_dirty: boolean;
  staged_paths: string[];
  unstaged_paths: string[];
  untracked_paths: string[];
  dirty_pinned_docs: string[];
  recent_commits: CommitSummary[];
  commits_since_checkpoint: CommitSummary[];
  changed_pinned_docs: Array<{
    doc_path: string;
    previous_commit: string;
    current_commit: string;
    previous_hash: string;
    current_hash: string;
  }>;
  scanned_docs: DocSnapshot[];
  doc_conflicts: DocConflict[];
  captured_at: string;
}

export interface ScopeError extends Error {
  code:
    | 'SCOPE_UNREGISTERED'
    | 'SCOPE_UNRESOLVED'
    | 'SCOPE_AMBIGUOUS'
    | 'SCOPE_MISMATCH'
    | 'SCOPE_PATH_FORBIDDEN';
  details?: Record<string, unknown>;
}
