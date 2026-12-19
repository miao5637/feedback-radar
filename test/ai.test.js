import assert from "node:assert/strict";
import test from "node:test";
import { classify, normalizeResult, PROMPT_VERSION } from "../src/ai.js";

function validRaw(overrides = {}) {
  return {
    category: "bug",
    sentiment: "negative",
    priority: "medium",
    module: "数据导出",
    summary: "导出按钮点击无反应",
    quote: "导出按钮点了没反应",
    confidence: 0.8,
    ...overrides,
  };
}

test("normalizeResult：接受合法结果并做长度与范围约束", () => {
  const result = normalizeResult(
    validRaw({ confidence: 3, summary: "  " + "很".repeat(80) + "  ", module: " 很长的模块名称超过六个字的限制 ", quote: "引".repeat(80) }),
  );
  assert.equal(result.category, "bug");
  assert.equal(result.confidence, 1);
  assert.equal(result.summary.length, 30);
  assert.equal(result.module.length, 6);
  assert.equal(result.quote.length, 40);
});

test("normalizeResult：非法标签或空摘要直接拒绝", () => {
  assert.throws(() => normalizeResult(validRaw({ category: "crash" })), /未知的类型标签/);
  assert.throws(() => normalizeResult(validRaw({ sentiment: "angry" })), /未知的情感标签/);
  assert.throws(() => normalizeResult(validRaw({ priority: "urgent" })), /未知的优先级标签/);
  assert.throws(() => normalizeResult(validRaw({ summary: "" })), /没有给出摘要/);
  assert.throws(() => normalizeResult(null), /不是 JSON 对象/);
});

test("normalizeResult：缺失的可选字段给出安全默认值", () => {
  const raw = validRaw();
  delete raw.module;
  delete raw.quote;
  delete raw.confidence;
  const result = normalizeResult(raw);
  assert.equal(result.module, "整体");
  assert.equal(result.quote, "");
  assert.equal(result.confidence, 0.5);
});

test("classify：调用 DeepSeek 并解析带代码块围栏的 JSON", async () => {
  let requestBody = null;
  let requestUrl = "";
  const fetchImpl = async (url, init) => {
    requestUrl = String(url);
    requestBody = JSON.parse(init.body);
    return Response.json({
      choices: [
        {
          message: {
            content: "```json\n" + JSON.stringify(validRaw({ confidence: 0.72 })) + "\n```",
          },
        },
      ],
      usage: { prompt_tokens: 321, completion_tokens: 88 },
    });
  };

  const result = await classify("导出按钮点了没反应", {
    apiKey: "sk-test",
    fetchImpl,
    retryDelayMs: 1,
  });

  assert.equal(requestUrl, "https://api.deepseek.com/chat/completions");
  assert.equal(requestBody.model, "deepseek-chat");
  assert.equal(requestBody.response_format.type, "json_object");
  assert.match(requestBody.messages[0].content, /产品运营分析师/);
  assert.match(requestBody.messages[1].content, /"content":"导出按钮点了没反应"/);
  assert.equal(result.category, "bug");
  assert.equal(result.confidence, 0.72);
  assert.equal(result.tokensIn, 321);
  assert.equal(result.tokensOut, 88);
  assert.equal(result.model, "deepseek-chat");
  assert.ok(PROMPT_VERSION.startsWith("radar-"));
});

test("classify：遇到 5xx 会重试，成功即返回", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) return new Response("busy", { status: 503 });
    return Response.json({
      choices: [{ message: { content: JSON.stringify(validRaw()) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  };
  const result = await classify("太卡了", { apiKey: "sk-test", fetchImpl, retryDelayMs: 1 });
  assert.equal(calls, 3);
  assert.equal(result.summary, "导出按钮点击无反应");
});

test("classify：401 不重试，直接抛出可操作的错误说明", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response("unauthorized", { status: 401 });
  };
  await assert.rejects(
    classify("不好用", { apiKey: "sk-bad", fetchImpl, retryDelayMs: 1 }),
    /DeepSeek API Key 无效或已失效.*HTTP 401/,
  );
  assert.equal(calls, 1);
});

test("classify：402 余额不足给出中文提示且不重试", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402 });
  };
  await assert.rejects(
    classify("导出失败", { apiKey: "sk-poor", fetchImpl, retryDelayMs: 1 }),
    /账户余额不足.*402/,
  );
  assert.equal(calls, 1);
});

test("classify：没有配置 API Key 时立即报错", async () => {
  await assert.rejects(classify("任意内容", { apiKey: "" }), /未配置 DEEPSEEK_API_KEY/);
});
