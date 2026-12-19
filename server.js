import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./src/app.js";
import { loadConfig } from "./src/config.js";
import { openDatabase } from "./src/db.js";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const config = loadConfig(rootDir);

if (!config.adminPassword) {
  console.error("启动失败：请在 .env 中设置 ADMIN_PASSWORD（可参考 .env.example）");
  process.exit(1);
}
if (config.generatedSecret) {
  console.warn("提示：未设置 SESSION_SECRET，本次使用临时密钥，重启后需要重新登录。");
}
if (!config.deepseekApiKey) {
  console.warn("提示：未设置 DEEPSEEK_API_KEY，新反馈会保存但 AI 分析会失败，可在后台点「重新分类」。");
}

const db = openDatabase(config.dbPath);
const app = createApp({ db, config });

const server = http.createServer(app.handler);
server.listen(config.port, config.host, () => {
  console.log(`反馈雷达已启动 → http://${config.host}:${config.port}`);
  console.log(`管理后台     → http://${config.host}:${config.port}/admin`);
  // 启动时先补跑一次上次进程退出前没完成的 AI 分析
  app.sweep().catch((error) => console.error("[反馈雷达] 启动补跑出错：", error));
});

// 每分钟兜底重试一次未完成的 AI 分析（最多 3 次）
const sweeper = setInterval(() => {
  app.sweep().catch((error) => console.error("[反馈雷达] 自动重试出错：", error));
}, 60_000);
sweeper.unref();

function shutdown() {
  clearInterval(sweeper);
  server.close(() => {
    try {
      db.close();
    } catch {
      // 忽略关闭失败
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
