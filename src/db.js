import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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
  note            TEXT,
  ip_hash         TEXT,

  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_ip ON feedback(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_ai ON feedback(ai_status, ai_attempts);
`;

export function openDatabase(filePath) {
  if (filePath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 3000;");
  db.exec(SCHEMA);
  return db;
}
