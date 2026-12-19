# 反馈雷达 · Feedback Radar

把零散的用户反馈，变成产品团队看得懂的信号。

一个开箱即用的用户反馈分诊台：用户在一个简洁的页面里写下建议或问题，后台调用 DeepSeek 自动给每条反馈打上**类型、情绪、优先级、涉及模块、一句话摘要、置信度**，产品/运营同学在看板里筛选、流转状态、人工校准并导出数据。

- 零第三方依赖：只需要 Node.js 22+，不用 `npm install`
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
- 提交后返回回执编号；页面展示已收集与已处理数量
- 蜜罐字段识别机器提交；同一 IP 每小时最多 5 条

**管理后台（`/admin`）**
- 账号密码登录，HMAC 签名的 HttpOnly 会话 Cookie，连续输错 8 次锁定 10 分钟
- 顶部 5 个指标卡：全部 / 待处理 / 处理中 / 已解决 / 高优先未解决，点击即筛选
- 搜索（内容、摘要、模块、联系方式）+ 状态 / 类型 / 情绪 / 优先级 / 时间范围组合筛选
- 卡片自动刷新（5 秒），正在编辑时自动暂停，不打断输入
- 展开详情可查看 AI 记录（模型、耗时、token、提示词版本、置信度），可**人工校准**标签与摘要并写备注
- AI 分析失败的反馈会在顶部提示，可一键「重新分类」或单条重跑；服务端每分钟也会自动兜底重试（最多 3 次）
- 按当前筛选条件导出 CSV（带 BOM，Excel 直接打开不乱码）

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

### 环境变量

| 变量 | 说明 |
|---|---|
| `PORT` / `HOST` | 监听端口与地址，默认 `8790` / `127.0.0.1` |
| `DEEPSEEK_API_KEY` | DeepSeek API Key（未填时反馈仍会保存，只是 AI 标签会标记失败，可在后台补跑） |
| `DEEPSEEK_MODEL` | 默认 `deepseek-chat` |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 后台登录账号 |
| `SESSION_SECRET` | 会话签名密钥，可用 `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成 |
| `DB_PATH` | SQLite 文件位置，默认 `./data/radar.db` |

## 架构

```mermaid
flowchart LR
    U[用户] -->|填写反馈| P[提交页]
    P -->|POST /api/feedback| S[Node 服务]
    S -->|限流 / 校验 / 入库| D[(SQLite)]
    S -.->|后台异步分析| AI[DeepSeek API]
    AI -.->|结构化标签| S
    S -->|每分钟兜底重试| AI
    O[运营 / 产品] -->|登录| A[管理后台]
    A -->|筛选 / 校准 / 导出| S
```

**一次提交发生了什么**

1. 服务端校验内容、联系方式，做蜜罐与 IP 限流判断，写入一条 `ai_status = 'pending'` 的记录并立刻返回回执编号
2. 响应发出后在后台调用 DeepSeek：提示词把用户原话包在 JSON 里作为待分析数据，避免被反馈中的指令带偏
3. 模型返回的 JSON 经过白名单校验与长度/范围归一化（非法标签直接判失败，不会污染数据），写入标签、token 用量与耗时
4. 失败则记录 `ai_error`，可手动重跑，也会被每分钟的定时任务自动重试（最多 3 次）
5. 运营在后台看到新反馈，可按状态流转、人工校准标签（会标记「已人工校准」）、写备注、导出

## 提示词与标签体系

标签由本项目自行定义，围绕「运营拿到后能直接做什么」：

| 字段 | 取值 | 用途 |
|---|---|---|
| `category` | `bug` 功能故障 / `feature` 新功能 / `ux` 体验优化 / `question` 使用咨询 / `praise` 好评认可 / `other` 其他 | 分诊到不同角色 |
| `sentiment` | `positive` / `neutral` / `negative` | 判断用户情绪，不等于问题严重度 |
| `priority` | `high` / `medium` / `low` | `high`：核心流程阻断、数据丢失、安全支付、严重故障 |
| `module` | 2–6 个汉字 | 定位出问题的功能模块，便于聚类 |
| `summary` | ≤30 字 | 卡片标题，一眼看懂 |
| `quote` | ≤40 字原句 | 保留用户原声 |
| `confidence` | 0–1 | 低于阈值时可提示人工复核（数据已入库，可后续在界面上加阈值高亮） |

提示词定义在 `src/ai.js` 的 `SYSTEM_PROMPT`，`PROMPT_VERSION` 会随每次分析写入数据库，便于以后做提示词迭代的对比。

## 目录结构

```
feedback-radar/
├── server.js              # 启动入口：读取配置、监听端口、启动兜底重试定时器
├── src/
│   ├── config.js          # .env 读取与默认配置
│   ├── db.js              # SQLite 连接与建表
│   ├── ai.js              # DeepSeek 调用、提示词、输出校验与重试
│   ├── auth.js            # 会话签名、Cookie、IP 指纹、常量时间比较
│   └── app.js             # 路由、限流、列表筛选、导出、AI 任务调度
├── public/
│   ├── index.html         # 提交页
│   ├── admin.html         # 管理后台
│   └── assets/            # 样式、脚本、图标
├── test/
│   ├── ai.test.js         # 提示词输出校验与重试逻辑测试
│   └── app.test.js        # 接口与流程测试（node:test）
├── .env.example
└── package.json
```

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/public/summary` | 提交页展示的反馈总数与已处理数 |
| POST | `/api/feedback` | 提交反馈（限流 5 条/小时/IP） |
| POST | `/api/admin/login` / `logout` | 登录 / 退出 |
| GET | `/api/admin/me` | 当前登录状态 |
| GET | `/api/admin/feedback` | 列表，支持 `q` `status` `category` `sentiment` `priority` `range` `page` `pageSize` |
| PATCH | `/api/admin/feedback/:id` | 修改状态、标签、摘要、备注 |
| POST | `/api/admin/feedback/:id/reclassify` | 单条重新分析 |
| POST | `/api/admin/reclassify` | 批量重跑未完成的 AI 分析（最多 10 条/次） |
| GET | `/api/admin/export.csv` | 按当前筛选条件导出 CSV |

## 安全设计

- 管理接口与数据接口默认拒绝，未登录一律 401
- 会话 Cookie 使用 `HttpOnly` + `SameSite=Strict`；上线到 HTTPS 后可在 `.env` 设置 `SECURE_COOKIES=true`
- 所有响应带 CSP、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`
- 页面渲染全部使用 `textContent`，用户提交的内容不会当 HTML 执行
- 后台页面返回 `Cache-Control: no-store`
- IP 只保存加盐哈希用于限流计数，不落明文

## 可以继续做的方向

- [ ] 相似反馈自动聚类（例如多人反馈同一问题合并计数）
- [ ] 提示词评测集：保存一批标注样本，提示词/模型改动后跑一遍看准确率
- [ ] 高优先级反馈的通知（邮件 / Webhook）
- [ ] 反馈来源渠道分析、按模块的趋势图
- [ ] 提交端展示处理进度查询
