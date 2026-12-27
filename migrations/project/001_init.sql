CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO project_meta (key, value, updated_at)
VALUES ('revision', '0', datetime('now'));

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  checkout_path TEXT NOT NULL,
  branch TEXT,
  head_sha TEXT,
  provider TEXT NOT NULL DEFAULT 'unknown',
  model TEXT NOT NULL DEFAULT 'unknown',
  thread_id TEXT NOT NULL DEFAULT 'unknown',
  agent_session_id TEXT NOT NULL DEFAULT 'unknown',
  metadata_source TEXT NOT NULL DEFAULT 'unknown' CHECK (metadata_source IN ('supplied', 'self_reported', 'unknown')),
  task TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ended_at TEXT
);

CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  request_id TEXT UNIQUE,
  session_id TEXT,
  scope_level TEXT NOT NULL CHECK (scope_level IN ('project', 'work')),
  checkout_path TEXT,
  branch TEXT,
  head_sha TEXT,
  kind TEXT NOT NULL CHECK (kind IN (
    'decision',
    'constraint',
    'finding',
    'blocker',
    'correction',
    'test_outcome',
    'progress',
    'rejected_approach',
    'doc_conflict',
    'purpose'
  )),
  state TEXT NOT NULL CHECK (state IN (
    'proposed',
    'observed',
    'agent_reported',
    'human_confirmed',
    'rejected',
    'superseded'
  )),
  summary TEXT NOT NULL,
  rationale TEXT,
  alternatives_json TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  supersedes_id TEXT,
  corrects_id TEXT,
  review_reason TEXT,
  redacted INTEGER NOT NULL DEFAULT 0,
  redaction_notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
  record_id UNINDEXED,
  kind,
  summary,
  rationale,
  alternatives,
  evidence,
  tokenize='porter unicode61'
);

CREATE TABLE IF NOT EXISTS work_notices (
  notice_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  request_id TEXT UNIQUE,
  checkout_path TEXT NOT NULL,
  branch TEXT,
  task TEXT NOT NULL,
  intended_paths_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('active', 'released', 'expired')),
  created_at TEXT NOT NULL,
  renewed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT
);

CREATE TABLE IF NOT EXISTS checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  request_id TEXT UNIQUE,
  session_id TEXT NOT NULL,
  checkout_path TEXT NOT NULL,
  branch TEXT,
  head_sha TEXT,
  dirty_paths_json TEXT NOT NULL DEFAULT '[]',
  completed TEXT NOT NULL,
  next_action TEXT NOT NULL,
  verification TEXT NOT NULL,
  blockers_json TEXT NOT NULL DEFAULT '[]',
  redacted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_snapshots (
  doc_path TEXT PRIMARY KEY,
  source_commit TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  headings_json TEXT NOT NULL DEFAULT '[]',
  excerpt TEXT NOT NULL DEFAULT '',
  links_json TEXT NOT NULL DEFAULT '[]',
  injection_flags_json TEXT NOT NULL DEFAULT '[]',
  redacted INTEGER NOT NULL DEFAULT 0,
  authoritative INTEGER NOT NULL DEFAULT 0,
  scanned_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  session_id TEXT,
  provider TEXT NOT NULL DEFAULT 'unknown',
  model TEXT NOT NULL DEFAULT 'unknown',
  thread_id TEXT NOT NULL DEFAULT 'unknown',
  agent_session_id TEXT NOT NULL DEFAULT 'unknown',
  metadata_source TEXT NOT NULL DEFAULT 'unknown',
  checkout_path TEXT,
  branch TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  request_id TEXT PRIMARY KEY,
  tool_name TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_records_revision ON records(revision);
CREATE INDEX IF NOT EXISTS idx_records_scope_state ON records(scope_level, state);
CREATE INDEX IF NOT EXISTS idx_records_checkout_branch ON records(checkout_path, branch);
CREATE INDEX IF NOT EXISTS idx_work_notices_status_exp ON work_notices(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_checkpoints_revision ON checkpoints(revision);
CREATE INDEX IF NOT EXISTS idx_checkpoints_scope ON checkpoints(checkout_path, branch);
CREATE INDEX IF NOT EXISTS idx_events_type_provider ON events(event_type, provider, created_at);
