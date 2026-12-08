-- B-O-S-S 持久化 schema v1（T08）
-- 由 src/store/migrations.ts 在事务内执行；启用外键、WAL 与 schema 版本。

CREATE TABLE IF NOT EXISTS projects (
  project_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS config_refs (
  config_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL,
  product TEXT NOT NULL,
  version TEXT,
  profile TEXT,
  transport TEXT NOT NULL,
  identity_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_graphs (
  graph_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  hash TEXT NOT NULL,
  state TEXT NOT NULL,
  objective TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (graph_id, revision)
);

CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  graph_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS run_nodes (
  run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  title TEXT NOT NULL,
  role TEXT NOT NULL,
  state TEXT NOT NULL,
  attempt_id TEXT,
  PRIMARY KEY (run_id, node_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  attempt_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  config_id TEXT,
  session_id TEXT,
  state TEXT NOT NULL,
  started_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  attempt_id TEXT,
  connection_epoch INTEGER NOT NULL,
  native_session_id TEXT,
  state TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  request_key TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ask', 'permit')),
  connection_epoch INTEGER NOT NULL,
  native_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open'
    CHECK (state IN ('open', 'decided', 'delivered', 'expired', 'rejected')),
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS decisions (
  request_key TEXT PRIMARY KEY REFERENCES requests(request_key) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'deny', 'answer')),
  payload_json TEXT NOT NULL,
  outbox_id INTEGER,
  decided_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
  outbox_id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  request_key TEXT,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN ('pending', 'sent', 'confirmed', 'unknown', 'failed')
  ),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS outbox_state ON outbox(state, outbox_id);

CREATE TABLE IF NOT EXISTS side_effects (
  idempotency_key TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  result_json TEXT,
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  time TEXT NOT NULL,
  origin TEXT NOT NULL,
  kind TEXT NOT NULL,
  channel_kind TEXT NOT NULL CHECK (channel_kind IN ('project', 'attempt')),
  run_id TEXT,
  revision INTEGER,
  node_id TEXT,
  attempt_id TEXT,
  session_id TEXT,
  payload_json TEXT NOT NULL,
  UNIQUE (project_id, seq)
);

CREATE INDEX IF NOT EXISTS events_project_seq ON events(project_id, seq);

CREATE TABLE IF NOT EXISTS event_cursors (
  project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
  last_seq INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS artifacts (
  artifact_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  purpose_path TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
