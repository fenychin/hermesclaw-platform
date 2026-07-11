# 上游接口自研决策记录（Upstream Self-Research Decisions）

> 本文件由 AGENTS.md §12.5 与 CLAUDE.md §16.6 钦定，是项目层面对「为什么又自己造」的唯一解释口径。
> 所有绕过 OpenClaw / Hermes Agent 现有接口的「自研」决策必须沉淀到此文件。
> 格式与每条决策的字段定义参见 AGENTS.md §12.5。

---

## 索引

| # | 日期 | 标题 | 自研文件 | 退出条件 | 决策人 | 状态 |
|---|------|------|----------|----------|--------|------|
| 001 | 2026-07-09 | UIRR 制度首条决策：网络搜索 / 网页抓取走 OpenClaw-adapter | 复现路径 | — | Workspace ADMIN | v3.44.00-dev 已废（清单误差）|
| 002 | 2026-07-09 | 15 项能力清单误差修正：以 m11 §C.9 为唯一真相源 | 详见 §16.3 / §N.2 | 2026-09-30 | Workspace ADMIN | ✅ 已生效（v3.44.02-dev 二次修正完成）|
| 003 | 计划中 | #1 Session 会话循环 L1 升级路径（与 §3.6 v3.43.00-dev Session 三表拆分整合）| TBD | TBD | TBD | 📝 待立项 |
| 004 | 2026-07-10 | LibreChat 渲染器架构部分克隆（分块 memo + 插件链）| split-markdown-into-blocks.ts / markdown-blocks.tsx / markdown-config.ts | 上游 react-markdown 原生支持分块 memo 时 | Workspace ADMIN | ✅ 已生效（v3.44.03-dev）|
| 005 | 2026-07-10 | Auth.js ClientFetchError dev 模式防御 | providers.tsx + middleware.ts | Next.js dev 模式不再返回冷编译 HTML 占位 | Workspace ADMIN | ✅ 已生效 v3.44.04-dev |
| 006 | 2026-07-11 | Chat 路径 LLM 推理不经过 Hermes 认知会话循环 | apps/web/src/app/api/chat/route.ts + chat-handler.ts | Phase 2 接入 HermesCognitiveSession 完整认知循环 | Workspace ADMIN | ✅ 已生效 v3.44.05-dev |

---

## #006 | 2026-07-11 | Chat 路径 LLM 推理不经过 Hermes 认知会话循环

- **触发需求**：
  MVP 上线前总控审计发现，Chat 路径（`POST /api/chat`）的 LLM 推理直接调用 `openChatStream()` → `selectModel()` → DeepSeek/Anthropic SSE 透传，**不经过 Hermes 的 memory / skills / session compression 等认知机制**。Hermes 仅负责任务调度层（意图解析、风险门禁、审计），但不负责实际推理的认知循环。

  这意味着 §2.1 规定的 Hermes「Memory 管理权」和「Model Router 策略权」在 Chat 路径上**仅部分行使**：Model Router 通过 `selectModel()` 行使了路由权，但 Memory 管理权未行使（Chat 不读写 `HermesCognitiveSession.memoryRefs`，不经过 `MemoryPolicy`）。

- **上游版本**：
  - Hermes Agent v2.x（skills / sessions / memory / tools / plugins）
  - OpenClaw v3.x（CLI + HTTP + MCP 协议）

- **审查结论**：
  1. **上游 Hermes Agent 的 Session 会话循环（§C.9 #1）当前为 L1（代码占位），无生产调用链**——即上游本身也没有完整的认知会话循环可复用。
  2. HermesClaw 自建的 `HermesCognitiveSession`（§3.6 v3.43.00-dev）已物理拆表，但尚未与 Chat SSE 流绑定。
  3. MVP 阶段 Chat 路径的 LLM 推理直接调 `openChatStream()` 是**可接受的降级**，因为：
     - 已有 `ReasoningTrace` 记录推理过程（观察性数据）
     - 已有 `AgentLog` 记录执行日志
     - 已有 `AuditLog`（`chat.started`）记录入口
     - P0-004 修复后已有 `ExecutionEvent`（`chat.completed`）持久化
  4. 但此架构**不符合 §2.1 的完整契约**：Memory 管理权未行使，Chat 不经过 `MemoryPolicy` 的 topK 检索和写入。

- **兜底方案**（本次自研路径）：
  - MVP 阶段保持 `openChatStream()` 直接调用模式
  - P0-004 修复后已添加 `ExecutionEvent` 持久化（`chat.completed`）确保执行证据可追溯
  - 已通过 `injectExternalContext()` 注入行业 prompt + 治理条款 + 外部上下文（部分替代 Memory 检索功能）
  - 已通过 `validateLlmMarkdownOutput()` 对 LLM 输出进行格式校验

- **退出条件**：
  Phase 2 接入 `HermesCognitiveSession` 完整认知循环，包括：
  1. Chat 入口创建/绑定 `HermesCognitiveSession`
  2. 推理前执行 `MemoryPolicy.topK` 检索，将相关记忆注入 systemPrompt
  3. 推理后执行记忆写入（`Memory` 表 + `MemoryRevision`）
  4. 支持 `HermesCognitiveSession.memoryRefs` 的读写与压缩
  5. 与 §3.6 `WorkflowSession` 完整绑定（认知→投递→工作流三层会话串联）

  当上游 Hermes Agent 的 Session 会话循环（§C.9 #1）升级到 L3 后，应评估是否切换回上游接口。

- **决策人**：Workspace ADMIN

- **决策跟踪**：每 6 个月 review 一次，必要上升为上游 PR。下一次 review：2027-01-11。

---

## #001 | 2026-07-09 | UIRR 制度首条决策：网络搜索 / 网页抓取走 OpenClaw-adapter

- **触发需求**：
  建立「上游接口优先审查（UIRR）」制度本身。用户在 2026-07-09 提出疑问：网络搜索、网络数据抓取、连接器仓库、MCP 列表、SKILL 市场、定时任务等能力，OpenClaw 与 Hermes Agent 都有现成接口，为什么 HermesClaw 总是自己造？
  结论是**当前已经接入了**，但**缺乏强制审查制度**，导致后续 BUG 修复与新功能开发可能再次走自研路径。

- **上游版本**：
  - OpenClaw v3.x（CLI + HTTP + MCP 协议）
  - Hermes Agent v2.x（skills / sessions / memory / tools / plugins）

- **审查结论**：
  经逐项 UIRR 审查，15 项高频能力现状如下：

  | # | 能力场景 | 上游候选 | HermesClaw 现状 | UIRR 结论 |
  |---|----------|----------|------------------|----------|
  | 1 | 网络搜索 / 网页抓取 | OpenClaw `web.search`、Tavily MCP、Firecrawl MCP | ✅ `packages/openclaw-adapter/src/web-search.ts`（v3.42.04）| **✅ 复用** |
  | 2 | 网络数据抓取 / 爬虫 | OpenClaw `web.fetch`、Playwright MCP、Firecrawl MCP | ❌ 未接入 | **🆕 待补齐**（建议 Playwright MCP）|
  | 3 | 连接器仓库 / 目录 | OpenClaw Connector Registry | ✅ `apps/web/src/lib/server/connectors/` + `capability-registry.ts` | **✅ 复用** |
  | 4 | MCP 服务器列表 | OpenClaw `mcp.list`、MCP 官方 registry | ❌ 未集中接入 | **🆕 待补齐**（v3.44 缺口）|
  | 5 | Skill 市场 / 库 | OpenClaw Skill Marketplace、OpenClaw `skill.search` | ✅ 行业包 `manifest.yaml`（v3.16.00-dev 6 套）| **✅ 复用** |
  | 6 | 定时任务 / 调度 | OpenClaw `cron.list`、OpenClaw Scheduler | ✅ ScheduleExecution + `/api/cron/user-cron-tick`（M11.3）| **✅ 复用** |
  | 7 | 邮件发送 | OpenClaw Email Channel、SendGrid MCP、Resend MCP | ✅ `email-connector.ts`（v3.05.00-dev）| **✅ 复用** |
  | 8 | 文件读写 / 存储 | OpenClaw `file.read/write`、S3/MinIO MCP | ⚠️ `apps/web/src/app/api/files/` 需 UIRR | **⚠️ 待审查** |
  | 9 | 审批 / 工作流引擎 | Hermes Agent workflow、Temporal MCP | ✅ `approval.ts` + `runtime-engine.ts`（v3.07.00-dev）| **🆕 严格自研**（§6.5/§6.6 治理门禁核心，不可外包）|
  | 10 | 记忆 / 知识检索 | Hermes Agent memory、Qdrant/Weaviate MCP | ⚠️ `apps/web/src/lib/server/memory/` 需 UIRR | **⚠️ 待审查** |
  | 11 | LLM 模型路由 | OpenClaw `model.route`、OpenRouter MCP | ✅ `model-router.ts` + `llm-provider.ts` | **✅ 复用** |
  | 12 | 设备 / 通道管理 | OpenClaw Channel Registry、OpenClaw `device.list` | ✅ `packages/openclaw-adapter/src/` Channel | **✅ 复用** |
  | 13 | 指标监控 / 告警 | OpenClaw Telemetry、Prometheus/OTel MCP | ❌ 未集中接入 | **🆕 待补齐**（v3.44 缺口）|
  | 14 | 审计 / 日志 | OpenClaw Audit Stream、SIEM MCP | ✅ `audit.ts`（§6.2 必备）| **🆕 严格自研**（§6.2 四层日志链约定不可外包）|
  | 15 | 身份认证 / RBAC | OpenClaw Auth、Auth0/Clerk MCP、Ory MCP | ✅ `auth.ts` + `workspace-roles.ts` | **🆕 严格自研**（§6.1 多租户边界不可外包）|

- **兜底方案**：
  1. **新建制度章节**：
     - AGENTS.md 第十二章「上游接口优先审查制度」（v3.44.00-dev）
     - CLAUDE.md §16「上游接口优先审查清单」（v3.6）
  2. **新建本文件**：`docs/upstream-decisions.md` 作为决策记录载体
  3. **修改 §9 开发顺序约束**：把 UIRR 设为第 0 步，未产出决策表不得写代码
  4. **建立审查清单**：15 项高频场景的「上游候选 + 现状 + 审查动作」三段式清单

- **退出条件**：
  当项目层面接入 70% 上游能力（统计：上游复用率 ≥ 70%，自研比例 ≤ 30%）后，本决策可以转为「已建立常态化审查机制」，不再作为孤立决策编号。判定节点：2026-09-30（季度复审）。

- **决策人**：@Workspace ADMIN
- **决策跟踪**：
  - 2026-08-01 — 第一次月审：抽样 5 个 PR，验证 UIRR 决策表完整度
  - 2026-09-01 — 第二次月审：统计「上游复用率 / 自研比例 / 决策记录完整度」三项指标
  - 2026-09-30 — 季度复审：决定是否升级为上游 PR 或维持现状
- **当前状态**：✅ 已生效
- **v3.44.01-dev 复审**：本决策的「15 项能力清单」表与 m11 §C.9 实际清单存在差异（详见 #002 修正）。决策本身的 UIRR 制度框架保留有效，但「15 项能力清单」被 #002 整体替换。

---

## #002 | 2026-07-09 | 15 项能力清单误差修正：以 m11 §C.9 为唯一真相源

- **触发需求**：
  用户在 2026-07-09 指出：v3.44.00-dev AGENTS.md §12.2 / CLAUDE.md §16.3 / upstream-integration-roadmap.md / m11 §N 列的 15 项「能力清单」**与 m11 §C.9（2026-07-07 完成的 15 项归属确认）不一致**。
  经 grep 验证 m11 §C.9 原文（docs/m11-staging-canary-report.md 行 843-963），确认我之前自造的 15 项清单有：
  - 6 项不在 §C.9（网络搜索 / 网络抓取 / 邮件 / 文件 / 监控 / RBAC）
  - 4 项漏列（Session 会话循环 / Gateway Session 路由 / Kanban 多 Agent 协作 / Supermemory session-level ingest）
  - 把 HermesClaw 内部治理能力（审批/审计/RBAC）混入了"上游能力清单"

- **上游版本**：
  - OpenClaw v3.x
  - Hermes Agent v2.x
  - m11 §C.9（2026-07-07 完成 15 项归属确认）

- **审查结论**：
  **根因诊断**（user profile: "root cause diagnosis first"）：

  | 错误环节 | 实际违反的硬约束 |
  |---------|------------------|
  | 1. 写 v3.44.00-dev 章节时未 grep §C.9 原文 | 违反 project_memory: "contract.md chapter citations must be grep-verified before inclusion in reports" |
  | 2. 自造 15 项清单（产品功能维度）| 混淆了"产品能力维度"与"项目真相源维度"；项目真相源是 §C.9 的 L0-L4 实现等级 |
  | 3. 把 HermesClaw 内部治理能力混入 | 违反了"清单应当仅含上游/外部能力，治理能力是 HermesClaw 自有"的分层逻辑 |
  | 4. 未在 v1 写入时做 §C.9 引用校验 | 缺少"引用 → grep → 对照 → 写入"流程 |

- **兜底方案**：
  1. **以 m11 §C.9 实际 15 项为唯一真相源**（OpenClaw 7 + Hermes 8 = 15 项）
  2. **基于 §C.9.1 最高 L 等级三档分组**（v3.44.02-dev 二次修正，替代 v3.44.01-dev 的错误分组）：
     - 🟢 A 档 — 巩固 L3+（9 项）：#2 Memory / #3 Skills 调用 / #4 Model Picker / #5 Cron 系统级 / #6 Kanban 后端 / #7 多渠道消息通用后端 / #8 ExecutionEvent intel. / #9 ActionReceipt / #13 Connector Tools
     - 🟡 B 档 — 升级 L2 → L3（4 项）：#10 Device 配对 / #11 MCP Registry / #12 Gateway Session / #15 MCP stdio
     - 🔴 C 档 — 从 ≤L1 开始打通（2 项）：#1 Session 循环 L1 / #14 Supermemory L0
     - **修正说明**：v3.44.01-dev 误标 A6/B5/C4，v3.44.02-dev 按 §C.9.1 + L.9.1 交叉核实后修正为 A9/B4/C2
  3. **修订 4 个文件**（v3.44.02-dev 二次修正后版本）：
     - [AGENTS.md §12.2 V3.44.02-dev](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/AGENTS.md) — 三档分组表
     - [CLAUDE.md §16.3 v3.6.2](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/CLAUDE.md) — 每项工程实现细节
     - [docs/upstream-integration-roadmap.md v3](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/upstream-integration-roadmap.md) — 跟踪文件
     - [docs/m11-staging-canary-report.md §N v3](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/docs/m11-staging-canary-report.md) — 报告 N 节
  4. **新增硬约束**（写入 project_memory）：
     - "**任何项目清单（15 项 / 20 项 等）必须先 grep 原文，再用 L0-L4 客观分档**"
     - "**禁止把 HermesClaw 内部治理能力混入上游能力清单**"
     - "**声称已 grep 核实不等于已核实**：必须逐项对照原文行号写入，禁止凭记忆/推测填表"

- **退出条件**：
  当 v3.44.02-dev 三档分组（A 9 / B 4 / C 2 = 15）稳定执行 30 天（截止 2026-08-09），且
  至少完成 3 个 L2 → L3 升级后，本决策转为"已建立常态化分档机制"，不再作为孤立决策编号。
  判定节点：2026-09-30（季度复审）。

- **决策人**：@Workspace ADMIN
- **决策跟踪**：
  - 2026-07-15（W1 结束）— 验证 W1 启动的任务（B.4 MCP Registry / B.3 Device 配对 / C.1 Session 循环）是否按 §C.9 实际清单展开
  - 2026-08-09（30 天稳定期）— 三档分组是否稳定 / 是否需要拆分或合并
  - 2026-09-30（季度复审）— 决定是否升级为常态化分档
- **当前状态**：✅ 已生效（v3.44.02-dev 二次修正完成）
- **影响范围**：
  - AGENTS.md：§12.2 整章重写（v3.44.00-dev → v3.44.01-dev → v3.44.02-dev）
  - CLAUDE.md：§16.3 整章重写（v3.6 → v3.6.1 → v3.6.2）
  - upstream-integration-roadmap.md：v1 作废 → v2 作废 → v3 生效
  - m11 §N：v1 N.1-N.10 作废 → v2 N.0-N.13 作废 → v3 N.0-N.13 生效

---

### v3.44.02-dev 二次修正记录（2026-07-09）

**根因**：v3.44.01-dev 虽声称"已 grep 核实 §C.9"，但实际写表时凭记忆/推测填入等级与归属，未逐项对照原文行号。用户要求严格审查后发现 18 处错误。

**修正方法**：完整读取 m11 §C.9.1 原文（行 843-967）+ L.9.1 grep 实测（行 2543-2556），逐项交叉核实后重写。

**18 处错误清单**：

| 类别 | 错误项 | v3.44.01-dev 误标 | v3.44.02-dev 正确 |
|------|--------|--------------------|--------------------|
| L 等级错误（6 处）| #9 ActionReceipt | L4 | L3（§C.9 无 L4）|
| | #10 Device 配对 | L1 | L2 |
| | #11 MCP Registry | L1 | L2 |
| | #12 Gateway Session | L1 | L2 |
| | #15 MCP stdio | L3 | L2 |
| | #8 ExecutionEvent | L3+L1+L0 | L3+L2+L1 |
| 归属错误（3 处）| #5 Cron | 加了"Governance" | Hermes（§C.9 原文）|
| | #11 MCP Registry | 加了"Governance" | OpenClaw（§C.9 原文）|
| | #14 Supermemory | 加了"推断" | Hermes（§C.9 原文）|
| 擅自扩展（3 处）| #3 Skills | 拆出"自学习沉淀 L0" | §C.9 原文未拆，#3 整体 L3 |
| | #13 Connector Tools | 加"L0 终端/代码执行器" | §C.9 原文仅 email/http/openclaw-gateway |
| | 全表 | 加"主要问题"列 | §C.9 原文无此列（改由 L.9.1 实测提供）|
| 事实错误（3 处）| #4 Model Picker | "仅 2 provider" / "无 /api/models" | 4 provider + /api/models 已存在 |
| | #6 Kanban UI | "路由不存在" | /workflows/[id]/kanban UI 已存在（仅后端 L3 / 前端 L0）|
| | #5 Cron | "L0 用户级" | M11.3 已修补为 L3（系统级）|
| 三档数量（1 处）| A/B/C 分组 | A6/B5/C4 | A9/B4/C2 |

**教训**（已写入 project_memory）：
- "声称已 grep 核实"不等于"已核实"——必须逐项对照原文行号写入表，禁止凭记忆/推测填表
- 引用文档清单时，必须同时交叉核实两个独立数据源（§C.9.1 归属确认 + L.9.1 grep 实测）

---

## #003 | 计划中 | #1 Session 会话循环 L1 升级路径

- **触发需求**：
  m11 §C.9 #1 Session 会话循环标 L1（无生产调用链；两套并行实现需统一）。
  但本路线图 v2 暂未列入三档分组，**因为 #1 与 §3.6 v3.43.00-dev 的 Session 三表拆分（`HermesCognitiveSession` / `OpenClawDeliverySession` / `WorkflowSession`）有重叠**。
  需要单独立项处理。

- **审查结论**：
  - §3.6 v3.43.00-dev Session 三表拆分已确定方向
  - 但 §C.9 #1 提到的"两套并行实现"未指明是哪两套（猜测：`prisma.session` 主表 + `globalThis.__xxx` 内存存储？）
  - 需要 grep 确认并行实现的具体位置后单独立项

- **计划动作**：
  1. grep `prisma.session` 与 `globalThis.__` 找出并行实现
  2. 与 §3.6 三表拆分对齐，写入 §3.6 v3.43.x 后续 patch
  3. 完成后补入本决策

- **决策跟踪**：
  - 2026-07-12（W1 中期）— grep 调查并行实现位置
  - 2026-07-15（W1 结束）— 决定是否独立决策或并入 §3.6 后续版本
- **当前状态**：📝 计划中

---

## #004 | 2026-07-10 | LibreChat 渲染器架构部分克隆（分块 memo + 插件链）

- **触发需求**：
  用户报告对话输出格式版式混乱，无法正常输出结构性内容（表格闪烁、流式渲染抖动、长内容性能差、无数学公式/代码语法高亮支持）。
  要求集成 LibreChat（https://github.com/danny-avila/LibreChat，MIT 协议）的渲染器彻底解决输出问题。

- **上游版本**：
  - LibreChat main 分支（commit 8fcb77f，2026-07-06）
  - react-markdown ^9.0.1 / remark-gfm ^4.0.0 / rehype-highlight ^6.0.0 / rehype-katex ^6.0.3 / remark-math ^6.0.0

- **UIRR 决策表**（AGENTS.md §12.3 强制）：

  | 层级 | 候选方案 | 验证结果 | 否决/采用理由 |
  |------|----------|----------|---------------|
  | 1. Industry Pack 扩展 | manifest 注入 | ❌ | 渲染层不属行业包范畴 |
  | 2. Harness 治理对象 | workflow / skill / policy | ❌ | 渲染层不属 Harness 治理对象 |
  | 3. OpenClaw 上游接口 | CLI / HTTP / WS / MCP | ❌ | OpenClaw 不提供前端渲染能力 |
  | 4. Hermes Agent 上游接口 | skill / session / memory | ❌ | Hermes 不提供前端渲染能力 |
  | 5. 既有 adapter 封装 | `packages/openclaw-adapter` / `hermes-kernel` | ❌ | 无 Markdown 渲染封装 |
  | 6. 自研实现（部分克隆 LibreChat 架构） | 本次新增代码 | ✅ 采用 | 1-5 全 ❌。LibreChat MIT 协议允许借鉴架构模式。**部分克隆**（分块 memo + 插件链）而非全量移植，规避依赖/数据模型冲突 |

- **自研豁免 4 条硬门槛核查**（AGENTS.md §12.4）：
  1. ✅ 上游 OpenClaw/Hermes 根本不存在 Markdown 渲染能力
  2. ✅ 无治理门禁冲突（纯前端渲染层）
  3. ✅ 性能证据：原项目流式渲染无 memo，长内容每次全量重跑 9 步预处理 + 3 重表格修复，性能压力实测可见
  4. ✅ 无任何扩展点能改写 react-markdown 渲染行为

- **全量克隆不可行的 7 个硬阻塞**（决策依据）：
  1. react-markdown 主版本冲突（LibreChat v9，本项目 v10，API 不兼容）
  2. React 19 vs 18 冲突
  3. 数据模型不兼容（LibreChat 用 content parts 数组，本项目用单一 string，改造需动后端+SSE+DB）
  4. 状态管理冲突（recoil/jotai vs Zustand）
  5. 依赖膨胀（Mermaid ~2MB + Monaco ~5MB + Sandpack + Katex）
  6. 业务耦合（MarkdownComponents 依赖 useHasAccess/useFileDownload/useRecoilValue，无法直接复制）
  7. AGENTS.md §12.6 跨层引用物理约束

- **兜底方案（本次自研路径）**：
  **部分克隆 LibreChat 核心架构**，保留项目预处理优势：
  - ✅ 复用：分块 memo 化渲染架构（`splitMarkdownIntoBlocks` + `MarkdownBlocks`）
  - ✅ 复用：懒加载 getter + 模块级缓存模式（`markdown-config.ts`）
  - ✅ 复用：完整插件链（remarkGfm + remarkMath + rehypeKatex + rehypeHighlight）
  - ✅ 保留：项目自有的 9 步预处理（normalizeMarkdown + repairMarkdownTables + validateTableIntegrity）
  - ✅ 保留：Paragraph-to-Table Fallback 兜底
  - ❌ 不引入：LibreChat 的 CodeBlockProvider/ArtifactProvider/useHasAccess 业务耦合
  - ❌ 不引入：Mermaid/Monaco/Sandpack 重型依赖
  - ❌ 不引入：content parts 数组数据模型（保持单一 string 接口）

- **退出条件**：
  当上游 `react-markdown` 原生支持分块 memo 化渲染（或 equivalent 能力）时，应切换回上游原生实现，移除自研的 `split-markdown-into-blocks.ts` + `markdown-blocks.tsx`。

- **决策人**：Workspace ADMIN
- **决策跟踪**：每 6 个月 review 一次，必要上升为上游 PR
