/**
 * 提示词评测脚本：用一批人工标注的反馈样本跑一遍分类，
 * 输出字段准确率、混淆矩阵与未命中明细，并把结果写成 Markdown 报告。
 *
 * 用法：
 *   npm run eval                         # 用 .env 里的 Key 与模型跑全部样本
 *   npm run eval -- --model deepseek-reasoner
 *   npm run eval -- --out eval/report.md --concurrency 3
 *   npm run eval -- --limit 10           # 只跑前 10 条，快速冒烟
 *   npm run eval -- --no-write           # 只在终端输出，不写报告文件
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { classify, PROMPT_VERSION } from "../src/ai.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = loadConfig(rootDir);

const FIELDS = ["category", "sentiment", "priority"];
const LABELS = {
  category: ["bug", "feature", "ux", "question", "praise", "other"],
  sentiment: ["positive", "neutral", "negative"],
  priority: ["high", "medium", "low"],
};
const FIELD_TEXT = { category: "类型", sentiment: "情感", priority: "优先级" };
const LABEL_TEXT = {
  bug: "功能故障",
  feature: "新功能",
  ux: "体验优化",
  question: "使用咨询",
  praise: "好评认可",
  other: "其他",
  positive: "正面",
  neutral: "中性",
  negative: "负面",
  high: "高优先",
  medium: "中优先",
  low: "低优先",
};

function parseArgs(argv) {
  const args = { model: config.deepseekModel || "deepseek-chat", out: "eval/report.md", concurrency: 3, limit: 0, write: true };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === "--model" && next) args.model = next;
    else if (key === "--out" && next) args.out = next;
    else if (key === "--concurrency" && next) args.concurrency = Math.max(1, Number(next) || 1);
    else if (key === "--limit" && next) args.limit = Math.max(0, Number(next) || 0);
    else if (key === "--no-write") args.write = false;
  }
  return args;
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function pct(correct, total) {
  return total === 0 ? "—" : ((correct / total) * 100).toFixed(1) + "%";
}

function printMatrix(title, labels, matrix) {
  console.log("\n" + title + "（行=人工标注，列=模型判断）");
  const header = ["".padEnd(8), ...labels.map((label) => LABEL_TEXT[label] || label)];
  console.log(header.join("\t"));
  for (const expected of labels) {
    const row = [LABEL_TEXT[expected] || expected];
    for (const predicted of labels) row.push(String(matrix[expected]?.[predicted] || 0));
    console.log(row.join("\t"));
  }
}

function markdownMatrix(title, labels, matrix) {
  const lines = [`### ${title}`, ""];
  lines.push("| 人工标注 ↓ / 模型判断 → | " + labels.map((label) => LABEL_TEXT[label] || label).join(" | ") + " |");
  lines.push("|---|" + labels.map(() => "---").join("|") + "|");
  for (const expected of labels) {
    const cells = labels.map((predicted) => String(matrix[expected]?.[predicted] || 0));
    lines.push(`| **${LABEL_TEXT[expected] || expected}** | ${cells.join(" | ")} |`);
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!config.deepseekApiKey) {
    console.error("缺少 DEEPSEEK_API_KEY：请先在 .env 中配置（可参考 .env.example）");
    process.exit(1);
  }

  const allCases = JSON.parse(fs.readFileSync(path.join(rootDir, "eval", "cases.json"), "utf8"));
  const cases = args.limit > 0 ? allCases.slice(0, args.limit) : allCases;
  console.log(`开始评测：${cases.length} 条样本 · 模型 ${args.model} · 提示词 ${PROMPT_VERSION}`);

  let finished = 0;
  const started = Date.now();
  const results = await mapPool(cases, args.concurrency, async (item) => {
    try {
      const prediction = await classify(item.content, {
        apiKey: config.deepseekApiKey,
        model: args.model,
      });
      finished += 1;
      process.stdout.write(`\r进度 ${finished}/${cases.length}`);
      return { item, prediction, error: null };
    } catch (error) {
      finished += 1;
      process.stdout.write(`\r进度 ${finished}/${cases.length}`);
      return { item, prediction: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
  process.stdout.write("\n");

  const ok = results.filter((row) => row.prediction);
  const failures = results.filter((row) => row.error);

  const matrix = {};
  for (const field of FIELDS) {
    matrix[field] = {};
    for (const expected of LABELS[field]) {
      matrix[field][expected] = {};
      for (const predicted of LABELS[field]) matrix[field][expected][predicted] = 0;
    }
  }
  const correct = { category: 0, sentiment: 0, priority: 0, all: 0 };
  let highTotal = 0;
  let highHit = 0;
  let confidenceSum = 0;
  let latencySum = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  const misses = [];

  for (const row of ok) {
    const expected = row.item.expect;
    const predicted = row.prediction;
    let allRight = true;
    for (const field of FIELDS) {
      matrix[field][expected[field]][predicted[field]] += 1;
      const hit = expected[field] === predicted[field];
      if (hit) correct[field] += 1;
      else allRight = false;
    }
    if (expected.priority === "high") {
      highTotal += 1;
      if (predicted.priority === "high") highHit += 1;
    }
    if (allRight) correct.all += 1;
    confidenceSum += Number(predicted.confidence) || 0;
    latencySum += Number(predicted.latencyMs) || 0;
    tokensIn += Number(predicted.tokensIn) || 0;
    tokensOut += Number(predicted.tokensOut) || 0;
    if (!allRight) {
      misses.push({
        id: row.item.id,
        content: row.item.content,
        expected,
        predicted,
        wrongFields: FIELDS.filter((field) => expected[field] !== predicted[field]),
      });
    }
  }

  const total = ok.length;
  const avgConfidence = total ? (confidenceSum / total).toFixed(2) : "—";
  const avgLatency = total ? Math.round(latencySum / total) : "—";

  console.log("\n========== 评测结果 ==========");
  console.log(`成功样本：${total}/${cases.length}（失败 ${failures.length} 条）`);
  for (const field of FIELDS) {
    console.log(`${FIELD_TEXT[field]}准确率：${correct[field]}/${total}（${pct(correct[field], total)}）`);
  }
  console.log(`三项全对：${correct.all}/${total}（${pct(correct.all, total)}）`);
  console.log(`高优先召回：${highHit}/${highTotal}（${pct(highHit, highTotal)}）`);
  console.log(`平均置信度：${avgConfidence} · 平均耗时：${avgLatency} ms · token：${tokensIn} 入 / ${tokensOut} 出`);
  printMatrix("类型混淆矩阵", LABELS.category, matrix.category);
  printMatrix("优先级混淆矩阵", LABELS.priority, matrix.priority);
  printMatrix("情感混淆矩阵", LABELS.sentiment, matrix.sentiment);
  if (misses.length > 0) {
    console.log("\n未命中明细：");
    for (const miss of misses) {
      console.log(`#${miss.id} ${miss.content}`);
      for (const field of miss.wrongFields) {
        console.log(
          `   ${FIELD_TEXT[field]}：人工=${LABEL_TEXT[miss.expected[field]]}，模型=${LABEL_TEXT[miss.predicted[field]]}（摘要：${miss.predicted.summary}）`,
        );
      }
    }
  }
  if (failures.length > 0) {
    console.log("\n调用失败：");
    for (const fail of failures) console.log(`#${fail.item.id} ${fail.error}`);
  }

  if (!args.write) return;

  const date = new Date().toISOString().slice(0, 10);
  const lines = [];
  lines.push(`# 反馈雷达 · 提示词评测报告（${PROMPT_VERSION}）`, "");
  lines.push(`- 评测日期：${date}`);
  lines.push(`- 模型：\`${args.model}\``);
  lines.push(`- 提示词版本：\`${PROMPT_VERSION}\``);
  lines.push(`- 样本：${cases.length} 条人工标注的中文反馈（\`eval/cases.json\`），覆盖 6 种类型 / 3 种情感 / 3 档优先级`);
  lines.push(`- 成功调用：${total}/${cases.length}（失败 ${failures.length} 条）`, "");
  lines.push("## 总体结果", "");
  lines.push("| 指标 | 结果 |");
  lines.push("|---|---|");
  lines.push(`| 类型（category）准确率 | ${correct.category}/${total}（${pct(correct.category, total)}） |`);
  lines.push(`| 情感（sentiment）准确率 | ${correct.sentiment}/${total}（${pct(correct.sentiment, total)}） |`);
  lines.push(`| 优先级（priority）准确率 | ${correct.priority}/${total}（${pct(correct.priority, total)}） |`);
  lines.push(`| 三项全部正确 | ${correct.all}/${total}（${pct(correct.all, total)}） |`);
  lines.push(`| 高优先召回率 | ${highHit}/${highTotal}（${pct(highHit, highTotal)}） |`);
  lines.push(`| 平均置信度 | ${avgConfidence} |`);
  lines.push(`| 平均耗时 | ${avgLatency} ms |`);
  lines.push(`| Token 用量 | ${tokensIn} 输入 / ${tokensOut} 输出 |`, "");
  lines.push(markdownMatrix("类型混淆矩阵", LABELS.category, matrix.category));
  lines.push(markdownMatrix("优先级混淆矩阵", LABELS.priority, matrix.priority));
  lines.push(markdownMatrix("情感混淆矩阵", LABELS.sentiment, matrix.sentiment));
  lines.push("## 未命中明细", "");
  if (misses.length === 0) {
    lines.push("本次全部命中最优标签。", "");
  } else {
    lines.push("| # | 用户反馈 | 字段 | 人工标注 | 模型判断 | 模型摘要 | 置信度 |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const miss of misses) {
      for (const field of miss.wrongFields) {
        lines.push(
          `| ${miss.id} | ${miss.content.replace(/\|/g, "\\|")} | ${FIELD_TEXT[field]} | ${LABEL_TEXT[miss.expected[field]]} | ${LABEL_TEXT[miss.predicted[field]]} | ${miss.predicted.summary} | ${miss.predicted.confidence} |`,
        );
      }
    }
    lines.push("");
  }
  if (failures.length > 0) {
    lines.push("## 调用失败", "");
    lines.push("| # | 错误 |");
    lines.push("|---|---|");
    for (const fail of failures) lines.push(`| ${fail.item.id} | ${fail.error.replace(/\|/g, "\\|")} |`);
    lines.push("");
  }
  lines.push("## 复现方式", "");
  lines.push("```bash");
  lines.push("npm run eval");
  lines.push("```", "");
  lines.push(`报告由 \`eval/run.js\` 自动生成，总耗时 ${((Date.now() - started) / 1000).toFixed(1)} 秒。`, "");

  const outPath = path.resolve(rootDir, args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join("\n"), "utf8");
  console.log(`\n报告已写入 ${outPath}`);
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("评测执行失败：", error);
  process.exit(1);
});
