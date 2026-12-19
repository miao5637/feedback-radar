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
    trustProxy: true,
    alertWebhookUrl: "",
    ...(options.config || {}),
  };

  let classifyImpl = options.classify || (async (content) => goodResult(content));
  const classify = (content, opts) => classifyImpl(content, opts);
  const app = createApp({
    db,
    config,
    classify,
    notify: options.notify,
    logger: { error() {} },
  });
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
    assert.match(after.ai_prompt_version, /^radar-v\d+$/);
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

    // 修复 Key 后批量重跑：请求立刻返回，后台任务完成后可查询进度
    setClassify(async (content) => goodResult(content));
    const batchRes = await fetch(base + "/api/admin/reclassify", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    assert.equal(batchRes.status, 200);
    const batch = await batchRes.json();
    assert.equal(batch.started, true);
    assert.equal(batch.total, 1);
    assert.equal(batch.skipped, 0);
    await app.waitForIdle();
    const progress = await (
      await fetch(base + "/api/admin/reclassify/status", { headers: { Cookie: cookie } })
    ).json();
    assert.equal(progress.running, false);
    assert.equal(progress.done, 1);
    assert.equal(progress.failed, 0);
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

// ---------- 安全加固 ----------

test("限流：未开启 trustProxy 时忽略可伪造的转发头", async () => {
  await withServer({ config: { trustProxy: false } }, async ({ base }) => {
    for (let i = 0; i < 5; i++) {
      const res = await submit(base, "伪造头第 " + i + " 条反馈", { ip: "10.9.9." + i });
      assert.equal(res.status, 201);
    }
    const blocked = await submit(base, "伪造头第 6 条反馈", { ip: "10.9.9.99" });
    assert.equal(blocked.status, 429);
  });
});

test("CSV 导出：公式字符开头的内容被转义，并带导出行数响应头", async () => {
  await withServer({}, async ({ base, app }) => {
    await submit(base, "=SUM(A1:A9)", { ip: "10.6.0.1" });
    await app.waitForIdle();
    const cookie = await login(base);
    const res = await fetch(base + "/api/admin/export.csv", { headers: { Cookie: cookie } });
    assert.equal(res.headers.get("x-export-rows"), "1");
    assert.equal(res.headers.get("x-export-total"), "1");
    assert.equal(res.headers.get("x-export-truncated"), "false");
    const text = await res.text();
    assert.ok(text.includes("'=SUM(A1:A9)"));
    assert.ok(text.includes("原句引用,负责人,AI失败原因"));
  });
});

// ---------- 运营闭环 ----------

test("后台修改：无变化的保存不标记人工校准；可清空标签、分配负责人、清除联系方式并写入时间线", async () => {
  await withServer({}, async ({ base, app }) => {
    const created = await (
      await submit(base, "导出按钮点了没反应", { contact: "user@example.com", ip: "10.7.0.1" })
    ).json();
    await app.waitForIdle();
    const cookie = await login(base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };
    const patch = (body) =>
      fetch(base + "/api/admin/feedback/" + created.id, {
        method: "PATCH",
        headers,
        body: JSON.stringify(body),
      });

    // 原样保存（模拟打开卡片直接点保存）不应产生“已人工校准”
    const same = await (
      await patch({ summary: goodResult("导出按钮点了没反应").summary, note: "" })
    ).json();
    assert.equal(same.unchanged, true);
    assert.equal(same.item.human_edited, 0);
    let events = (
      await (await fetch(base + "/api/admin/feedback/" + created.id + "/events", { headers })).json()
    ).items;
    assert.deepEqual(events.map((e) => e.type), ["created", "ai"]);

    // 清空类型、分配负责人、清除联系方式
    const updated = await patch({ category: null, assignee: "小王", contact: null });
    assert.equal(updated.status, 200);
    const item = (await updated.json()).item;
    assert.equal(item.category, null);
    assert.equal(item.assignee, "小王");
    assert.equal(item.contact, null);
    assert.equal(item.human_edited, 1);

    events = (
      await (await fetch(base + "/api/admin/feedback/" + created.id + "/events", { headers })).json()
    ).items;
    const last = events.at(-1);
    assert.equal(last.type, "calibrated");
    assert.equal(last.actor, "管理员");
    assert.match(last.detail, /类型：功能故障 → 未设置/);
    assert.match(last.detail, /负责人：未分配 → 小王/);
    assert.match(last.detail, /已清除联系方式/);

    // 非法字段仍被拒绝
    assert.equal((await patch({ contact: "hacker@example.com" })).status, 400);
    assert.equal((await patch({ assignee: "名".repeat(31) })).status, 400);
    assert.equal((await patch({ status: null })).status, 400);
  });
});

test("人工校准保护：重新分析默认拒绝覆盖，确认 force 后才允许", async () => {
  await withServer({}, async ({ base, app }) => {
    const created = await (await submit(base, "太卡了", { ip: "10.8.0.1" })).json();
    await app.waitForIdle();
    const cookie = await login(base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };

    await fetch(base + "/api/admin/feedback/" + created.id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ summary: "人工改过的摘要", priority: "high" }),
    });

    const blocked = await fetch(base + "/api/admin/feedback/" + created.id + "/reclassify", {
      method: "POST",
      headers,
    });
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).error, /已人工校准/);

    const forced = await fetch(base + "/api/admin/feedback/" + created.id + "/reclassify", {
      method: "POST",
      headers,
      body: JSON.stringify({ force: true }),
    });
    assert.equal(forced.status, 200);
    const payload = await forced.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.item.human_edited, 0);
    assert.equal(payload.item.summary, goodResult("太卡了").summary);

    const events = (
      await (await fetch(base + "/api/admin/feedback/" + created.id + "/events", { headers })).json()
    ).items;
    assert.match(events.at(-1).detail, /重新分析完成/);
  });
});

test("批量重新分析：跳过已人工校准的记录并返回跳过数量", async () => {
  await withServer({}, async ({ base, db, app, setClassify }) => {
    setClassify(async () => {
      throw new Error("DeepSeek 账户余额不足，请充值后再试（HTTP 402）");
    });
    const created = await (await submit(base, "不好用", { ip: "10.8.1.1" })).json();
    await app.waitForIdle();
    const cookie = await login(base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };

    await fetch(base + "/api/admin/feedback/" + created.id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ summary: "人工写的摘要" }),
    });

    // 已人工校准的失败记录不再计入 AI 失败统计
    const list = await (await fetch(base + "/api/admin/feedback", { headers })).json();
    assert.equal(list.counts.ai.failed, 0);

    setClassify(async (content) => goodResult(content));
    const batch = await (
      await fetch(base + "/api/admin/reclassify", { method: "POST", headers })
    ).json();
    assert.equal(batch.started, false);
    assert.equal(batch.total, 0);
    assert.equal(batch.skipped, 1);
    await app.waitForIdle();
    const row = db.prepare("SELECT * FROM feedback WHERE id = ?").get(created.id);
    assert.equal(row.summary, "人工写的摘要");
    assert.equal(row.ai_status, "failed");
  });
});

test("删除反馈：连同处理记录一起删除，之后再访问返回 404", async () => {
  await withServer({}, async ({ base, db, app }) => {
    const created = await (await submit(base, "测试删除", { ip: "10.8.2.1" })).json();
    await app.waitForIdle();
    const cookie = await login(base);
    const headers = { Cookie: cookie };

    const del = await fetch(base + "/api/admin/feedback/" + created.id, {
      method: "DELETE",
      headers,
    });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).ok, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feedback").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM feedback_events").get().n, 0);
    assert.equal(
      (await fetch(base + "/api/admin/feedback/" + created.id + "/events", { headers })).status,
      404,
    );
    assert.equal(
      (await fetch(base + "/api/admin/feedback/" + created.id, { method: "DELETE", headers })).status,
      404,
    );
  });
});

test("相似反馈聚合：同模块同摘要的记录附带 similar_count", async () => {
  await withServer({}, async ({ base, app }) => {
    await submit(base, "太卡了太卡了", { ip: "10.8.3.1" });
    await submit(base, "太卡了太卡了", { ip: "10.8.3.2" });
    await submit(base, "希望增加夜间模式", { ip: "10.8.3.3" });
    await app.waitForIdle();
    const cookie = await login(base);
    const list = await (
      await fetch(base + "/api/admin/feedback", { headers: { Cookie: cookie } })
    ).json();
    const dups = list.items.filter((item) => item.similar_count === 2);
    assert.equal(dups.length, 2);
    assert.equal(list.items.filter((item) => item.similar_count === 1).length, 1);
  });
});

test("高优先提醒：AI 判为高优先时触发通知并写入时间线，普通优先级不通知", async () => {
  const notified = [];
  await withServer(
    {
      notify: async (item) => {
        notified.push(item);
        return true;
      },
      classify: async (content) => {
        const result = goodResult(content);
        return content.includes("崩溃") ? { ...result, priority: "high" } : result;
      },
    },
    async ({ base, app }) => {
      await submit(base, "一点导出就崩溃", { ip: "10.8.4.1" });
      await app.waitForIdle();
      assert.equal(notified.length, 1);
      assert.equal(notified[0].priority, "high");
      const events = (
        await (await fetch(base + "/api/admin/feedback/" + notified[0].id + "/events", {
          headers: { Cookie: await login(base) },
        })).json()
      ).items;
      assert.ok(events.some((event) => event.type === "alert"));

      await submit(base, "导出的按钮换个颜色", { ip: "10.8.4.2" });
      await app.waitForIdle();
      assert.equal(notified.length, 1);
    },
  );
});

// ---------- 首页动态与提交回执 ----------

test("提交回执：公开分诊接口返回标签与摘要，不泄露原文与联系方式", async () => {
  await withServer({}, async ({ base, app }) => {
    const created = await (
      await submit(base, "导出按钮点了没反应", { contact: "user@example.com", ip: "10.10.0.1" })
    ).json();
    await app.waitForIdle();

    const res = await fetch(base + "/api/feedback/" + created.id + "/analysis");
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, "done");
    assert.equal(data.analysis.category, "bug");
    assert.equal(data.analysis.categoryLabel, "功能故障");
    assert.equal(data.analysis.priority, "medium");
    assert.equal(data.analysis.priorityLabel, "中优先");
    assert.equal(data.analysis.module, "数据导出");
    assert.equal(typeof data.analysis.summary, "string");
    const raw = JSON.stringify(data);
    assert.equal(raw.includes("user@example.com"), false);
    assert.equal(raw.includes("导出按钮点了没反应"), false);

    assert.equal((await fetch(base + "/api/feedback/99999/analysis")).status, 404);
    assert.equal(
      (await fetch(base + "/api/feedback/" + created.id + "/analysis", { method: "POST" })).status,
      405,
    );
  });
});

test("提交回执：AI 尚未完成时返回 pending 且不带分析结果", async () => {
  const slow = async (content) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return goodResult(content);
  };
  await withServer({ classify: slow }, async ({ base, app }) => {
    const created = await (await submit(base, "加载很慢", { ip: "10.10.0.2" })).json();
    const res = await fetch(base + "/api/feedback/" + created.id + "/analysis");
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, "pending");
    assert.equal(data.analysis, null);
    await app.waitForIdle();
  });
});

test("首页最近解决：只公开已解决的摘要，按时间倒序、最多 4 条且不含原文与联系方式", async () => {
  await withServer({}, async ({ base, app }) => {
    const cookie = await login(base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      const created = await (
        await submit(base, "反馈内容" + i + " secret-marker", {
          contact: "u" + i + "@example.com",
          ip: "10.11.0." + (i + 1),
        })
      ).json();
      ids.push(created.id);
    }
    await app.waitForIdle();

    // 留第 3 条（i=2）保持待处理，其余标记为已解决
    for (let i = 0; i < 5; i += 1) {
      if (i === 2) continue;
      const res = await fetch(base + "/api/admin/feedback/" + ids[i], {
        method: "PATCH",
        headers,
        body: JSON.stringify({ status: "resolved" }),
      });
      assert.equal(res.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const data = await (await fetch(base + "/api/public/recent")).json();
    assert.equal(data.items.length, 4);
    assert.ok(data.items[0].summary.startsWith("导出按钮点击无反应（反馈内容4"));
    assert.equal(data.items[0].categoryLabel, "功能故障");
    assert.equal(data.items[0].module, "数据导出");
    assert.equal(typeof data.items[0].resolvedAt, "string");
    assert.equal("id" in data.items[0], false);

    const raw = JSON.stringify(data);
    assert.equal(raw.includes("@example.com"), false);
    assert.equal(raw.includes("secret-marker"), false);
    assert.equal(raw.includes("反馈内容2"), false);
  });
});
