import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS feedback (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  content         TEXT    NOT NULL,
  contact         TEXT,
  source          TEXT    NOT NULL DEFAULT '网页表单',
  status          TEXT    NOT NULL DEFAULT 'new',

  category        TEXT,
  sentiment       TEXT,
  priority        TEXT,
  module          TEXT,
  summary         TEXT,
  quote           TEXT,
  confidence      REAL,

  ai_status       TEXT    NOT NULL DEFAULT 'pending',
  ai_attempts     INTEGER NOT NULL DEFAULT 0,
  ai_error        TEXT,
  ai_model        TEXT,
  ai_prompt_version TEXT,
  ai_tokens_in    INTEGER,
  ai_tokens_out   INTEGER,
  ai_latency_ms   INTEGER,

  human_edited    INTEGER NOT NULL DEFAULT 0,
  assignee        TEXT,
  note            TEXT,
  ip_hash         TEXT,

  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_ip ON feedback(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_ai ON feedback(ai_status, ai_attempts);

CREATE TABLE IF NOT EXISTS feedback_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id INTEGER NOT NULL,
  type        TEXT    NOT NULL,
  detail      TEXT    NOT NULL,
  actor       TEXT    NOT NULL DEFAULT '系统',
  created_at  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_feedback ON feedback_events(feedback_id, id);
`;

/** 旧库补列：CREATE TABLE IF NOT EXISTS 不会修改已存在的表 */
const COLUMN_MIGRATIONS = [
  ["feedback", "assignee", "TEXT"],
];

function migrate(db) {
  for (const [table, column, ddl] of COLUMN_MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((item) => item.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
    }
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
}

export function openDatabase(filePath) {
  if (filePath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 3000;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
