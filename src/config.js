import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * 读取 .env 文件（简单的 KEY=VALUE 格式），不覆盖已存在的进程环境变量。
 */
export function readEnvFile(filePath) {
  const result = {};
  if (!fs.existsSync(filePath)) return result;

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

export function loadConfig(rootDir, overrides = {}) {
  const fromFile = readEnvFile(path.join(rootDir, ".env"));
  const env = { ...fromFile };
  for (const key of [
    "PORT",
    "HOST",
    "DEEPSEEK_API_KEY",
    "DEEPSEEK_MODEL",
    "ADMIN_USERNAME",
    "ADMIN_PASSWORD",
    "SESSION_SECRET",
    "DB_PATH",
    "TRUST_PROXY",
    "ALERT_WEBHOOK_URL",
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }

  let sessionSecret = overrides.sessionSecret ?? env.SESSION_SECRET ?? "";
  let generatedSecret = false;
  if (!sessionSecret) {
    sessionSecret = crypto.randomBytes(32).toString("hex");
    generatedSecret = true;
  }

  const dbPathRaw = overrides.dbPath ?? env.DB_PATH ?? "./data/radar.db";
  const dbPath =
    dbPathRaw === ":memory:" ? dbPathRaw : path.resolve(rootDir, dbPathRaw);

  return {
    rootDir,
    port: Number(overrides.port ?? env.PORT ?? 8790),
    host: overrides.host ?? env.HOST ?? "127.0.0.1",
    deepseekApiKey: overrides.deepseekApiKey ?? env.DEEPSEEK_API_KEY ?? "",
    deepseekModel: overrides.deepseekModel ?? env.DEEPSEEK_MODEL ?? "deepseek-chat",
    adminUsername: overrides.adminUsername ?? env.ADMIN_USERNAME ?? "admin",
    adminPassword: overrides.adminPassword ?? env.ADMIN_PASSWORD ?? "",
    sessionSecret,
    generatedSecret,
    secureCookies: overrides.secureCookies ?? env.SECURE_COOKIES === "true",
    trustProxy: overrides.trustProxy ?? env.TRUST_PROXY === "true",
    alertWebhookUrl: overrides.alertWebhookUrl ?? env.ALERT_WEBHOOK_URL ?? "",
    dbPath,
    publicDir: overrides.publicDir ?? path.join(rootDir, "public"),
  };
}
