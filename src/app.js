import fs from "node:fs";
import path from "node:path";
import {
  classify as defaultClassify,
  DEFAULT_MODEL,
  PROMPT_VERSION,
  TAXONOMY,
} from "./ai.js";
import {
  buildSessionCookie,
  clearSessionCookie,
  COOKIE_NAME,
  hashIp,
  parseCookies,
  safeEqual,
  signSession,
  verifySession,
} from "./auth.js";

export const STATUSES = ["new", "processing", "resolved", "ignored"];
export const RANGES = ["24h", "7d", "30d", "all"];

const STATUS_TEXT = { new: "待处理", processing: "处理中", resolved: "已解决", ignored: "已忽略" };
const CATEGORY_TEXT = {
  bug: "功能故障",
  feature: "新功能",
  ux: "体验优化",
  question: "使用咨询",
  praise: "好评认可",
  other: "其他",
};
const SENTIMENT_TEXT = { positive: "正面", neutral: "中性", negative: "负面" };
const PRIORITY_TEXT = { high: "高优先", medium: "中优先", low: "低优先" };
const AI_STATUS_TEXT = { done: "已完成", pending: "分析中", failed: "失败" };

const RATE_LIMIT_PER_HOUR = 5;
const PAGE_SIZE_DEFAULT = 15;
const PAGE_SIZE_MAX = 50;
const ATTEMPT_LIMIT = 3;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const EXPORT_LIMIT = 5000;
const MAX_BODY_BYTES = 64 * 1024;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?\d[\d\s-]{5,19}$/;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

const nowIso = () => new Date().toISOString();

function sendJson(res, status, payload, headers = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "请求内容过大");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.trim() === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "请求内容不是合法的 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "请求内容必须是 JSON 对象");
  }
  return parsed;
}

function clientIp(req, trustProxy = false) {
  // 只有明确信任反向代理（Cloudflare / Nginx）时才读取转发头，否则可被伪造绕过限流
  if (trustProxy) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim() !== "") return cf.trim();
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim() !== "") {
      const first = forwarded.split(",")[0].trim();
      if (first) return first;
    }
  }
  return req.socket?.remoteAddress || "unknown";
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  // 防止 CSV 公式注入：以 = + - @ 或制表符/回车开头的内容在 Excel 里会被当公式执行
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function createApp({ db, config, classify = defaultClassify, notify, logger = console }) {
  const publicDir = config.publicDir;
  const inFlight = new Set();
  const activeIds = new Set();
  const loginFailures = new Map();
  let sweeping = false;
  let batch = { running: false, total: 0, done: 0, failed: 0, skipped: 0, startedAt: null };

  // ---------- 数据访问 ----------

  function getFeedback(id) {
    return db.prepare("SELECT * FROM feedback WHERE id = ?").get(id);
  }

  function logEvent(feedbackId, type, detail, actor = "系统") {
    db.prepare(
      "INSERT INTO feedback_events (feedback_id, type, detail, actor, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(feedbackId, type, String(detail).slice(0, 300), actor, nowIso());
  }

  function getEvents(feedbackId) {
    return db
      .prepare(
        "SELECT id, type, detail, actor, created_at FROM feedback_events WHERE feedback_id = ? ORDER BY id ASC",
      )
      .all(feedbackId);
  }

  /** 高优先级提醒：默认 POST 到 ALERT_WEBHOOK_URL（兼容企业微信 / 钉钉群机器人文本消息格式） */
  const sendAlert =
    notify ||
    (async (item) => {
      if (!config.alertWebhookUrl) return false;
      const text = [
        "【反馈雷达】收到一条高优先反馈 " + "#" + String(item.id).padStart(4, "0"),
        "摘要：" + (item.summary || "（无）"),
        "模块：" + (item.module || "整体"),
        "内容：" + String(item.content).replace(/\s+/g, " ").slice(0, 120),
      ].join("\n");
      const response = await fetch(config.alertWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ msgtype: "text", text: { content: text } }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("提醒 Webhook 返回 " + response.status);
      return true;
    });

  function currentUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const payload = verifySession(cookies[COOKIE_NAME], config.sessionSecret);
    return payload ? payload.u : null;
  }

  function requireAdmin(req) {
    const user = currentUser(req);
    if (!user) throw new HttpError(401, "请先登录管理后台");
    return user;
  }

  function loginBlocked(ip) {
    const entry = loginFailures.get(ip);
    if (!entry) return false;
    if (entry.until <= Date.now()) {
      loginFailures.delete(ip);
      return false;
    }
    return entry.count >= LOGIN_MAX_FAILURES;
  }

  function recordLoginFailure(ip) {
    const now = Date.now();
    const entry = loginFailures.get(ip);
    if (!entry || entry.until <= now) {
      loginFailures.set(ip, { count: 1, until: now + LOGIN_WINDOW_MS });
    } else {
      entry.count += 1;
    }
  }

  // ---------- AI 分类任务 ----------

  function track(promise) {
    const job = promise.catch(() => false).finally(() => inFlight.delete(job));
    inFlight.add(job);
    return job;
  }

  async function runClassification(id, content, { force = false, trigger = "auto" } = {}) {
    if (activeIds.has(id)) return false;
    const before = getFeedback(id);
    if (!before) return false;
    // 人工校准过的反馈默认不覆盖，只有显式 force 才允许重跑
    if (before.human_edited && !force) return false;
    activeIds.add(id);
    const startedAt = Date.now();

    db.prepare(
      "UPDATE feedback SET ai_attempts = ai_attempts + 1, ai_status = 'pending', updated_at = ? WHERE id = ?",
    ).run(nowIso(), id);

    try {
      const result = await classify(content, {
        apiKey: config.deepseekApiKey,
        model: config.deepseekModel || DEFAULT_MODEL,
      });
      if (!getFeedback(id)) return false; // 分析过程中被删除
      db.prepare(
        `UPDATE feedback
            SET category = ?, sentiment = ?, priority = ?, module = ?, summary = ?, quote = ?,
                confidence = ?, ai_status = 'done', ai_error = NULL, ai_model = ?,
                ai_prompt_version = ?, ai_tokens_in = ?, ai_tokens_out = ?, ai_latency_ms = ?,
                human_edited = 0, updated_at = ?
          WHERE id = ?`,
      ).run(
        result.category,
        result.sentiment,
        result.priority,
        result.module,
        result.summary,
        result.quote || "",
        result.confidence,
        result.model || config.deepseekModel || DEFAULT_MODEL,
        PROMPT_VERSION,
        result.tokensIn ?? 0,
        result.tokensOut ?? 0,
        result.latencyMs ?? Date.now() - startedAt,
        nowIso(),
        id,
      );

      const label = [
        CATEGORY_TEXT[result.category],
        SENTIMENT_TEXT[result.sentiment],
        PRIORITY_TEXT[result.priority],
      ]
        .filter(Boolean)
        .join(" / ");
      const prefix =
        trigger === "manual"
          ? "重新分析完成"
          : trigger === "batch"
            ? "批量重新分析完成"
            : "AI 自动分诊完成";
      logEvent(
        id,
        "ai",
        `${prefix}：${label}${result.module ? " · 模块「" + result.module + "」" : ""}`,
        trigger === "manual" ? "管理员" : "系统",
      );

      const updated = getFeedback(id);
      if (updated && updated.priority === "high") {
        track(
          Promise.resolve()
            .then(() => sendAlert(updated))
            .then((sent) => {
              if (sent) logEvent(id, "alert", "已发送高优先提醒");
            })
            .catch((error) => {
              logger.error?.(
                `[反馈雷达] 高优先提醒发送失败：${error instanceof Error ? error.message : error}`,
              );
            }),
        );
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      db.prepare(
        "UPDATE feedback SET ai_status = 'failed', ai_error = ?, ai_latency_ms = ?, updated_at = ? WHERE id = ?",
      ).run(message.slice(0, 300), Date.now() - startedAt, nowIso(), id);
      if (getFeedback(id)) logEvent(id, "ai_failed", "AI 分析失败：" + message);
      logger.error?.(`[反馈雷达] 反馈 #${id} 的 AI 分析失败：${message}`);
      return false;
    } finally {
      activeIds.delete(id);
    }
  }

  function launchClassification(id, content) {
    track(runClassification(id, content));
  }

  async function waitForIdle() {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }

  /** 批量重新分类改为后台任务：请求立刻返回，前端轮询进度，避免长请求超时 */
  function startBatchReclassify({ force = false } = {}) {
    if (batch.running) throw new HttpError(409, "已有重新分析任务在进行中，请稍候");
    const rows = db
      .prepare(
        "SELECT id, content, human_edited FROM feedback WHERE ai_status IN ('pending', 'failed') ORDER BY id ASC LIMIT 50",
      )
      .all()
      .filter((row) => !activeIds.has(row.id));
    const candidates = rows.filter((row) => force || !row.human_edited);
    const skipped = rows.length - candidates.length;
    if (candidates.length === 0) return { started: false, total: 0, skipped };

    batch = {
      running: true,
      total: candidates.length,
      done: 0,
      failed: 0,
      skipped,
      startedAt: nowIso(),
    };
    track(
      (async () => {
        try {
          for (const row of candidates) {
            db.prepare("UPDATE feedback SET ai_attempts = 0 WHERE id = ?").run(row.id);
            const ok = await runClassification(row.id, row.content, {
              force,
              trigger: "batch",
            });
            if (ok) batch.done += 1;
            else batch.failed += 1;
          }
        } finally {
          batch.running = false;
        }
      })(),
    );
    return { started: true, total: candidates.length, skipped };
  }

  /** 定时兜底：把还没分析成功、且重试次数未超限、未被人工校准的反馈重新交给 AI */
  async function sweep() {
    if (sweeping || batch.running) return 0;
    sweeping = true;
    try {
      const rows = db
        .prepare(
          "SELECT id, content FROM feedback WHERE ai_status IN ('pending', 'failed') AND ai_attempts < ? AND human_edited = 0 ORDER BY id ASC LIMIT 5",
        )
        .all(ATTEMPT_LIMIT);
      let handled = 0;
      for (const row of rows) {
        if (activeIds.has(row.id)) continue;
        await runClassification(row.id, row.content);
        handled += 1;
      }
      return handled;
    } finally {
      sweeping = false;
    }
  }

  // ---------- 列表查询 ----------

  function parseFilters(searchParams) {
    const where = [];
    const params = [];

    const pick = (key, allowed) => {
      const value = searchParams.get(key);
      if (value === null || value === "") return null;
      if (!allowed.includes(value)) {
        throw new HttpError(400, `筛选条件 ${key} 的取值不合法`);
      }
      return value;
    };

    const category = pick("category", TAXONOMY.category);
    const sentiment = pick("sentiment", TAXONOMY.sentiment);
    const priority = pick("priority", TAXONOMY.priority);
    const status = pick("status", STATUSES);
    const range = pick("range", RANGES);
    const ai = pick("ai", ["problem"]);

    if (category) {
      where.push("category = ?");
      params.push(category);
    }
    if (sentiment) {
      where.push("sentiment = ?");
      params.push(sentiment);
    }
    if (priority) {
      where.push("priority = ?");
      params.push(priority);
    }
    if (status) {
      where.push("status = ?");
      params.push(status);
    }
    if (ai === "problem") {
      where.push("ai_status IN ('pending', 'failed') AND human_edited = 0");
    }
    if (range && range !== "all") {
      const span = { "24h": 86400000, "7d": 7 * 86400000, "30d": 30 * 86400000 }[range];
      where.push("created_at >= ?");
      params.push(new Date(Date.now() - span).toISOString());
    }

    const keyword = (searchParams.get("q") || "").trim().slice(0, 60);
    if (keyword) {
      const like = `%${keyword.replace(/[\\%_]/g, (ch) => "\\" + ch)}%`;
      where.push(
        "(content LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR module LIKE ? ESCAPE '\\' OR contact LIKE ? ESCAPE '\\')",
      );
      params.push(like, like, like, like);
    }

    return {
      clause: where.length ? `WHERE ${where.join(" AND ")}` : "",
      params,
    };
  }

  function globalCounts() {
    const zero = (keys) => Object.fromEntries(keys.map((key) => [key, 0]));

    const status = zero(STATUSES);
    for (const row of db
      .prepare("SELECT status, COUNT(*) AS n FROM feedback GROUP BY status")
      .all()) {
      if (row.status in status) status[row.status] = Number(row.n);
    }

    // 还没有分类结果的反馈归到 "pending"
    const category = zero([...TAXONOMY.category, "pending"]);
    for (const row of db
      .prepare(
        "SELECT COALESCE(category, 'pending') AS c, COUNT(*) AS n FROM feedback GROUP BY c",
      )
      .all()) {
      if (row.c in category) category[row.c] = Number(row.n);
    }

    const priority = zero(TAXONOMY.priority);
    for (const row of db
      .prepare(
        "SELECT priority, COUNT(*) AS n FROM feedback WHERE priority IS NOT NULL GROUP BY priority",
      )
      .all()) {
      if (row.priority in priority) priority[row.priority] = Number(row.n);
    }

    // 已人工校准的反馈即使 AI 失败也不再计入“待处理”，避免后台一直提示失败
    const ai = zero(["done", "pending", "failed"]);
    for (const row of db
      .prepare(
        `SELECT CASE WHEN ai_status = 'failed' AND human_edited = 1 THEN 'done' ELSE ai_status END AS state,
                COUNT(*) AS n
           FROM feedback GROUP BY state`,
      )
      .all()) {
      if (row.state in ai) ai[row.state] = Number(row.n);
    }

    const total = Object.values(status).reduce((sum, n) => sum + n, 0);
    const highOpen = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM feedback WHERE priority = 'high' AND status NOT IN ('resolved', 'ignored')",
        )
        .get().n,
    );

    return { total, status, category, priority, ai, highOpen };
  }

  // ---------- 公开的动态数据 ----------

  const PUBLIC_ANALYSIS_TTL_MS = 24 * 3600 * 1000;

  /** 提交回执轮询用：只返回分诊标签与摘要，不含原文与联系方式；仅限 24 小时内提交的记录 */
  function handlePublicAnalysis(res, id) {
    const row = db
      .prepare(
        `SELECT ai_status, category, sentiment, priority, module, summary, created_at
           FROM feedback WHERE id = ?`,
      )
      .get(id);
    const expired =
      !row || String(row.created_at) < new Date(Date.now() - PUBLIC_ANALYSIS_TTL_MS).toISOString();
    if (expired) throw new HttpError(404, "反馈不存在或已超过查询时限");
    const done = row.ai_status === "done";
    return sendJson(res, 200, {
      status: row.ai_status,
      analysis: done
        ? {
            category: row.category,
            categoryLabel: CATEGORY_TEXT[row.category] || "其他",
            priority: row.priority,
            priorityLabel: PRIORITY_TEXT[row.priority] || "",
            module: row.module || null,
            summary: row.summary || null,
          }
        : null,
    });
  }

  /** 首页“最近解决”：只公开已解决条目的类型、模块与 AI 摘要，不含原文与联系方式 */
  function handlePublicRecent(res) {
    const rows = db
      .prepare(
        `SELECT category, priority, module, summary, updated_at
           FROM feedback
          WHERE status = 'resolved' AND ai_status = 'done'
            AND summary IS NOT NULL AND summary <> ''
          ORDER BY updated_at DESC, id DESC
          LIMIT 4`,
      )
      .all();
    return sendJson(res, 200, {
      items: rows.map((row) => ({
        category: row.category,
        categoryLabel: CATEGORY_TEXT[row.category] || "其他",
        priority: row.priority,
        module: row.module || null,
        summary: row.summary,
        resolvedAt: row.updated_at,
      })),
    });
  }

  // ---------- 路由 ----------

  async function handleCreateFeedback(req, res) {
    const body = await readJsonBody(req);
    const rawContent = body.content;
    if (typeof rawContent !== "string" || rawContent.trim() === "") {
      throw new HttpError(400, "请填写反馈内容");
    }
    const content = rawContent.trim();
    if (content.length > 2000) {
      throw new HttpError(400, "反馈内容不能超过 2000 字");
    }

    // 蜜罐字段：正常用户看不到这个输入框，填了的就是机器人
    if (typeof body.website === "string" && body.website.trim() !== "") {
      return sendJson(res, 201, { ok: true, id: 0, ticket: "----" });
    }

    let contact = null;
    if (body.contact !== undefined && body.contact !== null) {
      if (typeof body.contact !== "string") throw new HttpError(400, "联系方式格式不正确");
      const trimmed = body.contact.trim();
      if (trimmed.length > 120) throw new HttpError(400, "联系方式不能超过 120 个字符");
      if (trimmed !== "" && !EMAIL_RE.test(trimmed) && !PHONE_RE.test(trimmed)) {
        throw new HttpError(400, "联系方式请填写邮箱或手机号");
      }
      contact = trimmed === "" ? null : trimmed;
    }

    let source = "网页表单";
    if (body.source !== undefined && body.source !== null) {
      if (typeof body.source !== "string") throw new HttpError(400, "来源格式不正确");
      const trimmed = body.source.trim();
      if (trimmed !== "") source = trimmed.slice(0, 40);
    }

    const ipHash = hashIp(clientIp(req, config.trustProxy), config.sessionSecret);
    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const recent = Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM feedback WHERE ip_hash = ? AND created_at >= ?")
        .get(ipHash, hourAgo).n,
    );
    if (recent >= RATE_LIMIT_PER_HOUR) {
      throw new HttpError(429, "提交太频繁了，请一小时后再试", { "Retry-After": "3600" });
    }

    const timestamp = nowIso();
    const info = db
      .prepare(
        `INSERT INTO feedback (content, contact, source, ip_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(content, contact, source, ipHash, timestamp, timestamp);
    const id = Number(info.lastInsertRowid);
    logEvent(id, "created", "用户提交反馈（来源：" + source + "）", "访客");

    launchClassification(id, content);

    return sendJson(res, 201, { ok: true, id, ticket: String(id).padStart(4, "0") });
  }

  async function handleAdminList(req, res, url) {
    requireAdmin(req);
    const { clause, params } = parseFilters(url.searchParams);

    const page = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
    const pageSizeRaw = Number.parseInt(
      url.searchParams.get("pageSize") || String(PAGE_SIZE_DEFAULT),
      10,
    );
    const pageSize = Math.min(
      PAGE_SIZE_MAX,
      Math.max(5, Number.isFinite(pageSizeRaw) ? pageSizeRaw : PAGE_SIZE_DEFAULT),
    );

    const total = Number(
      db.prepare(`SELECT COUNT(*) AS n FROM feedback ${clause}`).get(...params).n,
    );
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const items = db
      .prepare(
        `SELECT * FROM feedback ${clause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, (safePage - 1) * pageSize);

    // 相似反馈聚合：模块 + 摘要完全相同的记录视为同一议题，附带同议题条数
    const groups = new Map();
    for (const row of db
      .prepare(
        "SELECT module, summary, COUNT(*) AS n FROM feedback WHERE summary IS NOT NULL AND summary <> '' GROUP BY module, summary HAVING COUNT(*) > 1",
      )
      .all()) {
      groups.set(`${row.module ?? ""}|${row.summary}`, Number(row.n));
    }
    const enriched = items.map((item) => ({
      ...item,
      similar_count:
        item.summary && groups.has(`${item.module ?? ""}|${item.summary}`)
          ? groups.get(`${item.module ?? ""}|${item.summary}`)
          : 1,
    }));

    return sendJson(res, 200, {
      items: enriched,
      page: safePage,
      pageSize,
      total,
      totalPages,
      counts: globalCounts(),
    });
  }

  async function handleAdminUpdate(req, res, id) {
    requireAdmin(req);
    const existing = getFeedback(id);
    if (!existing) throw new HttpError(404, "这条反馈不存在");

    const body = await readJsonBody(req);
    const sets = [];
    const values = [];
    const changes = [];
    let humanEdited = false;

    const enumFields = {
      category: { allowed: TAXONOMY.category, label: "类型", text: CATEGORY_TEXT, nullable: true },
      sentiment: { allowed: TAXONOMY.sentiment, label: "情绪", text: SENTIMENT_TEXT, nullable: true },
      priority: { allowed: TAXONOMY.priority, label: "优先级", text: PRIORITY_TEXT, nullable: true },
      status: { allowed: STATUSES, label: "状态", text: STATUS_TEXT, nullable: false },
    };
    for (const [field, meta] of Object.entries(enumFields)) {
      if (body[field] === undefined) continue;
      const value = body[field];
      if (value === null) {
        if (!meta.nullable) throw new HttpError(400, "处理状态不能为空");
      } else if (!meta.allowed.includes(value)) {
        throw new HttpError(400, `字段 ${field} 的取值不合法`);
      }
      if ((existing[field] ?? null) === value) continue;
      sets.push(`${field} = ?`);
      values.push(value);
      if (field !== "status") humanEdited = true;
      const before = meta.text[existing[field]] || existing[field] || "未设置";
      const after = value === null ? "未设置" : meta.text[value] || value;
      changes.push(`${meta.label}：${before} → ${after}`);
    }

    if (body.summary !== undefined) {
      if (typeof body.summary !== "string" || body.summary.trim() === "") {
        throw new HttpError(400, "摘要不能为空");
      }
      if (body.summary.trim().length > 60) {
        throw new HttpError(400, "摘要不能超过 60 个字");
      }
      const summary = body.summary.trim();
      if (summary !== (existing.summary ?? "")) {
        sets.push("summary = ?");
        values.push(summary);
        humanEdited = true;
        changes.push("摘要已修改");
      }
    }

    if (body.assignee !== undefined) {
      if (body.assignee !== null && typeof body.assignee !== "string") {
        throw new HttpError(400, "负责人格式不正确");
      }
      const assignee = typeof body.assignee === "string" ? body.assignee.trim() : "";
      if (assignee.length > 30) throw new HttpError(400, "负责人不能超过 30 个字");
      const next = assignee === "" ? null : assignee;
      if (next !== (existing.assignee ?? null)) {
        sets.push("assignee = ?");
        values.push(next);
        changes.push(next ? `负责人：${existing.assignee || "未分配"} → ${next}` : "已取消负责人");
      }
    }

    if (body.contact !== undefined) {
      // 只允许清除联系方式（用于隐私删除请求），不允许在这里改写
      if (body.contact !== null && body.contact !== "") {
        throw new HttpError(400, "联系方式仅支持清除");
      }
      if (existing.contact) {
        sets.push("contact = NULL");
        changes.push("已清除联系方式");
      }
    }

    if (body.note !== undefined) {
      if (body.note !== null && typeof body.note !== "string") {
        throw new HttpError(400, "备注格式不正确");
      }
      const note = typeof body.note === "string" ? body.note.trim() : "";
      if (note.length > 1000) throw new HttpError(400, "备注不能超过 1000 个字");
      const next = note === "" ? null : note;
      if (next !== (existing.note ?? null)) {
        sets.push("note = ?");
        values.push(next);
        changes.push(next ? "备注已更新" : "已清空备注");
      }
    }

    if (sets.length === 0) {
      return sendJson(res, 200, { ok: true, item: existing, unchanged: true });
    }

    if (humanEdited) sets.push("human_edited = 1");
    sets.push("updated_at = ?");
    values.push(nowIso());

    db.prepare(`UPDATE feedback SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
    logEvent(id, humanEdited ? "calibrated" : "updated", changes.join("；"), "管理员");
    return sendJson(res, 200, { ok: true, item: getFeedback(id) });
  }

  async function handleReclassifyOne(req, res, id) {
    requireAdmin(req);
    const item = getFeedback(id);
    if (!item) throw new HttpError(404, "这条反馈不存在");
    if (activeIds.has(id)) throw new HttpError(409, "这条反馈正在分析中，请稍候");
    const body = await readJsonBody(req);
    const force = body.force === true;
    if (item.human_edited && !force) {
      throw new HttpError(
        409,
        "该反馈已人工校准，重新分析会覆盖人工修改的标签；如确需覆盖，请确认后强制重跑",
      );
    }
    db.prepare("UPDATE feedback SET ai_attempts = 0 WHERE id = ?").run(id);
    const ok = await runClassification(id, item.content, { force, trigger: "manual" });
    return sendJson(res, 200, { ok, item: getFeedback(id) });
  }

  async function handleReclassifyBatch(req, res) {
    requireAdmin(req);
    const body = await readJsonBody(req);
    const result = startBatchReclassify({ force: body.force === true });
    return sendJson(res, 200, { ok: true, ...result });
  }

  async function handleReclassifyStatus(req, res) {
    requireAdmin(req);
    return sendJson(res, 200, { ok: true, ...batch });
  }

  async function handleAdminDelete(req, res, id) {
    requireAdmin(req);
    const item = getFeedback(id);
    if (!item) throw new HttpError(404, "这条反馈不存在");
    db.prepare("DELETE FROM feedback_events WHERE feedback_id = ?").run(id);
    db.prepare("DELETE FROM feedback WHERE id = ?").run(id);
    return sendJson(res, 200, { ok: true, id });
  }

  async function handleEvents(req, res, id) {
    requireAdmin(req);
    const item = getFeedback(id);
    if (!item) throw new HttpError(404, "这条反馈不存在");
    return sendJson(res, 200, { ok: true, items: getEvents(id) });
  }

  async function handleExport(req, res, url) {
    requireAdmin(req);
    const { clause, params } = parseFilters(url.searchParams);
    const rows = db
      .prepare(
        `SELECT * FROM feedback ${clause} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...params, EXPORT_LIMIT);
    const total = Number(
      db.prepare(`SELECT COUNT(*) AS n FROM feedback ${clause}`).get(...params).n,
    );

    const header = [
      "编号",
      "提交时间",
      "内容",
      "联系方式",
      "来源",
      "处理状态",
      "类型",
      "情感",
      "优先级",
      "涉及模块",
      "摘要",
      "置信度",
      "AI状态",
      "人工校准",
      "备注",
      "原句引用",
      "负责人",
      "AI失败原因",
    ];
    const lines = [header.map(csvCell).join(",")];
    for (const row of rows) {
      lines.push(
        [
          row.id,
          row.created_at,
          row.content,
          row.contact,
          row.source,
          STATUS_TEXT[row.status] || row.status,
          CATEGORY_TEXT[row.category] || row.category,
          SENTIMENT_TEXT[row.sentiment] || row.sentiment,
          PRIORITY_TEXT[row.priority] || row.priority,
          row.module,
          row.summary,
          row.confidence,
          AI_STATUS_TEXT[row.ai_status] || row.ai_status,
          row.human_edited ? "是" : "否",
          row.note,
          row.quote,
          row.assignee,
          row.ai_error,
        ]
          .map(csvCell)
          .join(","),
      );
    }

    const csv = "\uFEFF" + lines.join("\r\n") + "\r\n";
    const filename = `feedback-radar-${new Date().toISOString().slice(0, 10)}.csv`;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Export-Rows": String(rows.length),
      "X-Export-Total": String(total),
      "X-Export-Truncated": String(total > rows.length),
    });
    res.end(csv);
  }

  // ---------- 静态资源 ----------

  function serveFile(res, filePath, cacheControl = "no-cache") {
    let content;
    try {
      content = fs.readFileSync(filePath);
    } catch {
      throw new HttpError(404, "页面不存在");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": cacheControl,
    });
    res.end(content);
  }

  function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      throw new HttpError(405, "不支持的请求方法");
    }
    if (pathname === "/" || pathname === "/index.html") {
      return serveFile(res, path.join(publicDir, "index.html"));
    }
    if (pathname === "/admin" || pathname === "/admin/" || pathname === "/admin.html") {
      return serveFile(res, path.join(publicDir, "admin.html"), "no-store");
    }
    if (pathname === "/favicon.ico") {
      res.writeHead(204, { "Cache-Control": "max-age=86400" });
      return res.end();
    }
    const asset = pathname.match(/^\/assets\/([A-Za-z0-9._-]+)$/);
    if (asset) {
      return serveFile(res, path.join(publicDir, "assets", asset[1]));
    }
    throw new HttpError(404, "页面不存在");
  }

  // ---------- 主处理器 ----------

  async function route(req, res) {
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;
    const method = req.method || "GET";

    if (pathname === "/api/health" && method === "GET") {
      return sendJson(res, 200, { ok: true, time: nowIso() });
    }

    if (pathname === "/api/public/summary" && method === "GET") {
      const counts = globalCounts();
      const handled = counts.status.resolved + counts.status.ignored;
      return sendJson(res, 200, { total: counts.total, handled });
    }

    if (pathname === "/api/feedback") {
      if (method !== "POST") throw new HttpError(405, "不支持的请求方法");
      return handleCreateFeedback(req, res);
    }

    if (pathname === "/api/public/recent" && method === "GET") {
      return handlePublicRecent(res);
    }

    const publicAnalysis = pathname.match(/^\/api\/feedback\/(\d+)\/analysis$/);
    if (publicAnalysis) {
      if (method !== "GET") throw new HttpError(405, "不支持的请求方法");
      return handlePublicAnalysis(res, Number(publicAnalysis[1]));
    }

    if (pathname === "/api/admin/login") {
      if (method !== "POST") throw new HttpError(405, "不支持的请求方法");
      const ip = clientIp(req, config.trustProxy);
      if (loginBlocked(ip)) {
        throw new HttpError(429, "登录尝试过于频繁，请十分钟后再试");
      }
      const body = await readJsonBody(req);
      const username = typeof body.username === "string" ? body.username : "";
      const password = typeof body.password === "string" ? body.password : "";
      const ok =
        safeEqual(username, config.adminUsername) && safeEqual(password, config.adminPassword);
      if (!ok) {
        recordLoginFailure(ip);
        throw new HttpError(401, "用户名或密码不正确");
      }
      loginFailures.delete(ip);
      const token = signSession(config.adminUsername, config.sessionSecret);
      return sendJson(
        res,
        200,
        { ok: true, username: config.adminUsername },
        { "Set-Cookie": buildSessionCookie(token, { secure: config.secureCookies }) },
      );
    }

    if (pathname === "/api/admin/logout") {
      if (method !== "POST") throw new HttpError(405, "不支持的请求方法");
      return sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
    }

    if (pathname === "/api/admin/me" && method === "GET") {
      const user = requireAdmin(req);
      return sendJson(res, 200, { ok: true, username: user });
    }

    if (pathname === "/api/admin/feedback" && method === "GET") {
      return handleAdminList(req, res, url);
    }

    if (pathname === "/api/admin/reclassify") {
      if (method !== "POST") throw new HttpError(405, "不支持的请求方法");
      return handleReclassifyBatch(req, res);
    }

    if (pathname === "/api/admin/reclassify/status" && method === "GET") {
      return handleReclassifyStatus(req, res);
    }

    if (pathname === "/api/admin/export.csv") {
      if (method !== "GET") throw new HttpError(405, "不支持的请求方法");
      return handleExport(req, res, url);
    }

    const single = pathname.match(/^\/api\/admin\/feedback\/(\d+)$/);
    if (single) {
      const id = Number(single[1]);
      if (method === "PATCH") return handleAdminUpdate(req, res, id);
      if (method === "DELETE") return handleAdminDelete(req, res, id);
      throw new HttpError(405, "不支持的请求方法");
    }

    const events = pathname.match(/^\/api\/admin\/feedback\/(\d+)\/events$/);
    if (events) {
      if (method !== "GET") throw new HttpError(405, "不支持的请求方法");
      return handleEvents(req, res, Number(events[1]));
    }

    const singleReclassify = pathname.match(/^\/api\/admin\/feedback\/(\d+)\/reclassify$/);
    if (singleReclassify) {
      if (method !== "POST") throw new HttpError(405, "不支持的请求方法");
      return handleReclassifyOne(req, res, Number(singleReclassify[1]));
    }

    if (pathname.startsWith("/api/")) {
      throw new HttpError(404, "接口不存在");
    }

    return serveStatic(req, res, pathname);
  }

  async function handler(req, res) {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(res, error.status, { error: error.message }, error.headers);
      }
      logger.error?.("[反馈雷达] 未处理的异常：", error);
      return sendJson(res, 500, { error: "服务器开小差了，请稍后再试" });
    }
  }

  return {
    handler,
    runClassification,
    waitForIdle,
    sweep,
  };
}
