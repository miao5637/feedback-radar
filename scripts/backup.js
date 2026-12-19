import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.js";

/**
 * 在线备份 SQLite 数据库：使用 VACUUM INTO 生成一致性快照，
 * 只保留最近 KEEP 份（默认 14 份）。
 * 用法：npm run backup
 */
const KEEP = 14;
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = loadConfig(rootDir);
const backupDir = path.join(rootDir, "data", "backups");
fs.mkdirSync(backupDir, { recursive: true });

if (!fs.existsSync(config.dbPath)) {
  console.error("找不到数据库文件：" + config.dbPath);
  process.exit(1);
}

const stamp = new Date()
  .toISOString()
  .replace(/[-:T]/g, "")
  .slice(0, 14);
const target = path.join(backupDir, `radar-${stamp}.db`);

const db = new DatabaseSync(config.dbPath);
try {
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

const files = fs
  .readdirSync(backupDir)
  .filter((name) => /^radar-\d{14}\.db$/.test(name))
  .sort();
for (const name of files.slice(0, Math.max(0, files.length - KEEP))) {
  fs.rmSync(path.join(backupDir, name));
}

const sizeKb = (fs.statSync(target).size / 1024).toFixed(1);
console.log(`备份完成：${target}（${sizeKb} KB，保留最近 ${KEEP} 份）`);
