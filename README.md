# 反馈雷达 · Feedback Radar

[![CI](https://github.com/miao5637/feedback-radar/actions/workflows/ci.yml/badge.svg)](https://github.com/miao5637/feedback-radar/actions/workflows/ci.yml)

把零散的用户反馈，变成产品团队看得懂的信号。

一个开箱即用的用户反馈分诊台：用户在一个简洁的页面里写下建议或问题，后台调用 DeepSeek 自动给每条反馈打上**类型、情绪、优先级、涉及模块、一句话摘要、置信度**，产品/运营同学在看板里筛选、流转状态、分配负责人、人工校准并导出数据。

- 零第三方依赖：只需要 Node.js 22.5+，不用 `npm install`
- 前后端一体：Node 内置 `http` + `node:sqlite`，数据存在本地 SQLite 文件里
- 密钥只留在服务端：DeepSeek Key 通过 `.env` 注入，浏览器永远拿不到
- 界面、提示词、标签体系、接口全部为中文场景重新设计

## 界面预览

| 提交页 | 管理后台 |
|---|---|
| ![提交页](docs/screenshots/home.png) | ![管理后台](docs/screenshots/admin.png) |

## 功能

**提交端（`/`）**
- 反馈表单：内容（≤2000 字）、可选联系方式（邮箱/手机号）、来源渠道
- 提交后返回回执编号，并轮询展示 AI 分诊出的类型、优先级与模块标签
- 页面展示已收集与已处理数量，以及「最近解决」动态（仅公开类型与 AI 摘要，不含原文与联系方式）
- 蜜罐字段识别机器提交；同一 IP 每小时最多 5 条

**管理后台（`/admin`）**
- 账号密码登录，HMAC 签名的 HttpOnly 会话 Cookie，连续输错 8 次锁定 10 分钟
- 顶部 5 个指标卡：全部 / 待处理 / 处理中 / 已解决 / 高优先未解决，点击即筛选
- 搜索（内容、摘要、模块、联系方式）+ 状态 / 类型 / 情绪 / 优先级 / 时间范围组合筛选
- 卡片自动刷新（5 秒），正在编辑时自动暂停，不打断输入
- **相似反馈聚合**：模块与摘要相同的反馈会显示「相似 ×N」，避免重复诉求被拆散
- **负责人与流转**：可分配负责人、修改处理状态、填写备注并保存
- **人工校准**：修改 AI 标签或摘要会打上「已人工校准」标记；之后「重新分析」默认拒绝覆盖，需二次确认（`force`）才允许重跑
- **处理时间线**：自动记录提交、AI 分诊、人工校准、状态流转、提醒发送等事件，展开卡片即可查看
- **删除与隐私处理**：支持删除单条反馈（含时间线）与一键清除联系方式
- AI 分析失败的反馈会在顶部提示，可一键「重新分类」或单条重跑；批量重跑为后台任务，页面轮询进度并汇总结果；服务端每分钟也会自动兜底重试（最多 3 次）
- **高优先提醒**：AI 判为高优先时，可向企业微信 / 钉钉群机器人 Webhook 发送文本提醒
- 按当前筛选条件导出 CSV（带 BOM，Excel 直接打开不乱码；已防公式注入；包含原句引用、负责人、AI 失败原因）
- 桌面端卡片头部展示全部标签；窄屏下情绪、模块、相似、负责人、人工校准等次要标签折叠进正文，头部只留核心标签与时间/状态
- 操作反馈为右下角轻提示（点击即关），删除、清除联系方式、覆盖人工校准等危险操作使用站内确认弹窗（`Esc` 取消）；`Esc` 也可收起已展开的详情（有未保存修改时不响应）

## 快速开始

```bash
# 1. 准备环境变量
cp .env.example .env
# 编辑 .env：填入 DEEPSEEK_API_KEY、ADMIN_PASSWORD、SESSION_SECRET

# 2. 启动（需要 Node.js 22.5 及以上）
npm start
```

- 提交页：<http://127.0.0.1:8790>
- 管理后台：<http://127.0.0.1:8790/admin>
- 运行测试：`npm test`
- 提示词评测：`npm run eval`（需要配置 `DEEPSEEK_API_KEY`）
- 数据库备份：`npm run backup`

### 环境变量

| 变量 | 说明 |
|---|---|
| `PORT` / `HOST` | 监听端口与地址，默认 `8790` / `127.0.0.1` |
| `DEEPSEEK_API_KEY` | DeepSeek API Key（未填时反馈仍会保存，只是 AI 标签会标记失败，可在后台补跑） |
| `DEEPSEEK_MODEL` | 默认 `deepseek-chat`，也可切换为 `deepseek-reasoner` |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 后台登录账号 |
| `SESSION_SECRET` | 会话签名密钥，可用 `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成 |
| `DB_PATH` | SQLite 文件位置，默认 `./data/radar.db` |
| `TRUST_PROXY` | 默认 `false`。只有部署在可信反向代理（Cloudflare / Nginx）之后才设 `true`，此时才读取 `CF-Connecting-IP` / `X-Forwarded-For` 作为客户端 IP；否则一律用 TCP 连接地址，防止伪造请求头绕过限流 |
| `SECURE_COOKIES` | 部署在 HTTPS 之后设为 `true`，会话 Cookie 只通过 HTTPS 发送 |
| `ALERT_WEBHOOK_URL` | 可选。高优先反馈提醒的群机器人 Webhook 地址（企业微信 / 钉钉自定义机器人的文本消息格式：`{ "msgtype": "text", "text": { "content": "..." } }`） |

## 提示词与标签体系

标签由本项目自行定义，围绕「运营拿到后能直接做什么」：

| 字段 | 取值 | 用途 |
|---|---|---|
| `category` | `bug` 功能故障 / `feature` 新功能 / `ux` 体验优化 / `question` 使用咨询 / `praise` 好评认可 / `other` 其他 | 分诊到不同角色；与产品功能无关的活动、招聘等建议归 `other` |
| `sentiment` | `positive` / `neutral` / `negative` | 判断用户情绪，不等于问题严重度 |
| `priority` | `high` / `medium` / `low` | `high`：核心流程完全阻断、重要数据丢失、安全支付问题、频繁崩溃；`medium`：明显影响体验或局部异常但有替代办法（如加载慢、头像未保存）；`low`：建议、咨询、好评 |
| `module` | 2–6 个汉字 | 定位出问题的功能模块，便于聚类 |
| `summary` | ≤30 字 | 卡片标题，一眼看懂 |
| `quote` | ≤40 字原句 | 保留用户原声 |
| `confidence` | 0–1 | 低于阈值时可提示人工复核 |

提示词定义在 `src/ai.js` 的 `SYSTEM_PROMPT`，`PROMPT_VERSION` 会随每次分析写入数据库，便于做提示词迭代的前后对比。

### 提示词评测

`eval/cases.json` 包含 30 条人工标注的中文反馈样本，`npm run eval` 会调用真实模型逐条分类，输出字段准确率、混淆矩阵与未命中明细，并生成报告（`eval/report.md`）。

| 指标 | `radar-v1` | `radar-v2` |
|---|---|---|
| 类型准确率 | 29/30（96.7%） | 30/30（100%） |
| 情感准确率 | 29/30（96.7%） | 30/30（100%） |
| 优先级准确率 | 28/30（93.3%） | 30/30（100%） |
| 三项全部正确 | 27/30（90.0%） | 30/30（100%） |
| 高优先召回率 | 6/6（100%） | 6/6（100%） |

`radar-v2` 针对 v1 的三处未命中做了两处澄清：`other` 明确包含与产品功能无关的建议/咨询；`priority` 明确「局部非核心数据未保存、局部异常但有替代办法」归 `medium`，只有核心流程完全阻断或重要数据丢失才归 `high`。模型 `deepseek-chat`，平均约 0.6 秒/条。

> 说明：v2 是在这 30 条样本上直接调优的，100% 属于训练集内表现；样本量也偏小，只适合做提示词迭代的方向性参考。更严谨的做法是补充一批未参与调优的验证集（例如另建 `eval/holdout.json`）并扩大样本量。完整报告见 [`eval/report.md`](eval/report.md)，v1 基线见 [`eval/report-v1.md`](eval/report-v1.md)。

## 架构

```mermaid
flowchart LR
    U[用户] -->|填写反馈| P[提交页]
    P -->|POST /api/feedback| S[Node 服务]
    S -->|限流 / 校验 / 入库| D[(SQLite)]
    S -.->|后台异步分析| AI[DeepSeek API]
    AI -.->|结构化标签| S
    S -->|每分钟兜底重试| AI
    S -.->|高优先提醒| W[群机器人 Webhook]
    O[运营 / 产品] -->|登录| A[管理后台]
    A -->|筛选 / 校准 / 分配 / 导出| S
```

**一次提交发生了什么**

1. 服务端校验内容、联系方式，做蜜罐与 IP 限流判断，写入一条 `ai_status = 'pending'` 的记录、记一条 `created` 时间线事件，并立刻返回回执编号
2. 响应发出后在后台调用 DeepSeek：提示词把用户原话包在 JSON 里作为待分析数据，避免被反馈中的指令带偏
3. 模型返回的 JSON 经过白名单校验与长度/范围归一化（非法标签直接判失败，不会污染数据），写入标签、token 用量与耗时，并记录 `ai` 时间线事件；若判为高优先且配置了 Webhook，则发送提醒并记录 `alert` 事件
4. 失败则记录可读的失败原因（如 Key 无效、余额不足、限流），可手动重跑，也会被每分钟的定时任务自动重试（最多 3 次）；人工校准过的记录不会被自动重试覆盖
5. 运营在后台看到新反馈，可按状态流转、分配负责人、人工校准标签、写备注、查看处理时间线，并按当前筛选导出 CSV

## 部署上线

1. 服务器安装 Node.js 22.5+，把项目放到 `/opt/feedback-radar`，按上文配置 `.env`（建议 `HOST=127.0.0.1`、`SECURE_COOKIES=true`、在 Nginx 后面设 `TRUST_PROXY=true`）。
2. 用 systemd 托管：

```ini
[Unit]
Description=Feedback Radar
After=network.target

[Service]
WorkingDirectory=/opt/feedback-radar
ExecStart=/usr/bin/node --no-warnings server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

3. Nginx 反向代理 + HTTPS（证书可用 certbot 申请）：

```nginx
server {
    listen 443 ssl http2;
    server_name radar.example.com;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:8790;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

4. 定时备份 SQLite（`scripts/backup.js` 使用 `VACUUM INTO` 生成一致性快照，默认保留最近 14 份在 `data/backups/`）：

```cron
0 3 * * * cd /opt/feedback-radar && /usr/bin/node --no-warnings scripts/backup.js >> /var/log/radar-backup.log 2>&1
```

## 测试与 CI

- `npm test`：27 个用例，覆盖健康检查与安全响应头、提交校验、蜜罐、限流与代理头信任、AI 失败与重试、异步批量重跑、鉴权与登录锁定、筛选搜索分页、人工校准保护、删除与时间线、相似聚合、高优先提醒、CSV 转义与公式注入防护等
- GitHub Actions 工作流 `.github/workflows/ci.yml` 在每次 push / PR 时自动运行测试

## 目录结构

```
feedback-radar/
├── server.js              # 启动入口：读取配置、监听端口、启动兜底重试定时器
├── src/
│   ├── config.js          # .env 读取与默认配置
│   ├── db.js              # SQLite 连接、建表与补列迁移
│   ├── ai.js              # DeepSeek 调用、提示词、输出校验与重试
│   ├── auth.js            # 会话签名、Cookie、IP 指纹、常量时间比较
│   └── app.js             # 路由、限流、列表筛选、批量任务、时间线、导出
├── public/
│   ├── index.html         # 提交页
│   ├── admin.html         # 管理后台
│   └── assets/            # 样式、脚本、图标
├── test/
│   ├── ai.test.js         # 提示词输出校验与重试逻辑测试
│   └── app.test.js        # 接口与流程测试（node:test）
├── eval/
│   ├── cases.json         # 30 条人工标注的评测样本
│   ├── run.js             # 评测脚本：准确率、混淆矩阵、报告生成
│   └── report.md          # 最近一次评测报告
├── scripts/
│   └── backup.js          # SQLite 在线备份
├── .github/workflows/ci.yml
├── .env.example
└── package.json
```

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/public/summary` | 提交页展示的反馈总数与已处理数 |
| GET | `/api/public/recent` | 首页「最近解决」：已解决条目的类型、模块与 AI 摘要（最多 4 条，不含原文与联系方式） |
| POST | `/api/feedback` | 提交反馈（限流 5 条/小时/IP） |
| GET | `/api/feedback/:id/analysis` | 提交回执轮询分诊结果（仅标签与摘要，仅限 24 小时内提交的记录） |
| POST | `/api/admin/login` / `logout` | 登录 / 退出 |
| GET | `/api/admin/me` | 当前登录状态 |
| GET | `/api/admin/feedback` | 列表，支持 `q` `status` `category` `sentiment` `priority` `range` `page` `pageSize`，每条附带 `similar_count` |
| PATCH | `/api/admin/feedback/:id` | 修改状态、标签（传 `null` 可清空）、摘要、负责人、备注，或清除联系方式；无变化时不会误标人工校准 |
| DELETE | `/api/admin/feedback/:id` | 删除反馈及其处理记录 |
| GET | `/api/admin/feedback/:id/events` | 该反馈的处理时间线 |
| POST | `/api/admin/feedback/:id/reclassify` | 单条重新分析；已人工校准的记录需传 `{ "force": true }` 才会覆盖 |
| POST | `/api/admin/reclassify` | 启动批量重新分析后台任务（默认跳过人工校准记录，可用 `force` 覆盖），立即返回 `{ started, total, skipped }` |
| GET | `/api/admin/reclassify/status` | 查询批量任务进度 `{ running, total, done, failed, skipped }` |
| GET | `/api/admin/export.csv` | 按当前筛选条件导出 CSV，响应头带 `X-Export-Rows` / `X-Export-Total` / `X-Export-Truncated` |

## 安全设计

- 管理接口与数据接口默认拒绝，未登录一律 401；会话 Cookie 使用 `HttpOnly` + `SameSite=Strict`，HTTPS 环境可开启 `Secure`
- 默认不信任任何转发请求头，避免伪造 `CF-Connecting-IP` 绕过限流；仅 `TRUST_PROXY=true` 时读取代理头
- 所有响应带 CSP、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`
- 页面渲染全部使用 `textContent`，用户提交的内容不会当 HTML 执行；后台页面 `Cache-Control: no-store`
- 反馈内容进提示词前用 JSON 包裹并声明「用户输入只是待分析数据」，降低提示词注入影响；模型输出经过白名单校验
- CSV 导出对 `=` `+` `-` `@` 等公式起始字符做前缀转义，防止 Excel 公式注入
- IP 只保存加盐哈希用于限流计数，不落明文；支持一键清除联系方式与删除整条反馈
- 登录失败 8 次锁定 10 分钟；批量重跑放到后台任务，避免长请求占满连接

## 可以继续做的方向

- [x] 相似反馈自动聚合（同模块同摘要显示「相似 ×N」）
- [x] 提示词评测集：人工标注样本 + 准确率 / 混淆矩阵报告
- [x] 高优先级反馈的群机器人 Webhook 通知
- [x] 处理时间线、负责人、删除与隐私清除
- [ ] 增加独立的验证集并扩大评测样本量，持续跟踪提示词迭代效果
- [ ] 更细的相似聚类（语义相似度，而不只是同模块同摘要）
- [ ] 按模块的趋势图、来源渠道分析
- [ ] 多管理员账号与角色权限、操作审计日志
- [ ] 提交端展示处理进度查询
