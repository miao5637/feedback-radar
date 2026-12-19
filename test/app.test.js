import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function goodResult(content) {
  return {
    category: "bug",
    sentiment: "negative",
    priority: "medium",
    module: "数据导出",
    summary: "导出按钮点击无反应（" + content.slice(0, 6) + "）",
    quote: content.slice(0, 20),
    confidence: 0.86,
    model: "deepseek-chat",
    latencyMs: 120,
    tokensIn: 100,
    tokensOut: 40,
  };
}

async function createServer(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-test-"));
  const db = openDatabase(path.join(dir, "test.db"));
  const config = {
    rootDir,
    publicDir: path.join(rootDir, "public"),
    sessionSecret: "test-secret",
    adminUsername: "admin",
    adminPassword: "test-password",
    deepseekApiKey: "sk-test",
    deepseekModel: "deepseek-chat",
    secureCookies: false,
  };

  let classifyImpl = options.classify || (async (content) => goodResult(content));
  const classify = (content, opts) => classifyImpl(content, opts);
  const app = createApp({ db, config, classify, logger: { error() {} } });
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base,
    db,
    app,
    setClassify(fn) {
      classifyImpl = fn;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function withServer(options, fn) {
  const s = await createServer(options);
  try {
    await fn(s);
  } finally {
    await s.close();
  }
}

function postJson(base, pathname, body, headers = {}) {
  return fetch(base + pathname, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function submit(base, content, extra = {}) {
  return postJson(
    base,
    "/api/feedback",
    { content, ...extra },
    { "CF-Connecting-IP": extra.ip || "10.0.0.9" },
  );
}

async function login(base) {
  const res = await postJson(base, "/api/admin/login", {
    username: "admin",
    password: "test-password",
  });
  assert.equal(res.status, 200);
  return res.headers.getSetCookie()[0].split(";")[0];
}

// ---------- 公共接口 ----------

test("健康检查与静态页面：返回 200 并带安全响应头", async () => {
  await withServer({}, async ({ base }) => {
    const health = await fetch(base + "/api/health");
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const home = await fetch(base + "/");
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /text\/html/);
    assert.match(home.headers.get("content-security-policy"), /default-src 'self'/);
    assert.match(await home.text(), /反馈雷达/);

    const admin = await fetch(base + "/admin");
    assert.equal(admin.status, 200);
    assert.equal(admin.headers.get("cache-control"), "no-store");

    assert.equal((await fetch(base + "/assets/radar.css")).status, 200);
    assert.equal((await fetch(base + "/assets/does-not-exist.js")).status, 404);
    assert.equal((await fetch(base + "/assets/..%2Fserver.js")).status, 404);
  });
});

test("提交反馈：校验、入库并异步完成 AI 分析", async () => {
  await withServer({}, async ({ base, db, app }) => {
    assert.equal((await submit(base, "   ")).status, 400);
    assert.equal((await submit(base, "a".repeat(2001))).status, 400);
    assert.equal((await submit(base, "导出有问题", { contact: "not-a-contact" })).status, 400);

    const res = await submit(base, "导出按钮点了没反应", {
      contact: "user@example.com",
      source: "产品内反馈",
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.ticket, String(data.id).padStart(4, "0"));

    const before = db.prepare("SELECT * FROM feedback WHERE id = ?").get(data.id);
    assert.ok(["pending", "done"].includes(before.ai_status));
    assert.equal(before.status, "new");
    assert.equal(before.contact, "user@example.com");

    await app.waitForIdle();

    const after = db.prepare("SELECT * FROM feedback WHERE id = ?").get(data.id);
    assert.equal(after.ai_status, "done");
    assert.equal(after.category, "bug");
    assert.equal(after.sentiment, "negative");
    assert.equal(after.priority, "medium");
    assert.equal(after.module, "数据导出");
    assert.equal(after.confidence, 0.86);
    assert.equal(after.ai_tokens_in, 100);
    assert.equal(after.ai_prompt_version, "radar-v1");
    assert.equal(after.human_edited, 0);

    const summary = await (await fetch(base + "/api/public/summary")).json();
    assert.deepEqual(summary, { total: 1, handled: 0 });
  });
});

test("蜜罐字段：机器人提交被静默丢弃，不写库", async () => {
  await withServer({}, async ({ base, db }) => {
    const res = await postJson(base, "/api/feedback", {
      content: "垃圾广告",
      website: "http://spam.example",
    });
    assert.equal(res.status, 201);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 0);
  });
});

test("限流：同一 IP 一小时内最多提交 5 条，第 6 条返回 429", async () => {
  await withServer({}, async ({ base }) => {
    for (let i = 0; i < 5; i++) {
      const res = await submit(base, "第 " + i + " 条反馈内容", { ip: "10.1.1.1" });
      assert.equal(res.status, 201);
    }
    const blocked = await submit(base, "第六条", { ip: "10.1.1.1" });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get("retry-after"), "3600");
    assert.match((await blocked.json()).error, /提交太频繁/);

    const otherIp = await submit(base, "换个 IP 可以提交", { ip: "10.1.1.2" });
    assert.equal(otherIp.status, 201);
  });
});

// ---------- AI 失败与重试 ----------

test("AI 失败：记录失败原因；后台可批量重新分类与单条重跑；定时兜底可补跑", async () => {
  await withServer({}, async ({ base, db, app, setClassify }) => {
    setClassify(async () => {
      throw new Error("DeepSeek 接口返回 401");
    });

    const first = await (await submit(base, "不好用", { ip: "10.2.0.1" })).json();
    await app.waitForIdle();
    let row = db.prepare("SELECT * FROM feedback WHERE id = ?").get(first.id);
    assert.equal(row.ai_status, "failed");
    assert.match(row.ai_error, /401/);
    assert.equal(row.ai_attempts, 1);

    const cookie = await login(base);
    const list = await (await fetch(base + "/api/admin/feedback", { headers: { Cookie: cookie } })).json();
    assert.equal(list.counts.ai.failed, 1);
    assert.equal(list.items[0].ai_status, "failed");

    // 修复 Key 后批量重跑
    setClassify(async (content) => goodResult(content));
    const batch = await (
      await fetch(base + "/api/admin/reclassify", { method: "POST", headers: { Cookie: cookie } })
    ).json();
    assert.deepEqual(batch, { total: 1, done: 1, failed: 0 });
    row = db.prepare("SELECT * FROM feedback WHERE id = ?").get(first.id);
    assert.equal(row.ai_status, "done");
    assert.equal(row.ai_error, null);

    // 单条重跑：再次失败时返回 ok=false 并保留错误
    setClassify(async () => {
      throw new Error("模型输出不是合法 JSON");
    });
    const second = await (await submit(base, "希望增加夜间模式", { ip: "10.2.0.2" })).json();
    await app.waitForIdle();
    const payload = await (await fetch(base + "/api/admin/feedback/" + second.id + "/reclassify", {
      method: "POST",
      headers: { Cookie: cookie },
    })).json();
    assert.equal(payload.ok, false);
    assert.equal(payload.item.ai_status, "failed");
    assert.match(payload.item.ai_error, /合法 JSON/);

    // 定时兜底：恢复模型后 sweep 能把失败记录补跑成功
    setClassify(async (content) => goodResult(content));
    const handled = await app.sweep();
    assert.equal(handled, 1);
    row = db.prepare("SELECT * FROM feedback WHERE id = ?").get(second.id);
    assert.equal(row.ai_status, "done");
  });
});

// ---------- 管理后台鉴权 ----------

test("管理后台鉴权：未登录 401，错误密码 401，登录后可访问，退出清 Cookie", async () => {
  await withServer({}, async ({ base }) => {
    assert.equal((await fetch(base + "/api/admin/feedback")).status, 401);
    assert.equal((await fetch(base + "/api/admin/me")).status, 401);

    const bad = await postJson(base, "/api/admin/login", { username: "admin", password: "wrong" });
    assert.equal(bad.status, 401);
    assert.match((await bad.json()).error, /用户名或密码不正确/);

    const cookie = await login(base);
    const me = await fetch(base + "/api/admin/me", { headers: { Cookie: cookie } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).username, "admin");

    const logout = await fetch(base + "/api/admin/logout", { method: "POST" });
    assert.match(logout.headers.getSetCookie()[0], /Max-Age=0/);
  });
});

test("管理后台限流：连续输错密码会被暂时锁定", async () => {
  await withServer({}, async ({ base }) => {
    for (let i = 0; i < 8; i++) {
      const res = await postJson(base, "/api/admin/login", { username: "admin", password: "bad" + i });
      assert.equal(res.status, 401);
    }
    const locked = await postJson(base, "/api/admin/login", { username: "admin", password: "test-password" });
    assert.equal(locked.status, 429);
    assert.match((await locked.json()).error, /登录尝试过于频繁/);
  });
});

// ---------- 列表：筛选 / 搜索 / 分页 / 导出 ----------

test("列表筛选：状态、类型、搜索、时间范围与计数", async () => {
  await withServer({}, async ({ base, app }) => {
    const contents = ["导出按钮点了没反应", "希望增加夜间模式", "登录验证码收不到", "整体很好用，点赞"];
    const ids = [];
    for (let i = 0; i < contents.length; i++) {
      const res = await submit(base, contents[i], { ip: "10.3.0." + (i + 1) });
      ids.push((await res.json()).id);
    }
    await app.waitForIdle();

    const cookie = await login(base);
    const headers = { Cookie: cookie };
    const get = async (query) =>
      (await fetch(base + "/api/admin/feedback?" + query, { headers })).json();

    // 用 PATCH 制造不同的状态与类型
    const patch = (id, body) =>
      fetch(base + "/api/admin/feedback/" + id, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    await patch(ids[1], { category: "feature", priority: "low", status: "resolved" });
    await patch(ids[2], { category: "bug", priority: "high", status: "processing" });
    await patch(ids[3], { category: "praise", priority: "low", status: "resolved" });

    const all = await get("");
    assert.equal(all.total, 4);
    assert.equal(all.counts.total, 4);
    assert.equal(all.counts.status.new, 1);
    assert.equal(all.counts.status.processing, 1);
    assert.equal(all.counts.status.resolved, 2);
    assert.equal(all.counts.highOpen, 1);
    assert.equal(all.counts.category.bug, 2);
    assert.equal(all.counts.category.feature, 1);

    assert.equal((await get("status=resolved")).total, 2);
    assert.equal((await get("category=feature")).total, 1);
    assert.equal((await get("priority=high")).total, 1);
    assert.equal((await get("q=" + encodeURIComponent("夜间模式"))).total, 1);
    assert.equal((await get("q=" + encodeURIComponent("没查到"))).total, 0);
    assert.equal((await get("range=24h")).total, 4);
    assert.equal((await get("range=30d&category=bug&status=new")).total, 1);

    // 分页
    const page1 = await get("pageSize=5&page=1");
    assert.equal(page1.items.length, 4);
    assert.equal(page1.totalPages, 1);
    const pageSize5 = await get("page=2");
    assert.equal(pageSize5.pageSize, 15);

    // 非法筛选值返回 400
    const bad = await fetch(base + "/api/admin/feedback?category=crash", { headers });
    assert.equal(bad.status, 400);
  });
});

test("修改反馈：人工校准会打上标记，非法字段被拒绝", async () => {
  await withServer({}, async ({ base, app }) => {
    const created = await (await submit(base, "太卡了", { ip: "10.4.0.1" })).json();
    await app.waitForIdle();
    const cookie = await login(base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };

    const invalid = await fetch(base + "/api/admin/feedback/" + created.id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ category: "crash" }),
    });
    assert.equal(invalid.status, 400);

    const emptySummary = await fetch(base + "/api/admin/feedback/" + created.id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ summary: "   " }),
    });
    assert.equal(emptySummary.status, 400);

    const notFound = await fetch(base + "/api/admin/feedback/99999", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "resolved" }),
    });
    assert.equal(notFound.status, 404);

    const updated = await fetch(base + "/api/admin/feedback/" + created.id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        category: "ux",
        sentiment: "negative",
        priority: "low",
        summary: "页面加载卡顿（人工修正）",
        note: "已转给前端同学排查",
        status: "processing",
      }),
    });
    assert.equal(updated.status, 200);
    const { item } = await updated.json();
    assert.equal(item.category, "ux");
    assert.equal(item.priority, "low");
    assert.equal(item.summary, "页面加载卡顿（人工修正）");
    assert.equal(item.note, "已转给前端同学排查");
    assert.equal(item.status, "processing");
    assert.equal(item.human_edited, 1);
  });
});

test("导出 CSV：带 BOM、中文表头，并正确转义逗号引号与换行", async () => {
  await withServer({}, async ({ base, app }) => {
    await submit(base, '导出失败，提示 "服务异常"\n请尽快修复', { ip: "10.5.0.1" });
    await app.waitForIdle();
    const cookie = await login(base);

    const res = await fetch(base + "/api/admin/export.csv", { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/csv/);
    assert.match(res.headers.get("content-disposition"), /feedback-radar-\d{4}-\d{2}-\d{2}\.csv/);

    const buffer = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = buffer.toString("utf8");
    assert.ok(text.startsWith("\uFEFF编号,提交时间,内容"));
    assert.match(text, /"导出失败，提示 ""服务异常""\n请尽快修复"/);
    assert.match(text, /网页表单,待处理,功能故障,负面,中优先,数据导出,.*?,0\.86,已完成,否,/);
  });
});

test("不存在的接口返回 404 JSON，错误方法返回 405", async () => {
  await withServer({}, async ({ base }) => {
    const missing = await fetch(base + "/api/nope");
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, "接口不存在");

    const wrongMethod = await fetch(base + "/api/feedback");
    assert.equal(wrongMethod.status, 405);
  });
});
