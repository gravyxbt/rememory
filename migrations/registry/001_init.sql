CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('git', 'folder')),
  git_common_dir TEXT UNIQUE,
  primary_root TEXT NOT NULL,
  authoritative_doc TEXT,
  pinned_docs_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unregistered')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approved_roots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'checkout',
  created_at TEXT NOT NULL,
  UNIQUE(project_id, root_path)
);

CREATE INDEX IF NOT EXISTS idx_projects_git_common_dir ON projects(git_common_dir);
CREATE INDEX IF NOT EXISTS idx_approved_roots_project ON approved_roots(project_id);
