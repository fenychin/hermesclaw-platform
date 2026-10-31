# SPEC.md — ORRIX OS 底座操作系统规格书

> 版本：**V0.2.3-draft**（2026-10-21 B3.1 实施进度）
> 日期：2026-10-21
> 状态：**已批准（G1 + G2，2026-10-21）**；进入 Phase 1 执行（`orrix-os` 分支孵化）
> 追加决议 D-2026-10-21-01：底座升级与生产环境**单主干同步**，禁止双线独立升级（见 2.6 / 10.7）
> 追加决议 D-2026-10-21-02：B3.0 实施裁定（见 2.7；ADR-041 + b3-migration-matrix）
> 进展：B3.1 包数据访问 + 通用 pack-runtime 已落地（见 §5.5.4 / §7.2）；建表/seed/真实 PG e2e 已通过；B3.2a content-factory 数据层（35 表 + client + DDL）已完成；B3.2b 服务层 + 写类 operations + dist 预编译 + 写链路 e2e 已完成；B3.2c 底座删除 content-factory/growth/foreign-trade 全域（2 个包 + 269+63 文件）且 Prisma 清零；B3.3 industry-intelligence 包（1 表 + intel.list）落地，底座 143→142；B3.4 marketing 资产删除 + 通用根路由/法务页；B3.5 应用层行业债清零（app/api+lib/server 0 命中/822 文件）并 strict 门禁化；B4 迁移基线 0001_orrix_os_init（148 model / 六个可靠性模型，102 条行业迁移清理，全新库重放验证）；B5 安装器硬化（Ed25519 清单签名 + 安装幂等 + pack-boundary 门禁）；B6 LLM Gateway（Provider 中立端点 + 候选路由/健康回退 + providers/complete/health API + 默认端点 seed）；B7 品牌与文档（ORRIX OS 品牌/Logo、README + docs/orrix 五篇、品牌门禁扩围）；B8 官方包完善（兼容矩阵 1.0.0-1.9.9 + 包健康度 + outbox/dead-letter 服务与安装接线）；B9 全量验收（agent-os 1,788 + apps/web 5,141 全绿，真实 PG e2e/门禁/构建通过，报告 docs/verification/B9-verification-report.md）；B10 GitHub Draft PR #61（orrix-os → main）
> 基线：`origin/V3.00.24.20-Beta` @ `c3df63ab`
> 目标分支：`orrix-os`（孵化期，零生产影响）
> 候选输入：`docs/spec/SPEC-v1.0.0-draft.from-other-AI.md`（另一路 AI，已原样备份）
> 详细差异：`docs/spec/SPEC-v0.2.diff`
> 共识来源：2026-10-21 反向采访 8 问 8 答（附录 A，全部按建议裁决，OWNER 逐项确认）
> 治理依据：HermesClaw-v3 `AGENTS.md` V3.44.08-dev / `CLAUDE.md` v3.7（剥离期间继续生效）
> 血统依据：AGENTS.md §12.9 血统清单（UCA-2026-001）

---

## 第〇章 本版变更摘要（相对 V1.0.0-draft）

| # | 议题 | V1.0.0-draft | V0.2.0 | 原因 |
|---|---|---|---|---|
| 1 | 产品关系 | 未定义 HermesClaw 后续定位 | **双产品线**：ORRIX OS 为上游底座；HermesClaw 转为「外贸发行版」 | 避免「底座 vs 现网」互相拖拽（Q1/Q5） |
| 2 | 扩展模型 | 仅 Industry Pack | **Skill / Pack / Plugin 三级信任模型** + Distribution（发行版）概念 | B2B 定制需要「资产、能力、代码」三类扩展分开治理（Q5） |
| 3 | 契约版本 | 拟 `CONTRACT_VERSION → 2.0`、`compatibleHermesApi → compatibleOsVersion` 直接更名 | **外部契约不动**；新增 `OS_API_VERSION=1.0.0`；`compatibleOsVersion` 新写 + `compatibleHermesApi` 双读；破坏性更名放 Phase 2 审批点 F | 品牌验收报告要求保留旧字段；现网 `/api/hermes/*` 未改名 |
| 4 | 可靠性模型 | 无 | 新增 `OperationOutbox` / `IdempotencyKey` / `DeadLetterJob` 三个底座 model | Q4 失败语义落库需要 |
| 5 | Schema 拆分 | 仅给「移出 4 + ~35」 | 实测 **底座 140 / 行业 41**（外贸 9 + 情报 1 + 内容工厂/营销 31），逐域清单 + ER 图 + 迁移策略 | 以实测为准（附录 B） |
| 6 | API 契约 | 仅 Pack 与 LLM 端点 | **全量 API 域矩阵 + 新增端点详表 + 错误码表 + 幂等/SSE 续传 + Server Actions 边界** | 用户要求「核心 API/Server Actions 契约」 |
| 7 | 状态同步/失败语义 | 未覆盖 | **独立第六章**：真源矩阵、outbox、投递保证、失败矩阵、补偿/DLQ | 用户明确要求状态同步与错误处理 |
| 8 | 安全治理 | 散落各章 | **独立第八章**：签名、沙箱、Secret、供应链、审计保留、租户越权 | B2B 采购硬门槛 |
| 9 | 里程碑 | Phase 1 八项 | **Phase 1 十项 + B1-B10 执行批次 + DoD/G 门禁 + 工作量分级** | 可验收、可暂停 |
| 10 | 证据与债务 | 无 | 附录 B 实测数据、附录 C 文档债务、附录 E 术语表 | 可审计 |
| 11 | 开放问题 | 3 项 | 9 项 + 假设登记表 A1-A8 | 把「未定」显式化 |
| 12 | 技能体系 | 与 `.claude/skills` 混淆风险 | 明确区分「开发期 AI Coding Skills」与「运行期产品 Skill」 | 两者治理方式完全不同 |

---

## 第一章 产品定位与设计原则

### 1.1 一句话定义

ORRIX OS 是从 HermesClaw-v3 剥离出的**通用 AI 数字员工操作系统底座**：稳定、安全、可扩展，面向 B2B 市场的企业定制与个性化业务，**不绑定任何行业**；外贸只是其上的第一个发行版。

### 1.2 双产品线关系（Q1 决议）

```
                 ┌────────────────────────────────────────────┐
   上游（base）   │  ORRIX OS 底座（本规格书对象，闭源商业）        │
                 │  packages/agent-os + apps/web + 官方示例包    │
                 └───────────────┬────────────────────────────┘
                                 │ 以「签名插件包 + OS_API_VERSION」供给
        ┌────────────────────────┼────────────────────────────┐
        ▼                        ▼                            ▼
  HermesClaw 外贸发行版     行业发行版（未来）            企业定制发行版（B2B）
  foreign-trade 官方包       content-factory / intel        enterprise-* 私有包
  （现网 os.acadai.cn）      等官方包组合                    由客户/交付团队开发
```

- **ORRIX OS 是唯一上游**：底座代码、契约、治理宪法在其仓库演进。
- **HermesClaw 不独立演进底座**：作为「外贸发行版」消费 ORRIX OS + `foreign-trade` 官方包，承载现网 `os.acadai.cn`；底座变更必须与生产环境同源同步（见 2.6），不允许两条线各自升级。
- 孵化期（Phase 1-2）三者仍同仓（`orrix-os` 分支），Phase 3 再升格为独立上游仓库与独立发行版仓库。
- 品牌口径：对外产品名 ORRIX；控制面 = **ORRIX Core**（内部标识 Hermes）；执行面 = **ORRIX Edge**（内部标识 OpenClaw）；插件层 = **ORRIX Pack**。

### 1.3 目标客户与商业形态

- 客户：10~300 人中小企业，以及为其交付的集成商/ISV；首批 B2B 客户以「企业定制 + 行业包」为主。
- 形态：**形态无关**（Q3 决议）。Phase 1 单客户私有化（Docker Compose）；Phase 3 再启用多租户 SaaS。
- 商业：**闭源商业**（Q8 决议）；Pack SDK 生态文档 Phase 3 才对外开放；企业定制包默认私有、不进入公开市场。

### 1.4 五层架构定位

| 层 | 名称 | 职责 | 剥离后形态 |
|---|---|---|---|
| L5 | **插件层 Plugin Layer** | 行业包 / 官方包 / 企业定制包 / 运行期 Skills | `industry-packs/*`，可装卸、可签名、可升级 |
| L4 | **应用层 Application** | ORRIX Console 治理控制台 + 通用对话助手 + LLM Gateway | `apps/web`（瘦身后） |
| L3 | **内核层 Kernel** | 意图/编排/策略/记忆/评估/提案/审批/审计 + 契约 + 运行时池 | `packages/agent-os`（五入口不变） |
| L2 | **执行域 Execution** | 自持执行核 + 浏览器舰队 + 子服务 + 记忆桥 | 树内接管 OpenClaw；保留 hermes-bridge 🟢 |
| L1 | **Provider 中立层** | LLM / 搜索等多供应商抽象与降级链 | 新增 LLM Gateway 契约 |

### 1.5 不可协商的设计原则

1. **内核不执行业务，插件不侵蚀内核**：插件只能通过 manifest + 公开 schema 注入资产，禁止侵入内核与执行核。
2. **治理门禁不可绕过**：审批防线（AGENTS §6.5/§6.6）、审计留痕（§6.2）、对话机密防护（§6.7）原文级继承。
3. **Provider 中立**：底座不绑死任何 LLM/搜索厂商；`db-fallback` 降级哲学上升为底座强制契约。
4. **契约先行**：跨域对象先有 Zod schema 与版本，再有 handler；禁止先页面后补接口。
5. **行业无关**：底座代码禁止行业字面量（复用 CI `check:industry-agnostic` 零豁免门禁）。
6. **执行可追溯**：无 ActionReceipt 不得声称外部动作完成。
7. **升级可回滚**：包升级、OS 升级、Harness 变更都必须有回滚路径。
8. **零生产影响**：ORRIX OS 全程在 `orrix-os` 分支孵化，不部署、不切流、不触碰现网数据库。
9. **闭源商业**：对外发布、生态开放程度由 OWNER 逐版本批准。
10. **AI 不自改治理宪法**：AGENTS/SOUL/CLAUDE 的修改必须人工审批，AI 只能提提案。

### 1.6 非目标（Non-Goals）

- 不做通用聊天机器人或模型训练平台；不自建基础模型。
- 不把「自动改源码」作为默认进化路径（仅生成工程建议，走人工 PR）。
- 不在 Phase 1 提供第三方插件市场与多租户 SaaS。
- 不追求行业全覆盖；Phase 1 只保证「裸底座 + 三个官方包 + 一个示例包」闭环。
- 不承诺 SOC2/等保认证（Phase 1），仅提供可审计、可部署、可隔离的技术基础。

---

## 第二章 范围与边界（Q1 决议）

### 2.1 模块归属裁决表

| # | 模块 | 实测证据（附录 B） | 归属 | 去向 |
|---|---|---|---|---|
| ① | 外贸业务域（Inquiry/Quotation/ExchangeRate 等 9 model + 8 API 路由 + 23 个 UI 文件 + 13 个 `ft-*` 运行期技能） | 行业 model 9、路由 9 文件/595 行、UI 23 文件/4,648 行 | **官方包** | `industry-packs/foreign-trade` |
| ② | 内容工厂 + 营销出站（31 model、`lib/server/content-factory` 80 文件/22,161 行、`growth` 30 文件/4,587 行、13 个 API 路由） | 行业 model 31、行业路由 105 文件中占比最大 | **官方包** | `industry-packs/content-factory`（一包两模块：content-factory + outbound，Phase 1 不拆） |
| ③ | 行业情报中心（A1-A5 心跳、9 个 intel skills、星云 UI；无专属 model，复用 `Knowledge*` + `MarketIntelligence`） | 底座内 Intel SSE 事件 107 处；UI 2 文件/245 行 | **官方包**；SSE/心跳**基础设施留底座** | `industry-packs/industry-intelligence`（`MarketIntelligence` 归此包） |
| ④ | 浏览器舰队（browser-vnc / browser-orchestrator / browser-use-svc + `BrowserProfile`/`LiveSession`/`SearchTask` 族） | docker 32 文件、6 个浏览器相关服务定义 | **底座** | `docker/` + `apps/web` 通用执行路由 |
| ⑤ | 计费增长域（Subscription/Invoice/CreditLedger/Invite/Waitlist 等 16 model） | 16 个 model | **底座** | 保留 |
| ⑥ | 知识证据面（ADR-037/038/039；6 个 `Knowledge*` model） | 6 model + 18 文件/5,344 行 | **底座**（含租户 ACL） | 保留 |
| ⑦ | IM / 通道（4 model + 渠道适配器） | 4 model、`lib/server/im` 18 文件/4,492 行 | **底座** | 保留（执行域能力） |
| ⑧ | 营销官网页面（(marketing) 3 页 + 8 个 marketing 组件） | 3 页面 | **不进底座** | 留在 HermesClaw 原仓库 |
| ⑨ | 开发期 AI Coding Skills（`.claude/skills` 23 目录，含 13 个 `ft-*`） | 23 目录 | **不进运行期底座** | 开发工具资产，随仓库保留；与运行期 Skill 明确区分 |
| ⑩ | 平台通用能力（认证/租户/Agent/项目/记忆/工作流/治理/运行时池/能力注册/工件/调度） | 底座保留 140 model | **底座** | 保留并冻结边界 |

### 2.2 裸底座（零插件）开箱定义（Q7 决议）

裸 ORRIX OS = **管理控制台 + 通用对话助手 + 治理审计 + 插件运行时 + 通用执行能力**：

- 控制台：工作区/成员/RBAC、Agent 管理、技能与连接器、审批中心、审计、包管理、模型与 Provider 配置、运行时状态。
- 通用助手：可对话、可编排通用工作流，但**不含任何行业技能**。
- 通用执行能力：记忆、浏览器、连接器、调度、知识库、计费计量（不含行业模板）。
- 附带 **`office-starter` 通用办公员工示例包**（官方签名，作为企业定制包的最小参考实现）。

### 2.3 三类扩展与信任分级（Q5 决议）

| 扩展形态 | 内容 | 信任级别 | Phase 1 能力 | 治理 |
|---|---|---|---|---|
| **Skill（运行期）** | prompt / DAG / 工具绑定 / SOP 的声明式能力 | 低 | ✅ | 随包分发；调用走审计与策略 |
| **Pack（行业/企业包）** | agents / workflows / skills / knowledge / connectors / schemas / dashboards / eval-rules + 可选 runtimeModules | 中 | ✅（仅官方与私有签名包） | manifest 强签名 + 兼容门禁 + OWNER 安装审批 |
| **Plugin（可执行扩展）** | 自定义连接器 / 工具 handler / UI slot / 原生依赖 | 高 | ❌ 不开放第三方；企业定制走 OEM 白名单 | 子进程沙箱 + capability 白名单 + 双人复核（Phase 2） |

> 开发期 `.claude/skills`（AI Coding Agent 使用的技能）不属于运行期 Skill，不参与产品包装载与签名治理。

### 2.4 发行版（Distribution）定义

发行版 = ORRIX OS 版本锁定 + 一组签名插件包 + 一份品牌/交付配置（不含底座代码 fork）。

```yaml
# distribution.yaml（示例，Phase 2 落地）
distributionId: hermesclaw-foreign-trade
base: { os: "1.x", minOsApi: "1.0.0" }
packs:
  - { packId: foreign-trade, version: "1.2.x" }
  - { packId: industry-intelligence, version: "2.0.x" }
brand: { product: HermesClaw, consoleTitle: "HermesClaw 外贸版" }
```

### 2.5 归属决策树

```mermaid
flowchart TD
    A["新功能/新模块"] --> B{"是否含行业语义<br/>（行业字段/流程/术语）？"}
    B -->|是| C{"是否需要可执行代码<br/>（新连接器/工具/原生依赖）？"}
    B -->|否| D{"是否改变控制/执行/治理契约？"}
    C -->|否| E["放进行业包 / 企业包<br/>（manifest + 资产）"]
    C -->|是| F["Phase 1 拒绝；Phase 2 走 OEM<br/>子进程沙箱 + capability 白名单"]
    D -->|是| G["先改 event-contracts schema<br/>+ ADR + 兼容评估，再进底座"]
    D -->|否| H{"是否通用执行/治理能力？"}
    H -->|是| I["进底座（apps/web 或 agent-os）"]
    H -->|否| J["进发行版配置 / 应用层 UI"]
```

### 2.6 单底座主干与同步升级（Base Trunk Policy，2026-10-21 追加决议）

1. **唯一主干**：底座代码（`packages/agent-os` + 底座 `apps/web` + 底座 schema）只有一条演进主线；`orrix-os` 分支与生产发布线（`V3.00.24.20-Beta` 及其后续）不得各自独立升级底座。
2. **同步方向**：
   - 生产侧底座热修：合并生产发布后，**5 个工作日内**同步进 `orrix-os`（cherry-pick / merge，冲突以生产修复语义为基准）。
   - `orrix-os` 底座变更：通过全量门禁后，必须**回迁生产发布线**（cherry-pick / merge，进入下一 release 窗口并逐 SHA 管理员批准）；回迁前不得用于任何客户交付。
3. **同步门禁**：每次同步必须跑 `typecheck + test + check:boundaries + check:industry-agnostic + check:base-standalone`，并在 `docs/spec/base-sync-log.md` 记录双向同步 commit。
4. **禁止事项**：禁止在发行版/客户项目中修改底座代码；禁止以「从 orrix-os 复制一份」的方式创建第二主干。
5. **例外（新定制项目）**：OWNER 明确批准「创建新定制项目」时，允许该项目锁定某一底座版本（`baseVersion` + `osApiVersion`），但必须：
   - 项目 manifest 声明锁定版本；
   - 安全修复必须回补（P0 优先）；
   - 每季度评估是否回归主干。
6. **Phase 3 升格后**：独立 repo 仍保持同一主干；发行版仓库只消费 `@orrix/agent-os` 发布版本与签名包。生产与 ORRIX OS 的发布节奏由 OWNER 统一批准。

### 2.7 B3.0 实施裁定（2026-10-21，执行期冻结）

| # | 裁定 | 落地文档 |
|---|---|---|
| **D-B3-01** | 行业 UI 不进底座（属发行版层 / Phase 2 UI 扩展）；底座只保留通用 Console | ADR-041 §3.5 |
| **D-B3-02** | 行业 HTTP 路由收敛为通用 `/api/pack-runtime/[packId]/[operation]`（manifest `operations[]` 白名单） | ADR-041 §3.4 |
| **D-B3-03** | outbound/growth 归 content-factory 包（一包两模块）；foreign-trade 仅保留 3 model；MarketIntelligence 归 industry-intelligence；`IndustryPack` 模板目录为平台级资产保留底座；`CompassProposal` 归底座（诊断/Compass 有真实消费者） | `docs/spec/b3-migration-matrix.md` |
| **D-B3-04** | 包数据访问：多 schema + 独立 Prisma client + `PackRuntimeContext`（失败降级 B'/C） | ADR-041 |

> 上述裁定在 B3.1 开工前可零成本回退（删文档即可）；B3 完成后 §2.1 / §4.1 的 model 数字修订为 **foreign-trade 3 / content-factory 35 / industry-intelligence 1**（B3.3 后底座 142，最终形态）。

---

## 第三章 系统架构

### 3.1 总体分层架构

```mermaid
flowchart TB
    subgraph PL["L5 插件层 · 可装卸 · 强签名"]
        FTP["foreign-trade 官方包"]
        CFP["content-factory 官方包"]
        IIP["industry-intelligence 官方包"]
        OSP["office-starter 示例包"]
        ECP["企业定制包（私有）"]
    end

    subgraph APP["L4 应用层 · apps/web（瘦身后）"]
        CON["ORRIX Console<br/>治理控制台"]
        CHAT["通用对话助手<br/>会话/编排/项目空间"]
        GW["LLM Gateway<br/>Provider 中立路由 + 降级链"]
    end

    subgraph KER["L3 内核层 · packages/agent-os"]
        EC["event-contracts<br/>契约单源"]
        HK["kernel<br/>意图/编排/策略/记忆/评估/提案"]
        SDK["sdk<br/>manifest 验签 + 装载 + 兼容门禁"]
        RP["runtime-pool<br/>租约/心跳/回收"]
    end

    subgraph EXE["L2 执行域 · 完全自持"]
        ADP["adapter<br/>执行适配（契约锁定）"]
        FLEET["浏览器舰队<br/>vnc / orchestrator / use-svc"]
        SUBS["子服务<br/>research-service / vision-ocr-service"]
        HB["hermes-bridge 记忆桥<br/>🟢 v0.21.0 选点冻结"]
    end

    subgraph PROV["L1 Provider 中立层"]
        LLMP["LLM：OpenAI 兼容 / Anthropic / Gemini / 本地 Ollama·vLLM"]
        SRCH["搜索：Tavily → Bing → DuckDuckGo 降级链"]
    end

    DB[("PostgreSQL<br/>底座 140 model + 包数据")]

    PL -->|"manifest + Ed25519"| SDK
    CON --> HK
    CHAT --> HK
    GW --> LLMP
    HK --> EC
    SDK --> EC
    HK --> RP
    RP --> ADP
    ADP --> FLEET
    ADP --> SUBS
    HK <-->|"记忆读写"| HB
    SUBS --> SRCH
    HK --> DB
    ADP --> DB
    SDK --> DB
```

### 3.2 部署拓扑

**Phase 1（单客户私有化，推荐的第一个可交付形态）**

```mermaid
flowchart LR
    U["企业用户浏览器"] --> N["Nginx / TLS 入口"]
    N --> APP["ORRIX OS 应用容器<br/>Next.js + API + SSE"]
    APP --> PG[("PostgreSQL 15")]
    APP --> CRON["cron / 调度器"]
    APP --> BR["浏览器舰队<br/>browser-vnc / orchestrator / use-svc"]
    APP --> RS["research-service"]
    APP --> VO["vision-ocr-service"]
    APP --> LLM["外部 LLM Provider<br/>OpenAI 兼容 / Anthropic / Gemini"]
    APP --> LOCAL["本地模型<br/>Ollama / vLLM（可选）"]
    BR --> NET["Internet（出站白名单）"]
```

- 单实例、单租户、独立数据库；`docker compose up` 全健康即可交付。
- 不依赖 CI 构建镜像（沿用 §13 事故经验：生产构建在本机构建）；本规格书的「部署」仅指客户私有环境，**不涉及现网蓝绿**。
- Phase 3 SaaS 化时保持同一进程边界，增加：入口网关、无状态 Web 多副本、调度器租约、outbox 消费者、租户隔离策略。

### 3.3 运行时数据流（任务主链）

```mermaid
sequenceDiagram
    participant U as 用户/渠道
    participant C as ORRIX Core（控制面）
    participant R as Runtime Pool
    participant E as ORRIX Edge（执行域）
    participant DB as PostgreSQL
    participant X as 外部系统
    U->>C: 目标 / 指令
    C->>C: 意图解析 → WorkflowPlan → 策略裁决（L1-L4）
    C->>DB: 写 TaskEnvelope + WorkflowRun（pending）
    C->>R: 申请 RuntimeLease
    R-->>C: leaseId + 能力绑定
    C->>E: dispatch TaskEnvelope
    E->>E: 审批门禁 / 租约回查（approved + 有效期）
    E->>X: 执行连接器动作
    X-->>E: 回执 / 错误
    E->>DB: ExecutionEvent + ActionReceipt + ExecutionSummary
    E-->>C: 事件回传
    C->>DB: AuditLog（二阶段）+ 状态收敛
    C-->>U: SSE 投影（业务语义摘要）
```

### 3.4 插件包生命周期

```mermaid
stateDiagram-v2
    [*] --> available
    available --> installing: install（验签 + 兼容门禁 + RBAC）
    installing --> installed: schema provision 成功
    installing --> failed: 验签/兼容/建表失败（整体回滚）
    installed --> active: activate（OWNER 确认）
    active --> inactive: deactivate
    inactive --> active: activate
    active --> upgrading: upgrade（带 migrationRules）
    upgrading --> active: 迁移成功
    upgrading --> active: 迁移失败自动回滚到上一版本
    installed --> deprecated: uninstall（软弃用）
    inactive --> deprecated: uninstall
    deprecated --> [*]: 数据保留（禁止物理删除）
```

### 3.5 LLM Gateway 降级链（底座强制契约）

```mermaid
flowchart LR
    REQ["/api/llm/route"] --> P1["provider #1（priority 最高）"]
    P1 -->|"成功"| OK["响应 + ModelUsageRecord 计量"]
    P1 -->|"超时/5xx/限流"| P2["provider #2"]
    P2 -->|"成功"| OK
    P2 -->|"仍失败"| PN["provider #N（含本地模型兜底）"]
    PN -->|"全部不可用"| FB["db-fallback<br/>只读统计/缓存结果"]
    FB -->|"有可用数据"| OK2["mode: db-fallback（显式标记）"]
    FB -->|"无可用数据"| ERR["结构化错误<br/>message + reason + nextStep"]
```

规则：

- 降级**不允许**抛未捕获错误中断调用方（Agent 心跳、工作流节点均受保护）。
- 降级输出必须显式携带 `mode: "db-fallback"`，前端可区分数据可信度。
- 降级只写 `logger.warn/error`，**禁止**写 AuditLog 高风险日志（配置问题不污染审计链）。
- 每次调用写 `ModelUsageRecord`（provider/model/token/cost/latency），作为计费与评估的唯一计量口径。

### 3.6 技术栈基线（以仓库现网为准，不在剥离期升级）

Next.js 16 + React 19 + TypeScript 5 + Tailwind v4 + Zustand 5 + TanStack Query 5 + Prisma（仓库锁定版本）+ PostgreSQL 15 + pnpm 11 + Turborepo + Vitest + Playwright。

### 3.7 非功能基线（Phase 1 验收口径）

| 指标 | Phase 1 目标 |
|---|---|
| 单次 API 读取 P95 | ≤ 500ms（本地 PG，不含 LLM） |
| SSE 首事件 | ≤ 1s（无冷启动） |
| 任务幂等 | 重复提交同一 `Idempotency-Key` 不产生第二次外部写 |
| 审计完整性 | 所有治理/外写动作 100% 落 AuditLog（二阶段） |
| 崩溃恢复 | 进程重启后未完成 WorkflowRun 可被巡检任务识别并标记失败/重试 |
| 降级可用性 | LLM 全部不可用时，管理台与只读统计可用 |

---

## 第四章 数据库 Schema 设计（Q2 决议）

### 4.1 数据分层与归属（实测）

| 类别 | 数量 | 处置 |
|---|---|---|
| 底座保留 | **148 model / 12 enum** | 瘦身保留（142 + SPEC §4.3 六个可靠性模型；B4 基线） |
| 外贸包 | 3 model | 移出 → `foreign-trade` 包强 schema 表 |
| 行业情报包 | 1 model（`MarketIntelligence`） | 移出 → `industry-intelligence` 包 |
| 内容工厂 + 营销 | 35 model（workspace 级） | 移出 → `content-factory` 包（`CompassProposal` 归底座） |
| 新增底座 model | **6**（+3 预留） | 见 4.3 |
| 迁移基线 | 全新 `0001_orrix_os_init` | 不继承 HermesClaw 的 102 条迁移历史 |

> B3.0 裁定（D-B3-03，2026-10-21；B3.2a/B3.2c-2a/B3.2c-2b/B3.3/B4 修订）：实际包归属为 **foreign-trade 3**（Inquiry/Quotation/ExchangeRate，底座副本已删）、**content-factory 35**（内容工厂工作区表 29 + outbound/growth 6；`CompassProposal` 归底座）、**industry-intelligence 1**（MarketIntelligence）；`IndustryPack` 为平台级内容模板目录（无 workspaceId），保留底座；底座 schema 由 181 → **146** → **143** → **142**；B4 基线纳入 §4.3 六个可靠性模型 → **148 model**（V1 基线，迁移仅 `0001_orrix_os_init`）。

### 4.2 底座 Schema 分组清单（B3.0 基线 140；B3.2c-2a 146；B3.2c-2b 143；B3.3 后 142；B4 基线 148）

| 域 | 数量 | 代表 model |
|---|---|---|
| 认证 / 租户 | 13 | Workspace, WorkspaceSettings, WorkspaceMember, User, Account, Session, Secret, ApiKey |
| Agent / 技能 | 8 | Agent, AgentLog, ReasoningTrace, Skill, SkillBinding, LearnedSkillDraft |
| 项目空间 | 8 | Project, FileRecord, ProjectInstruction, ProjectSkillBinding, ChatSwarmRun |
| 记忆 | 4 | Memory, MemoryRevision, MemoryAccessLog, KnowledgeGap |
| 连接器 / 通道 | 5 | Connector, ConnectorSetup, ConnectorLease, EmailTemplate, EmailSendLog |
| IM | 4 | ImChannelAccount, ImUserBinding, ImChatMapping, ImInboundMessage |
| 工作流 / 运行 | 13 | Workflow, WorkflowRun, WorkflowNodeRun, StepRun, Task, ApprovalCheckpoint, DeliveryPlan |
| 治理 / 审计 | 14 | AuditLog, ActionReceipt, ExecutionSummary, ExecutionEvent, TaskEnvelope, Artifact, RollbackRecord, BudgetPolicy |
| Harness / 提案 | 7 | HarnessProposal, HarnessSnapshot, HarnessCanary, HarnessRollback, ExecutionProposal |
| 能力注册 | 12 | ToolRegistry, ToolGrant, CapabilityVersion, IndustryPackInstallation, OrrixCapabilityContract 等 |
| Case 运行时 | 14 | RuntimePool, RuntimeInstance, RuntimeLease, RuntimeBinding, RuntimeHeartbeat, OrrixCase 系列 |
| 知识库 | 6 | KnowledgeAsset, KnowledgeAssetVersion, KnowledgeDerivative, KnowledgeIndexSnapshot, KnowledgeQuery, KnowledgeEvidence |
| 浏览器 | 2 | BrowserProfile, LiveBrowserSession |
| 搜索 / 研究 | 6 | SearchTask, SearchActionReceipt, SearchEvidenceRecord, SearchReport, ResearchRenderCache |
| 计费增长 | 16 | Subscription, Invoice, CreditLedger, ModelUsageRecord, Invite, WaitlistEntry 等 |
| 调度 | 4 | UserSchedule, ScheduleExecution, CronContinuitySnapshot, CronHandoffRecord |
| 其他 | 4 | Conversation, ConversationMessage, AnswerSnapshot, McpHealthCheck |

> `IndustryPackInstallation` 留在底座（包安装登记属于控制面），但行业业务表全部移出。

### 4.3 新增底座 model（Prisma 片段）

```prisma
// 1) 包签名公钥登记（Q4/Q5）
model PackSigningKey {
  id        String        @id @default(cuid())
  keyName   String        @unique
  algorithm String        @default("ed25519")
  publicKey String
  status    PackKeyStatus @default(active)
  createdAt DateTime      @default(now())

  @@map("pack_signing_keys")
}

enum PackKeyStatus {
  active
  retired
  compromised
}

// 2) 包长尾数据统一 JSONB 存储（Q2-C 混合持久化）
model PackDataRecord {
  id          String   @id @default(cuid())
  workspaceId String
  packId      String
  collection  String
  refKey      String?
  data        Json
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  @@index([workspaceId, packId, collection])
  @@index([packId, collection, refKey])
  @@map("pack_data_records")
}

// 3) Provider 中立端点注册（Q6/Q7）
model ModelProviderConfig {
  id          String         @id @default(cuid())
  workspaceId String?
  provider    String
  label       String
  baseUrl     String
  apiKeyRef   String?
  modelId     String
  priority    Int            @default(100)
  enabled     Boolean        @default(true)
  health      ProviderHealth @default(unknown)

  @@index([provider, enabled, priority])
  @@map("model_provider_configs")
}

enum ProviderHealth {
  healthy
  degraded
  unknown
  down
}

// 4) 事务性 outbox（第六章，Q3/Q4）
model OperationOutbox {
  id            String    @id @default(cuid())
  workspaceId   String
  eventType     String
  aggregateType String
  aggregateId   String
  payload       Json
  status        OutboxStatus @default(pending)
  attempts      Int       @default(0)
  nextRetryAt   DateTime?
  lastError     String?
  createdAt     DateTime  @default(now())
  sentAt        DateTime?

  @@index([status, nextRetryAt])
  @@index([workspaceId, aggregateType, aggregateId])
  @@map("operation_outbox")
}

enum OutboxStatus {
  pending
  sent
  failed
  dead
}

// 5) 幂等键（6.4）
model IdempotencyKey {
  id           String   @id @default(cuid())
  workspaceId  String
  scope        String
  key          String
  requestHash  String
  status       String   @default("in_progress")
  responseRef  String?
  expiresAt    DateTime
  createdAt    DateTime @default(now())

  @@unique([workspaceId, scope, key])
  @@index([expiresAt])
  @@map("idempotency_keys")
}

// 6) 死信任务（6.5）
model DeadLetterJob {
  id          String    @id @default(cuid())
  workspaceId String
  kind        String
  payload     Json
  error       String
  attempts    Int       @default(0)
  status      String    @default("open")
  createdAt   DateTime  @default(now())
  resolvedAt  DateTime?
  resolvedBy  String?

  @@index([status, createdAt])
  @@map("dead_letter_jobs")
}
```

**扩展 `IndustryPackInstallation`**（新增列，B4 已落库）：`signedManifestHash`、`signature`、`signingKeyId`、`schemaDeclarations Json?`、`installedTables Json?`、`previousVersion`、`distributionId`。

> **B4 落地**：上述 6 model + 4 enum 与 `IndustryPackInstallation` 扩展列已写入 `prisma/schema.prisma`，并纳入迁移基线 `prisma/migrations/0001_orrix_os_init`（148 model、148 张业务表；102 条行业迁移历史已清理）。

**Phase 2 预留（本期只留迁移位，不实现）**：`SsoConnection`（OIDC/SAML）、`RoleDefinition`（租户自定义角色）、`ScimToken`、`LicenseEntitlement`（企业授权）。

### 4.4 包数据持久化规则（Q2-C 混合）

1. **强 schema 表**：包在 `schemaDeclarations` 中声明少量核心表，安装器生成 `pack_<packId>__<Table>` 前缀表。
   - 类型白名单：`String / Int / Float / Boolean / DateTime / Json` + 强制 `workspaceId` 列。
   - **禁止外键指向底座核心表**（防插件侵蚀底座）；跨包引用只允许经 capability。
   - Phase 1 由安装器输出受控 migration 模板，人工审核后执行；Phase 2.3 自动化。
2. **长尾数据**：一律走 `PackDataRecord` JSONB 集合，包内自定义 `collection` 命名空间。
3. **卸载语义**：Graceful Deprecation——软标记废弃、数据保留，**禁止物理删除**。
4. **跨包读**：通过 capability 调用，禁止直接读其他包的表。

### 4.5 多租户与隔离（Q2 决议）

- Phase 1：**行级隔离**——所有业务表强制 `workspaceId`；服务层边界 + Prisma 查询强制带 `workspaceId`；越权测试入 CI。
- Phase 2：多实例高可用（无状态 Web + 调度器租约）；仍未启用多租户 SaaS。
- Phase 3：配置化隔离策略（行级 / schema-per-tenant / DB-per-tenant），高合规客户可独立库；压测通过后启用。
- `Secret` 表按 workspace 隔离；`apiKeyRef` 只存引用，禁止明文；插件默认不能读底座 Secret。

### 4.6 Migration 策略（Q2 决议）

| 决策 | 内容 |
|---|---|
| 基线 | 全新 `0001_orrix_os_init`，不继承 HermesClaw 迁移历史；现网库与底座库**物理隔离** |
| 变更 | 只加不删（additive only）；禁止 `db push`、禁止 `migrate down`；修复用 forward-fix migration |
| 验证 | CI 用空库 `prisma migrate deploy` + `migrate status` 无 drift（复用现网 G1 门禁） |
| 包表 | 包强 schema 表变更 = 包版本升级的一部分，必须携带 `migrationRules` |
| 部署 | 交付采用 `prisma migrate deploy`；生产迁移必须备份 + 双人复核 + 恢复演练 |
| 种子 | 幂等 upsert；底座 seed 仅最小工作区/管理员；行业 seed 随包 |

### 4.7 核心 ER 图

```mermaid
erDiagram
    Workspace ||--o{ WorkspaceMember : has
    Workspace ||--o{ Agent : owns
    Workspace ||--o{ Project : owns
    Workspace ||--o{ Workflow : owns
    Workspace ||--o{ AuditLog : audits
    Workspace ||--o{ Memory : remembers
    Workspace ||--o{ IndustryPackInstallation : installs
    Workspace ||--o{ ModelProviderConfig : configures
    Workspace ||--o{ OperationOutbox : outboxes
    Workspace ||--o{ IdempotencyKey : dedupes
    Workspace ||--o{ DeadLetterJob : deadletters
    Workflow ||--o{ WorkflowRun : produces
    WorkflowRun ||--o{ WorkflowNodeRun : contains
    Task ||--o{ WorkflowRun : drives
    Task ||--o{ ExecutionEvent : emits
    Task ||--o{ ActionReceipt : receipts
    IndustryPackInstallation }o--|| PackSigningKey : verifies
    IndustryPackInstallation ||--o{ PackDataRecord : stores
    Workflow ||--o{ ApprovalCheckpoint : gates
    Agent ||--o{ SkillBinding : binds
```

### 4.8 数据保留与删除

- AuditLog：**禁止物理删除**（AGENTS 红线）；保留期默认「永久」，可配置归档导出。
- ExecutionEvent / ActionReceipt / WorkflowRun：默认保留 180 天后归档；可审计配置。
- 记忆：`MemoryRevision` 版本化保留；压缩只生成新版本，不销毁历史。
- 租户离场：导出 → 软弃用 → 数据保留策略按合同执行，禁止未审计的物理删除。

---

## 第五章 核心契约设计（API / Server Actions）

### 5.1 契约原则

- 契约对象在 `packages/agent-os/src/event-contracts` **单源定义**（Zod + 类型推导）。
- 所有外部输入必须校验；所有跨域事件携带 `version`。
- 错误一律三段式（`message / reason / nextStep`，CLAUDE §14.4）。
- 写操作默认幂等（`Idempotency-Key`）；读操作可缓存。
- 外部 API 路径本期**不重命名**（`/api/hermes/*` 等保留）；内部语义可映射到 ORRIX 命名。

### 5.2 契约对象与版本

| 对象 | 位置 | 版本口径 |
|---|---|---|
| TaskEnvelope | event-contracts（per-object version） | 保持现网版本；ORRIX OS 基线仍为 1.0.0 |
| ExecutionEvent / ActionReceipt / ExecutionSummary | event-contracts | 同上 |
| HarnessBundle / EvaluationReport / EvolutionProposal | event-contracts | 同上 |
| PackManifest | `industry-manifest.ts` | 新增 `compatibleOsVersion`；双读 `compatibleHermesApi` |
| CapabilityContractV1 | `capability-contract.ts` | 保持 V1 |
| RuntimeLease 系列 | `runtime-pool.ts` | `RUNTIME_POOL_CONTRACT_VERSION = 1.0.0` |
| ExecutionProposal | event-contracts | 保持 |
| `CONTRACT_VERSION` | `shared.ts` | **本期保持 1.0.0**（不升 2.0，避免破坏现网契约） |
| `OS_API_VERSION` | **新增** `os-version.ts` | `1.0.0`（底座对包的兼容口径） |

### 5.3 版本兼容策略（Q6 决议）

1. `OS_API_VERSION` 采用 semver；Phase 1 冻结 `1.0.0`。
2. 包 manifest 新写 `compatibleOsVersion: { min, max }`；装载时双读：
   - 优先校验 `compatibleOsVersion`；
   - 缺失时回退校验 `compatibleHermesApi`（兼容存量包）；
   - 两者都缺 → 拒绝装载（fail-closed）。
3. 外部 API 路径与 `CONTRACT_VERSION` 本期不动；破坏性更名（`compatibleHermesApi → compatibleOsVersion` 清理、`/api/hermes/*` 重命名）放 **Phase 2 人工审批点 F**，单独提案。
4. 兼容窗口：底座承诺 **N-1**（当前主版本与上一主版本）内的包契约兼容；每个主版本至少 2 个 minor 的弃用公告期。
5. 包版本独立 semver；企业定制包可锁定底座版本区间，升级由 OWNER 审批。

### 5.4 核心 API 域矩阵（现有契约保留，不重写）

| 域 | 代表端点 | 方法 | 权限 | 幂等 / 审计 |
|---|---|---|---|---|
| 认证 | `/api/auth/*`、`/api/api-keys` | POST/GET/DELETE | 匿名/登录 | API Key 创建写审计 |
| 工作区 | `/api/workspaces`、`/api/workspaces/:id/members` | GET/POST/PATCH | ADMIN | 成员变更写审计 |
| Agent | `/api/agents*`、`/api/skills*`、`/api/skill-bindings*` | CRUD | MEMBER+ | 绑定变更写审计 |
| 任务 | `POST /api/tasks/dispatch`、`/api/tasks/:id` | POST/GET | MEMBER+ | 必带 Idempotency-Key；写审计 |
| 工作流 | `/api/workflow-runs*`、`/api/workflows*` | CRUD | MEMBER+ | 状态变更写 AgentLog + AuditLog |
| 审批 | `POST /api/approvals/:id/decide`、`/api/approvals*` | POST/GET | ADMIN/本人 | 二阶段审计；MEMBER 仅本人审批 |
| Harness | `/api/harness/evaluate`、`/api/harness/proposals*` | POST/GET | ADMIN | 提案全生命周期写审计 |
| 能力 | `/api/capabilities*` | CRUD/晋升 | ADMIN | 晋升走 scorecard + 审批 |
| 连接器 | `/api/connectors*`、`/health`、`/test` | CRUD/POST | ADMIN | 外写必须回执 |
| 记忆 / 知识 | `/api/memory*`、`/api/knowledge*` | CRUD | MEMBER+ | 变更版本化 |
| 调度 | `/api/schedules*`、`/api/cron/*` | CRUD/POST | ADMIN | 执行写审计 |
| 审计 | `/api/audit*`、`/api/audit/trace` | GET | ADMIN | 只读 |
| 事件流 | `GET /api/events/stream`（新）、`/api/openclaw/events`（兼容保留） | GET(SSE) | 登录 | 支持 `Last-Event-ID` 续传 |
| 运行时 | `/api/runtime*` | GET/POST | ADMIN | 租约/回收写审计 |
| 模型 | `/api/models`、`/api/llm/*`（新） | GET/POST | ADMIN | Provider 配置写审计 |
| 包管理 | 见 5.5（新） | — | — | 全部写审计 |
| 计费 | `/api/billing*`（现有） | GET/POST | ADMIN | 计量只读展示 |

### 5.5 新增端点详表

#### 5.5.1 插件包生命周期（Q4/Q5）

| 端点 | 方法 | 请求要点 | 成功响应 | 审计动作 |
|---|---|---|---|---|
| `/api/packs/install` | POST | `manifestUrl` 或上传 + `signature` + `signingKeyId` + `Idempotency-Key` | `{ installationId, status, capabilities[] }` | `pack.install.started` → `pack.installed / pack.install.failed` |
| `/api/packs` | GET | — | 包清单 + 健康度聚合 | — |
| `/api/packs/:packId/health` | GET | — | 能力健康 + 24h 调用统计 | — |
| `/api/packs/:packId/activate` | POST | `confirm: true` | `{ status: active }` | `pack.activated` |
| `/api/packs/:packId/deactivate` | POST | `confirm: true` | `{ status: inactive }` | `pack.deactivated` |
| `/api/packs/:packId/upgrade` | POST | `targetVersion` + 新签名 + `Idempotency-Key` | `{ status, migrationReport }` | `pack.upgrade.started/completed/failed` |
| `/api/packs/:packId` | DELETE | `confirm: true`（high 二次确认） | `{ status: deprecated }` | `pack.uninstalled`（软弃用） |

错误契约（三段式）：`signature.invalid` / `osVersion.incompatible` / `schema.provision.failed` / `pack.install.conflict`。

#### 5.5.2 LLM Gateway（Q6/Q7）

| 端点 | 方法 | 请求要点 | 响应 |
|---|---|---|---|
| `/api/llm/route` | POST | `{ capability, input, preferences? }`（可选 taskId/workflowRunId） | `{ content, provider, modelId, mode: normal \| db-fallback, usage }` |
| `/api/llm/providers` | GET | — | Provider 清单 + health + priority + 配额 |
| `/api/llm/providers` | POST/PATCH | ADMIN+ | 增改端点配置（`apiKeyRef` 仅存 Secret 引用） |

Provider 支持矩阵（Phase 1 全部兼容，真实联调 3 条参考链路）：

| 类别 | 供应商 | Phase 1 |
|---|---|---|
| OpenAI 兼容 | OpenAI、DeepSeek、通义 Qwen、GLM、Kimi（Moonshot）、任意兼容端点 | ✅ 适配器 + 真实联调 **DeepSeek** |
| 原生协议 | Anthropic、Google Gemini | ✅ 适配器 + 真实联调 **Anthropic** |
| 本地 | Ollama、vLLM（OpenAI 兼容端点形态） | ✅ 真实联调 **Ollama** |
| 搜索（执行域） | Tavily → Bing HTML → DuckDuckGo | ✅ 降级链平移 |

#### 5.5.3 健康与版本

- `GET /api/health`：进程/DB/队列健康。
- `GET /api/version`：`{ osVersion, osApiVersion, buildSha, contractVersion }`。

#### 5.5.4 通用 Pack Runtime（B3.1）

| 端点 | 方法 | 请求 | 响应 | 审计动作 |
|---|---|---|---|---|
| `/api/pack-runtime/[packId]/[operation]` | GET / POST | GET=query 参数；POST=JSON body（operation 名来自 manifest `operations[]`） | `{ success: true, data }` | `pack.runtime.invoke`（含 packId / operation / traceId / duration） |

规则：

- `operation` 必须命中该包 manifest 的 `operations[]` 白名单，否则 `pack.operation.unknown`（404）；
- 工作区未安装或已停用该包 → `pack.not.installed`（503）；
- `workspaceId` 由宿主从会话注入，**禁止**由请求体透传；
- 包独立 Prisma Client 经 `PackRuntimeContext.db` 注入；包不得 import 底座 Prisma / Next.js；
- RBAC：GET = VIEWER、POST = MEMBER；危险操作按 manifest 的 `automationLevel` / `riskLevel` 进入审批链。

### 5.6 Server Actions 使用边界

- **允许**：控制台低风险表单（个人资料、通知偏好、只读筛选），必须调用与 API 相同的 service 层并写审计。
- **禁止**：审批决策、包安装/升级/卸载、连接器外写、Harness 变更、密钥操作 —— 必须走 HTTP API（RBAC + 幂等 + 审计 + 可观测）。
- **禁止双轨**：同一业务能力不允许同时存在 Server Action 与 API Route 两套实现。
- 数据读取默认 Server Component 直取 + React Query `placeholderData`（沿用 CLAUDE 性能范式）。

### 5.7 错误契约

```json
{
  "error": {
    "code": "approval.required",
    "message": "这个操作需要审批授权才能执行",
    "reason": "批量对外写动作属于高风险操作，需确认收件人列表",
    "nextStep": "审批请求已发送到审批中心，请前往处理",
    "traceId": "tr_..."
  }
}
```

| code | HTTP | 含义 |
|---|---|---|
| `auth.unauthorized` | 401 | 未登录 |
| `rbac.denied` | 403 | 无权限 |
| `signature.invalid` | 403 | 包签名无效 |
| `osVersion.incompatible` | 409 | 包与底座版本不兼容 |
| `approval.required` | 202 | 已创建审批检查点 |
| `approval.expired` | 409 | 审批/租约过期 |
| `idempotency.conflict` | 409 | 幂等键复用但请求体不同 |
| `schema.provision.failed` | 500 | 包建表失败（已回滚） |
| `connector.receipt.missing` | 502 | 外部动作无回执（写失败） |
| `llm.unavailable` | 503 | 全部 Provider 不可用且无 db-fallback |
| `license.expired` | 403 | 授权到期（Phase 2） |
| `internal.error` | 500 | 兜底 |

### 5.8 幂等与重试约定

- 写接口支持 `Idempotency-Key`；同键同请求 24h 内返回首次响应，同键不同体返回 `idempotency.conflict`。
- 事件消费按 `eventId` 去重；外部连接器写动作必须携带业务幂等键（如 `taskId + nodeId`）。
- 自动重试仅限幂等动作；非幂等外写失败进入 `DeadLetterJob` 人工处理。

### 5.9 审计动作增量

新增：`pack.install.started|installed|failed`、`pack.activated|deactivated|upgraded|uninstalled`、`llm.provider.updated`、`license.issued|expired`（Phase 2）、`plugin.install`（Phase 2）。

---

## 第六章 状态同步与失败语义（Q3/Q4 决议）

### 6.1 真源矩阵

| 数据 | 真源 | 投影/派生 | 规则 |
|---|---|---|---|
| 治理决策 / 审批 / 审计 | AuditLog（PostgreSQL） | 审计页、通知 | 只追加；禁物理删 |
| 任务 / 工作流运行 | Task / WorkflowRun / StepRun | 前端看板、SSE | 状态机唯一入口；事件非真源 |
| 执行事件 / 回执 | ExecutionEvent / ActionReceipt | SSE、receipt 页 | 至少一次；按 eventId 去重 |
| 包安装 / 版本 | IndustryPackInstallation + manifest | 包管理页 | 签名与兼容门禁决定可装性 |
| 包业务数据 | 包强 schema 表 + PackDataRecord | 包内 UI | 只经包 API/capability 访问 |
| 记忆 | Memory + MemoryRevision | 检索服务 | 版本化，不销毁历史 |
| Provider 配置 | ModelProviderConfig + Secret | 管理台 | apiKeyRef 不落明文 |

**原则**：SSE / WebSocket / 前端 Store 全部是投影，不得作为真源；断线后从 DB 重放。

### 6.2 任务状态机

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: dispatch 成功
    queued --> cancelled: 用户取消 / 审批过期
    running --> waiting_approval: 命中审批门禁
    waiting_approval --> running: approved
    waiting_approval --> cancelled: rejected / expired
    running --> completed: 回执齐全 + summary
    running --> failed: 不可恢复错误（重试耗尽）
    running --> compensating: 需要补偿
    compensating --> failed: 补偿失败（人工）
    compensating --> completed: 补偿成功
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

### 6.3 事件投递模型（Q3 决议）

- **保证**：跨进程事件 = 至少一次（at-least-once）；消费端按 `eventId` 幂等。
- **Outbox**：所有外部副作用（发邮件/调 CRM/通知）先写 `OperationOutbox`（同事务），由分发器投递；失败重试（指数退避）→ `failed` → `dead`。
- **SSE**：连接建立后回放最近 N 条（沿用现网 30 条补偿包），支持 `Last-Event-ID`；前端事件总线按页面单例连接（CLAUDE 反模式 1/13）。
- **Phase 1 单实例**：进程内事件总线 + Outbox 轮询；Phase 2 多实例：DB 租约保证单调度器，Outbox 消费者可水平扩展。
- **重放**：运维可对指定 `workflowRunId` 重放事件（仅重放投影，不重放外部写）。

### 6.4 一致性与并发

- 写路径以 `prisma.$transaction` 保证「业务状态 + 审计 + Outbox」同事务。
- Harness 外部写路径：审计 **fail-closed**（任一审计写失败即整体回滚，ADR-N3-001）。
- 平台 `writeAuditLog` 现状为 fail-open，保留但对高危动作必须使用 fail-closed 封装（N1-F1 遗留项，Phase 1 复审）。
- 乐观并发：WorkflowRun/StepRun 更新带状态前置校验，非法迁移抛错并写告警。
- 审批租约：`acp-` 检查点回查必须同时校验 `approved` 与有效期。

### 6.5 失败语义矩阵

| 场景 | 检测 | 底座行为 | 用户可见 | 审计 |
|---|---|---|---|---|
| 外部写超时 / 5xx | 连接器异常 | 幂等重试（有限次）→ 失败进 DLQ；**不得声称成功** | 业务语言提示「未完成，可重试」 | `connector.execute` 失败 |
| Agent/运行进程崩溃 | 心跳丢失 / 租约到期 | 回收 lease；未完成 run 标记 `failed` 或按策略重试 | 任务面板状态更新 | `runtime.incident` |
| 审批超时 | 检查点 TTL | 取消任务，释放租约 | 「审批已超时，操作已取消」 | `approval.expired` |
| LLM 全部不可用 | 降级链耗尽 | 返回 `db-fallback`（有缓存）或结构化 503 | 明示「当前为缓存/离线数据」 | 不写高风险 AuditLog |
| 包安装/升级失败 | 验签/兼容/建表异常 | 事务回滚；`deprecate` 半装状态；上一版本保持 active | 安装失败原因 + nextStep | `pack.*.failed` |
| DB 不可用 | 健康检查 | 只读降级或 503；不写半状态 | 维护提示 | 恢复后补审计（如有） |
| 重复提交 | Idempotency-Key | 返回首次结果 | 无感 | 记录 replay |
| Outbox 投递失败 | 分发异常 | 重试 → DLQ | 运营告警 | `outbox.dead` |

### 6.6 补偿与死信（Q4 决议）

- 关键外写（邮件/CRM/HTTP/通知）执行前写 `intent`，执行后写 `receipt`；无回执不算完成。
- 补偿任务：`DeadLetterJob` 提供重试 / 人工确认 / 关闭三种处置，所有处置写审计。
- 对账任务（Phase 2）：按日核对 Outbox / Receipt / 外部系统状态，差异进 DLQ。
- 人工升级：失败任务进入「需人工处理」列表，附带业务语言说明与 nextStep。

### 6.7 多实例与调度（Phase 2）

- Web 无状态化（会话/JWT/共享存储），可水平扩展。
- 调度器使用 DB 租约（`RuntimeLease`/`SchedulerLease`）保证单活跃；崩溃后租约过期自动接管。
- SSE 通过共享总线或 DB 轮询投影，单连接由前端 Provider 统一管理。

---

## 第七章 插件与 Skills 系统（Q5 决议）

### 7.1 职责边界

| 形态 | 谁开发 | 能做什么 | 不能做什么 |
|---|---|---|---|
| Skill（运行期） | 包作者 | 声明 prompt / DAG 节点 / 工具绑定 / SOP | 执行任意代码、访问未授权连接器 |
| Pack | 官方 / 企业交付 | 注入 agents/workflows/skills/knowledge/schemas/dashboards/eval-rules；声明 runtimeModules | 改底座表结构、外键指向底座、绕过审批/审计 |
| Plugin（Phase 2） | OEM / 生态 | 自定义连接器/工具 handler（子进程沙箱） | 默认无网络、无底座 Secret、无系统调用 |

### 7.2 Pack Manifest 规范

```yaml
apiVersion: orrix.io/v1alpha1
packId: foreign-trade
version: 1.2.0
displayName: 外贸业务包
industry: foreign-trade
scope: vertical            # vertical | cross-industry
compatibleOsVersion: { min: "0.12.0", max: "4.0.0" }   # 新字段（写入）
compatibleHermesApi: { min: "0.12.0", max: "4.0.0" }   # 存量字段（双读保留）
compatibleRuntimeVersion: { min: "0.12.0", max: "4.0.0" }
runtimeModules: [ ... ]     # orrix-core-skill | orrix-core-workflow | model-prompt | edge-adapter-ref
capabilities: [ ... ]       # capabilityKey + input/output schema ref
criticalActionTypes: [trade.send-quotation, trade.sign-contract]
schemaDeclarations:
  - table: inquiries
    columns: [ { name: workspaceId, type: String, required: true }, ... ]
permissions:
  connectors: [email, http]
  network: false
  secrets: own-only
signature: { keyId: "orrix-official-2026", algorithm: "ed25519", value: "..." }
migrationRules: [ ... ]
```

> v1.4.0（B3.1）新增两个字段：`operations[]`（通用 pack-runtime 操作白名单 + method/风险等级）与 `schemaDeclarations[]`（包强 schema 表声明，安装器据此建表）。未声明 `operations` 的包不暴露任何 pack-runtime 能力（fail-closed）。

校验规则：缺失必填字段 / 签名无效 / 版本不兼容 / 结构非法 → 拒绝装载（fail-closed）。

### 7.3 签名与验签

- manifest **强制 Ed25519 签名**（官方包与企业包都必须签名）；`PackSigningKey` 只登记公钥。
- 私钥 Phase 1 由 OWNER 离线保管，不进入仓库/CI secret；泄露走 `compromised` 状态 + 全量重签。
- 规范化 manifest（键排序、去空白、UTF-8）后计算 hash 再验签；hash 落 `signedManifestHash`。
- Phase 2 支持密钥轮换与多签名（官方 + 企业双签）。

### 7.4 安装 / 升级 / 卸载流程

```
install:
  1. RBAC（OWNER/ADMIN）+ 二次确认
  2. 拉取 manifest → 规范化 → 验签
  3. 兼容门禁（compatibleOsVersion → 回退 compatibleHermesApi）
  4. 冲突检查（同名包/重复安装/版本降级）
  5. 二阶段审计 pack.install.started
  6. schema provision（受控 migration 模板 / JSONB）
  7. 能力注册（版本化、幂等）
  8. 审计 pack.installed；失败 → 回滚 + pack.install.failed
upgrade:
  1. 目标版本必须 > 当前；带 migrationRules；备份包数据
  2. 迁移失败自动回滚到上一版本（保留旧表/旧 JSONB）
uninstall:
  1. 软弃用（deprecated）；保留数据；能力下线
  2. 禁止物理删表；如需清理走独立审批 + 归档
```

### 7.5 能力注册与晋升

- capability 生命周期：`draft → shadow → canary → active`（逐级，不得 YAML 直改）。
- 晋升走 `promoteCapability` → 五维 scorecard → 门禁 → 提案 + 审批单（强制人工）。
- capability 版本化；`CapabilityVersion` + `CapabilityUsageLog` 记录调用与健康度。

### 7.6 运行时执行模型

- Phase 1：**声明式优先**。包只提供 manifest + 资产；`runtimeModules` 走受控 loader（`pack-module-loader`），动态 import 白名单内的模块。
- **包运行时预编译**：`pnpm packs:build` 将 `src/runtime.ts` 打包为 `dist/runtime.mjs`（ESM/Node20）；loader 优先加载 dist 产物、回退 `src/*.ts`（开发），消除生产环境直接 import `.ts` 的风险（R-B3-1）。`dist/` 为构建产物，gitignore，随包分发或安装期构建。
- **包清单签名（B5）**：对 `manifest.yaml` 原始字节的 SHA-256 做 **Ed25519 detached 签名**（`industry-packs/<id>/manifest.sig.json`，不改 YAML）；`pnpm packs:sign` 签发；信任源为 `industry-packs/trusted-keys.json` / `ORRIX_PACK_TRUSTED_KEYS_JSON` / DB `PackSigningKey`；安装模式 `ORRIX_PACK_SIGNATURE_MODE=off|warn|require`（默认 warn，生产建议 require），安装记录持久化 `signedManifestHash/signature/signingKeyId`。
- **安装幂等（B5）**：安装 POST 支持 `Idempotency-Key`，基于 `IdempotencyKey` 表（24h TTL）实现 replay / request-hash 冲突 / 失败重试；包边界门禁 `check:pack-boundary` 禁止包 src import 底座内部实现。
- **LLM Gateway（B6）**：`ModelProviderConfig` Provider 中立端点注册（DB 配置 + 无配置时回退内置 `selectModel`）；`resolveGatewayCandidates` 按 priority/health 排序，`gatewayComplete` 统一补全并在 provider 失败时回退 + 健康回写；API `/api/llm-gateway/{providers,complete,health}`；默认端点由 `prisma/seed-llm-gateway.ts` 幂等写入（6 个 Provider）。
- **包数据库 client 由宿主创建**：`apps/web/src/lib/server/pack-db-factory.ts` 动态加载包生成产物（`industry-packs/<id>/generated/prisma`）并用宿主依赖构造 Prisma Client，经 `PackRuntimeContext.db` 注入；包目录不携带 `node_modules`，包内不出现 adapter/driver 依赖。
- 包强 schema 建表由宿主 `pack-schema-provisioner` 按 `schemas/migrations/*.sql` 执行（默认 dry-run，`ORRIX_PACK_SCHEMA_PROVISION=1` 开启；生产安装期开启）。
- 现存 6 个外贸 runtimeModules 随包迁移；loader 的 `process.cwd()` 回退扫描必须改为显式 pack 根路径（消除隐式路径依赖）。
- Phase 2：OEM 可执行代码走子进程沙箱（独立进程、受限文件系统、capability 白名单、默认无网络、资源配额）。

### 7.6.1 UI 版式规范

底座内所有页面统一遵循 `docs/orrix/ui-standards.md`：页面骨架 `p-6 max-w-7xl mx-auto space-y-6 pb-12`、`PageHeader` + `PageTransition`、卡片 `bg-card border rounded-lg p-5`；基准页为 `/plugins` 与 `/industry-packs`。禁止整页铺满/自创版式。

### 7.6.3 智慧大脑第三方集成兼容性

Skill / Connector / MCP / 外部插件统一遵循 `docs/orrix/integration-compat.md`：描述符结构校验、超时/重试/熔断（`runIntegrationCall`）、健康快照 `GET /api/integrations/health`、凭据脱敏与写操作审批。第三方失败必须可降级、可观测，不得阻断对话主链路。

### 7.6.2 能力包分类（官方插件 / 行业包）

- **官方插件（official-plugin）**：跨行业通用能力（内容工厂、行业情报中心、情报中心 v2、营销参考模板、电商效能），归入 ORRIX 官方插件系统；manifest 声明 `packType: official-plugin`。
- **行业包（industry-pack）**：绑定具体行业垂直，按 GICS 分类（Sector / Industry Group / vertical）；manifest 声明 `packType: industry-pack` + `gics`。
- 两类包共用 Pack Runtime 与签名/安装/控制台能力；**官方插件只在「插件」页安装管理，行业包只在「行业包」页安装管理，两处不交叉**；侧栏「插件」「行业包」均为单一入口，不做展开子菜单。详见 `docs/orrix/pack-catalog.md`。

### 7.6.4 营销工作室（Marketing Studio）

营销工作室是 ORRIX-OS 底座核心，与「智慧大脑」同级的一级入口，为各行业企业提供主动获客闭环：内容生产 → 分发 → 引流 → 复盘 → 监测。
- 入口：`/growth`；侧栏为与「智慧大脑」同级、位于其下方的一级下拉入口（工作台 / 模板库 / 项目管理 / 发布中心 / 复盘中心 / 流量监测），组件 `SidebarGrowth`。
- 底座负责营销工作台、数据模型与闭环编排；模板/品牌/渠道资源由官方插件与行业包以 `templates/*.yaml` 提供，底座动态发现并镜像到工作区（不硬编码行业模板）。
- 权限：登录用户可访问；写操作按 API RBAC；模板浏览 VIEWER+、模板创建 ADMIN。
- 文档：[docs/orrix/marketing-studio.md](docs/orrix/marketing-studio.md)。
- 数据模型归属：growth/outbound 模型归 content-factory 包（D-B3-03），底座为入口与编排壳层，双形态为过渡态——调和裁决见 [docs/spec/ADR-042-content-factory-dual-form-reconciliation.md](docs/spec/ADR-042-content-factory-dual-form-reconciliation.md)。
### 7.7 权限与资源

- capability 白名单：包只能调用 manifest 声明的 connector/tool。
- Secret 作用域：`own-only`（默认）/ `workspace-allowlist`（需审批）。
- 配额：每个包有调用频率/并发/存储配额；超限降级并告警。
- 插件错误隔离：包内失败不得导致主进程崩溃（loader 捕获 + 熔断）。

### 7.8 兼容矩阵与升级

| 底座版本 | 包声明 | 结果 |
|---|---|---|
| 1.x | compatibleOsVersion 含 1.x | 允许装载 |
| 1.x | 仅 compatibleHermesApi 含 1.x（存量包） | 允许（双读） |
| 1.x | 两者都不含 | 拒绝（`osVersion.incompatible`） |
| 2.x | compatibleOsVersion max < 2.0.0 | 拒绝，提示升级包 |
| 任意 | 签名无效/缺失 | 拒绝（`signature.invalid`） |

### 7.9 Skills 体系（运行期 vs 开发期）

- **运行期 Skill**：`Skill` + `SkillBinding` model + 包内 `skills/` 资产（prompt/SOP/工具绑定）；受 RBAC、审计、automation level 约束。
- **开发期 Skills**：`.claude/skills/*`（23 个目录，含 13 个 `ft-*`）是 AI Coding Agent 的工作方法资产，不参与产品装载、不签名、不面向客户。
- 两者禁止混用目录与命名；文档需明确区分（列入附录 C 文档债务）。

### 7.10 分发与生态（Phase 3）

- Phase 1：官方包 + 企业私有包，均由 OWNER 签名/审批。
- Phase 3：Pack SDK 文档 + 模板仓库对外开放；第三方包走「签名 → 送审 → 灰度 → 上架」流程。

---

## 第八章 安全与治理

### 8.1 认证与授权（Q7 决议）

| 能力 | Phase 1 | Phase 2 |
|---|---|---|
| 邮箱密码（Auth.js） | ✅ 保留 | ✅ |
| API Key（企业系统集成） | ✅ 保留 | ✅ |
| OIDC / SAML SSO | ❌（预留扩展点） | ✅ |
| SCIM 2.0 用户同步 | ❌ | ✅ |
| 租户自定义角色 | ❌（保留 `RoleDefinition` 迁移位） | ✅ |
| 审计导出 | ❌ | ✅ `GET /api/admin/audit/export` |

认证层预留 `AuthProvider` 扩展点（strategy 模式），Phase 2 无破坏性变更。

### 8.2 RBAC 角色

| 角色 | 能力 |
|---|---|
| VIEWER | 只读（看板、运行、审计只读） |
| MEMBER | 发起任务/对话；只能审批自己的动作 |
| ADMIN | 工作区治理、包管理、审批、配置 |
| OWNER（Workspace Owner） | 包签名/安装最终批准、破坏性变更确认 |

高危动作（L3/L4、外写、包升级、密钥变更）必须 ADMIN+ 且走审批检查点。

### 8.3 审计与保留

- 二阶段审计：`pending → success / failed`；写失败按域语义处理（Harness 外写 fail-closed）。
- 顶层关联键：`workspaceId / workflowRunId / traceId / taskId`。
- 审计动作覆盖：workflow.generate、task.dispatch/cancel、model.route、connector.execute（写）、proposal.*、industry.pack.*、automation.level.change（AGENTS §8.1）。
- 审计日志禁止物理删除；归档导出需审批。

### 8.4 审批防线

沿用 L1-L4 × risk 矩阵（README / AGENTS §5.2）：

| risk \ level | L1 | L2 | L3 | L4 |
|---|---|---|---|---|
| low | ✅ | ✅ | ✅ | ⚠️ confirm |
| medium | ✅ | ⚠️ | 🔒 approval | 🚫 |
| high | ⚠️ | 🔒 | 🚫 | 🚫 |
| critical | 🔒 | 🚫 | 🚫 | 🚫 |

审批检查点必须回查「approved + 有效期内 + 操作参数未变」，防止时间漂移与租约绕过。

### 8.5 机密与数据保护

- 所有凭证走 `Secret` 表 + `apiKeyRef`；禁止明文入库、禁止写入日志。
- 对话输出机密防护（AGENTS §6.7）原文继承；流式输出逐 delta 校验。
- 治理文档 / System Prompt / AGENTS 内容禁止进入对话检索与 RAG（防注入）。
- 知识库内容与系统指令严格隔离（ADR-039）；租户 ACL 在检索前后一致执行（ADR-038）。

### 8.6 供应链安全

- CI 必绿：`gitleaks`（凭据扫描）、`pnpm audit --audit-level=high`、依赖版本 SHA 锁定（Action 与镜像同规则）。
- 包：Ed25519 签名 + 依赖白名单 + SBOM（Phase 2）。
- 禁止 skip / ignore / eslint-disable 隐藏门禁（AGENTS §10.1）。

### 8.7 租户隔离与越权防护

- 所有查询强制 `workspaceId`；CI 包含跨租户越权测试（boundary/cross-tenant）。
- 包数据表强制 `workspaceId` 列；禁止跨租户共享包表。
- 运行时租约与能力绑定按 workspace 隔离。

### 8.8 治理宪法继承映射

| 原章程 | 处置 |
|---|---|
| §1/§2 三域架构与所有权 | 改写为四层/五层（1.4）；「插件不侵蚀内核」原文保留 |
| §3 运行时契约（TaskEnvelope/ExecutionEvent/幂等/审批引擎） | **原文保留**；`CONTRACT_VERSION` 本期不动 |
| §3.5 补充约定（四层日志链、二阶段审计、枚举强契约） | 原文保留 |
| §4 Harness 生命周期（提案/审批/灰度/回滚） | 原文保留 |
| §6.1-6.2 RBAC 与审计必备 | 原文保留 |
| §6.5/§6.6 审批防线 + 租约回校验 | 原文保留 |
| §6.7 对话输出机密防护 | 原文保留 |
| §12 UIRR 上游接口优先审查 | 改写：上游仅剩 hermes-agent 🟢；OpenClaw 契约锁定（接管前仍按 🟡 处理） |
| §13 蓝绿部署硬约束 | Phase 1-2 无现网部署；「先读后动、逐版本批准」元规则保留 |
| §14 AI 输出格式 | 继续约束 Hermes 用户文本；SPEC/工程文档不受其格式限制 |

### 8.9 安全事件响应

- 事件分级 P0-P2；P0（凭据泄露/越权/外写误发）立即冻结相关能力 + 通知 OWNER + 复盘。
- 凭据泄露：轮换 → 吊销 → 历史扫描 → 审计。
- 供应链漏洞：`pnpm audit` 阻断 + 版本升级 PR + 影响面评估。

---

## 第九章 分阶段里程碑（Phase 1-3）

### 9.1 总览

| Phase | 目标 | 退出标准 |
|---|---|---|
| **Phase 1 底座孵化** | 裸底座可独立启动；三个官方包 + 一个示例包可签名装载；零生产影响 | 全部门禁绿 + 插件回归闭环 + 零生产 diff |
| **Phase 2 企业能力** | SSO/SCIM、执行核自持、包迁移自动化、多实例、计量计费 | 企业采购 POC 通过 |
| **Phase 3 SaaS 与生态** | 独立 repo 上游化、多租户 SaaS、Pack SDK 开放 | 首个 SaaS 租户 + 首个第三方包 |

### 9.2 Phase 1（分支孵化期，对应 B1-B10）

| # | 里程碑 | 验收标准 |
|---|---|---|
| 1.1 | `orrix-os` 分支与 worktree 基线（`c3df63ab`） | 分支存在；`main`/`V3.00.24.20-Beta` 零 diff；CI 在分支可跑 |
| 1.2 | 边界矩阵落地 + 行业代码/资产迁出 | `grep "foreign-trade\|inquiry\|quotation"` 底座生产代码为 0（包目录/测试除外）；`check:industry-agnostic` 绿 |
| 1.3 | Schema 拆分 + 全新 `0001_orrix_os_init` + 6 个新 model | 空库 `migrate deploy` 成功；140 底座 model 可生成；`prisma migrate status` 无 drift |
| 1.4 | 契约层：`OS_API_VERSION=1.0.0` + `compatibleOsVersion` 双读 + 错误契约 + Idempotency | 契约单测全绿；存量包可装载；错误码覆盖 |
| 1.5 | 插件运行时：验签/安装/升级/卸载/健康/审计 | 正常 + 篡改 + 版本不兼容 + 建表失败四条路径测试通过 |
| 1.6 | 裸底座开箱：控制台 + 通用对话 + 包管理 + 审计 | 空库启动，无行业包可用；`GET /api/version` 返回 OS 版本 |
| 1.7 | LLM Gateway：Provider 矩阵 + 降级链 + 用量计量 | DeepSeek/Anthropic/Ollama 三条链路联调；全挂→db-fallback→结构化错误 |
| 1.8 | 品牌中性化 + 治理宪法重写 + 文档债务修正 | UI 无 HermesClaw 文案；AGENTS/README 映射评审通过（附录 C 清零） |
| 1.9 | 官方包拆分：foreign-trade / content-factory / industry-intelligence + 签名 | 三个包各自 manifest 过验签并可装载 |
| 1.10 | **插件回归验收**：裸底座 → 安装 foreign-trade → 询盘/报价/工作流闭环 | 即插即用样板成立；DoD 全绿；零生产影响复核 |
| 1.11 | 底座双线同步机制落地（Base Sync 脚本 + 同步日志） | 生产热修 → `orrix-os` → 生产回迁演练一次通过；同步记录可审计 |

### 9.3 Phase 2（企业能力）

| # | 里程碑 | 验收标准 |
|---|---|---|
| 2.1 | SSO OIDC（优先）→ SAML + SCIM + 审计导出 + 租户自定义角色 | 企业 IdP 登录闭环；审计导出可用 |
| 2.2 | 执行核树内接管（OpenClaw self-built） | 执行域零上游镜像依赖；血统清单更新 + HEP 记录 |
| 2.3 | 包强 schema 迁移自动化 | 安装即受控建表/升级/回滚；人工模板流程废止 |
| 2.4 | 计量计费强化（seat/action）+ `LicenseEntitlement` | 账单可生成；授权到期行为可验证 |
| 2.5 | 多实例高可用（无状态 Web + 调度租约 + Outbox 消费者） | 双实例故障切换测试通过 |
| 2.6 | 合规包（审计保留/数据驻留/等保/SOC2 材料） | 客户采购问卷可回答 |

### 9.4 Phase 3（SaaS 与生态）

| # | 里程碑 | 验收标准 |
|---|---|---|
| 3.1 | 独立 repo 升格：ORRIX OS 上游；HermesClaw 转外贸发行版 | 双仓引用关系建立；孵化期结束 |
| 3.2 | 多租户 SaaS 形态（隔离策略配置化 + 压测） | 租户隔离压测通过 |
| 3.3 | Pack SDK 文档 + 模板仓库对外 | 第三方可开发并签名送审 |
| 3.4 | 定价/支付渠道 + 生态运营 | 首个付费租户 |

### 9.5 验收门禁

| 门禁 | 内容 |
|---|---|
| **G1** | SPEC v1.0 经 OWNER 批准 |
| **G2** | 剥离执行启动批准（逐批次） |
| **G3** | 每个批次 DoD 全绿（typecheck/lint/test/build/边界脚本/相关 e2e） |
| **G4** | GitHub 推送批准（远端 `orrix-os` 分支 + Draft PR，不合并） |
| **G5** | Phase 1 总验收（插件回归 + 零生产影响 + 文档评审） |

### 9.6 测试策略

| 层 | 范围 | 门禁 |
|---|---|---|
| 契约单测 | event-contracts 全部 schema + 版本兼容 | 必绿 |
| 服务单测 | kernel/sdk/adapter/runtime-pool | 必绿 |
| 迁移测试 | 空库 fresh migrate + G1 smoke | 必绿 |
| e2e | 裸底座启动 → 装包 → 任务闭环 → 审批/回滚 | 必绿 |
| 安全 | 签名篡改、越权、机密泄漏、注入 | 必绿 |
| 混沌（Phase 2） | 进程崩溃、心跳丢失、租约到期、投递失败 | 纳入 |

### 9.7 工作量与关键路径

| 批次 | 规模 | 关键路径 |
|---|---|---|
| B1 分支/骨架 | S | 否 |
| B2 契约冻结 | M | 是（B3 依赖） |
| B3 应用层瘦身 + 包迁出 | L | 是 |
| B4 Schema 拆分 + baseline | L | 是（B5 依赖） |
| B5 插件运行时 | M | 是 |
| B6 LLM Gateway | M | 否 |
| B7 品牌/文档 | S | 否 |
| B8 官方包签名 | M | 是（B10 依赖） |
| B9 全量验证 | M | 是 |
| B10 验收 + GitHub 封装 | S | 是 |

---

## 第十章 剥离执行方案（orrix-os 分支）

### 10.1 基线与分支

- 基线：`origin/V3.00.24.20-Beta` @ `c3df63ab`（现网发布线；用户已确认）。
- 分支：`orrix-os`（全小写，git 友好；已确认）。
- 隔离：`git worktree add ../HermesClaw-v3-orrix-os -b orrix-os c3df63ab`，不在当前工作树切分支（当前工作树有 2 个未推送提交 + 15 个未跟踪文件）。
- 远端：仅推送 `orrix-os` 分支；`main` / `V3.00.24.20-Beta` 零提交、零 diff。

### 10.2 执行批次（每批独立验收）

| 批次 | 范围 | 产出 | 门禁 |
|---|---|---|---|
| **B1** | 分支 + worktree + SPEC 提交 + 基线 tag | `orrix-os` 分支、`spec-v1.0` tag | 零 diff 复核 |
| **B2** | 契约冻结：`OS_API_VERSION`、`compatibleOsVersion` 双读、错误码、幂等/outbox schema | event-contracts 变更 + 单测 | 契约单测 + 兼容测试 |
| **B3** | 应用层瘦身：外贸/内容工厂/情报中心迁出 + marketing 留原仓 + 路由清理 | 瘦身 apps/web + 包目录 | typecheck/build/边界脚本 |
| **B4** | Schema 拆分 + 全新 `0001` + 6 新 model + 包数据规则 | schema.prisma + migration | fresh PG migrate + G1 |
| **B5** | 插件运行时：验签/安装/升级/卸载/健康/审计 | sdk + API + UI（最小） | 四条失败路径测试 |
| **B6** | LLM Gateway + Provider 配置 + 降级链 | API + 配置台 + 计量 | 三条链路联调 + 降级单测 |
| **B7** | 品牌中性化 + AGENTS/README 重写 + 文档债务修正 | 文档 + UI 文案 | 品牌检查 + 文档评审 |
| **B8** | 官方包拆分与签名（foreign-trade / content-factory / industry-intelligence / office-starter） | 4 个签名包 | 装载测试 |
| **B9** | 全量验证：单测 + e2e + 安全 + 迁移 + 性能基线 | 验证报告 | DoD 全绿 |
| **B10** | GitHub 封装：推送分支 + Draft PR + 分支保护建议 | 远端分支 + PR | G4 批准 |

### 10.3 零生产影响五条红线

1. 不修改 `main` / `V3.00.24.20-Beta` / release 分支；不做 merge/rebase 到这些分支。
2. 不执行任何 deploy / 蓝绿 / 切流脚本；不触碰生产机与 `os.acadai.cn`。
3. 不连接生产数据库；迁移只在本地/CI 空库验证。
4. 不复制 `.env*`、`dev.db`、`.openclaw-state`、部署脚本中的生产凭据到新分支。
5. 不推送除 `orrix-os` 外的任何远端分支；不启用会触发部署的 CI/Webhook。

### 10.4 回滚与中止

- 每批次以独立 commit 提交，可单独 revert。
- 发现方向错误：停止后续批次，回退到上一个验收点；SPEC 变更走 v0.3 修订。
- 分支可随时删除重建（未合并且未部署）。

### 10.5 冲突与写者约定

- 同一时间只允许一个写者（人或 AI）修改 `orrix-os` 分支。
- 当前工作树出现外部写入的 `SPEC.md`，已备份为候选输入；后续以 `SPEC.md`（OWNER 批准版）为唯一真源。
- 并行任务通过 worktree 隔离，禁止两个任务共享同一工作树。

### 10.6 GitHub 交付

- 推送 `orrix-os` 分支到 `fenychin/hermesclaw-platform`（或 OWNER 指定的新仓库），创建 **Draft PR** 指向 `orrix-os` 自身或独立 PR（不合并 main）。
- 建议启用分支保护：禁 force push、禁直接 push、必需 CI 全绿、必需 review。
- 本机无 `gh` CLI；推送前需 OWNER 确认凭据与网络权限。

### 10.7 双线同步流程（Base Sync）

| 场景 | 动作 | 门禁 |
|---|---|---|
| 生产发布线出现底座热修 | 合并 / cherry-pick 进 `orrix-os`，写入 `docs/spec/base-sync-log.md` | 5 个工作日内；全量门禁 |
| `orrix-os` 完成底座批次（B2-B8） | 回迁生产发布线（下一 release 窗口），逐 SHA 管理员批准 | G3 + G4 |
| 同步冲突 | 以生产修复语义为基准，`orrix-os` 侧补齐测试 | 双线测试绿 |
| 新定制项目 | OWNER 批准后锁定 `baseVersion`，安全修复必须回补 | 项目 manifest + 季度评估 |

> 当前状态（B2）：`orrix-os` 的契约变更尚未回迁生产；回迁动作在 B8 之后、G4 推送前由 OWNER 批准执行。

---

## 第十一章 风险与开放问题

### 11.1 风险登记册

| # | 风险 | 概率 | 影响 | 对策 |
|---|---|---|---|---|
| R1 | 剥离范围失控（81 万行应用层） | 高 | 高 | 边界矩阵冻结 + 目录级迁移 + 禁止顺手重构 |
| R2 | 隐式耦合断裂（656 处包引用、SDK cwd 扫描、DEFAULT_PACK_ID） | 高 | 高 | B2/B3 前置解耦；依赖图 + 编译驱动 |
| R3 | 迁移历史重写导致 drift | 中 | 高 | 全新 0001 + 空库验证 + 禁止对生产 apply |
| R4 | 双产品线漂移（底座 ↔ 发行版） | 中 | 中 | 契约版本 + 发行版 manifest + 发布节奏 |
| R5 | 插件安全（未签名/越权/供应链） | 中 | 高 | 强制签名 + 沙箱 + 白名单 + 审计 |
| R6 | 审计 fail-open 遗留（N1-F1） | 中 | 中 | Phase 1 复审 + 高危路径 fail-closed |
| R7 | 品牌/域名遗留（noreply@hermesclaw.ai、外部链接） | 中 | 低 | 附录 C 债务清单 + 人工审批点 F |
| R8 | 并行写者冲突 | 中 | 中 | 单写者 + worktree 隔离 |
| R9 | 官方包拆分工作量被低估（内容工厂 22k 行） | 中 | 高 | 按包分批验收，必要时延后 content-factory 上线 |
| R10 | Phase 1 单实例无法满足客户高可用要求 | 低 | 中 | 明确 Phase 1 边界；HA 放 Phase 2 |
| R11 | 底座双线漂移（生产与 ORRIX OS 各自升级） | 中 | 高 | 单底座主干策略（2.6）+ 同步日志 + 回迁门禁 |

### 11.2 开放问题（不阻塞 SPEC 批准，Phase 1 内裁定）

1. `content-factory` 与 outbound 拆一包还是两包（默认一包两模块）。
2. Ed25519 私钥长期管理方式（Phase 1 OWNER 离线；Phase 2 KMS）。
3. 支付渠道与定价模型（Phase 2.4 前另议）。
4. 多租户隔离策略最终选择（Phase 3 压测后定）。
5. `@orrix/agent-os` 是否/何时真实发布 npm（Phase 2 评估）。
6. 离线/内网（air-gap）模式是否 Phase 1 必须（默认 Phase 2；Phase 1 支持本地 Ollama 但不禁外部网络）。
7. `office-starter` 示例包的最小内容边界。
8. 第三方插件生态开放程度与审核流程（Phase 3）。
9. 品牌域名与邮件 FROM 切换窗口（需 DNS/SPF/DKIM 配合）。

### 11.3 假设登记表

| # | 假设 | 依据 | 需确认 |
|---|---|---|---|
| A1 | Phase 1 单租户单实例私有化 | Q3 建议默认 | OWNER |
| A2 | Phase 1 不接管 OpenClaw，仅契约锁定 | Q6 建议默认 | OWNER |
| A3 | 底座包含浏览器/计费/知识库/IM 通用能力，裸底座允许无行业包运行 | Q1/Q7 建议默认 | OWNER |
| A4 | Phase 1 真实联调 3 条 LLM 链路：DeepSeek / Anthropic / Ollama | Q7 建议默认 + 现网偏好 | OWNER 可调整 |
| A5 | Phase 1 不做 SOC2/等保认证，只做技术基础 | Q7 建议默认 | OWNER |
| A6 | Phase 1 不允许第三方可执行代码 | Q5 建议默认 | OWNER |
| A7 | 审计日志永久保留（可归档）；其他运行日志 180 天 | AGENTS 审计红线 + 运营假设 | OWNER |
| A8 | Phase 1 退出即 v1.0.0（OS_API_VERSION 1.0.0） | 版本策略 | OWNER |

---

## 附录 A：反向采访 8 问 8 答（2026-10-21，OWNER 逐项确认）

| # | 议题 | 决议 |
|---|---|---|
| Q1 | 产品关系与底座边界 | **A 双产品线**；外贸/内容工厂/情报中心→官方包；浏览器舰队/计费/知识面/IM→底座；营销官网留原仓 |
| Q2 | 数据模型与插件持久化 | **全新 `0001` baseline** + **C 混合持久化**（核心强 schema + 长尾 JSONB）+ **行级 workspaceId 隔离**（Phase 3 再评估独立 schema） |
| Q3 | 部署形态与状态同步 | **形态无关**；Phase 1 单租户单实例 + outbox + SSE 断线补偿；多实例/多租户 Phase 2 |
| Q4 | 失败语义 | **A 底线**（至少一次 + 幂等 + 人工升级）+ 外写强制回执 + DLQ + LLM db-fallback + 包升级自动回滚 |
| Q5 | 插件治理与安全 | Phase 1 声明式 + 官方签名 + OWNER 审批；企业代码走 OEM 子进程沙箱 + capability 白名单；第三方 Phase 3 |
| Q6 | 升级兼容与上游血统 | Pack API semver + N-1；本期 OpenClaw 契约锁定不接管（Phase 2 接管）；hermes-agent v0.21.0 选点冻结保留；**`compatibleOsVersion` 新写 + `compatibleHermesApi` 双读，外部 API 路径不动，破坏性更名 Phase 2 单独审批** |
| Q7 | 开箱与身份合规 | 裸底座 = 控制台 + 对话 + 审计 + 插件运行时 + 通用能力；Provider 全兼容、真实联调 3 条；Phase 1 认证现状 + 扩展点，SSO/SCIM/审计导出 Phase 2 |
| Q8 | 仓库拓扑与零生产影响 | 同仓 `orrix-os` 分支孵化（后续升格独立 repo）；基线 `origin/V3.00.24.20-Beta` + worktree；Draft PR 禁合并；不部署 |
| Q9（追加，2026-10-21） | 底座升级一致性 | **单底座主干**：ORRIX OS 与生产环境底座同源同步升级，禁止两线独立升级；仅 OWNER 明确要求的新定制项目可锁定底座版本，且安全修复必须回补（见 2.6 / 10.7） |

**流程确认**：原 `SPEC.md` 来自另一路 AI，作为候选输入保留于 `docs/spec/SPEC-v1.0.0-draft.from-other-AI.md`；本文件为 v0.2 优化版，diff 见 `docs/spec/SPEC-v0.2.diff`。

---

## 附录 B：实测证据基线（2026-10-21 审计）

| 项 | 实测 |
|---|---|
| `packages/agent-os/src` | 292 文件 / 57,465 行（生产 36,268 + 测试 21,197）；event-contracts 108/24,367、kernel 66/15,000、adapter 67/14,773、runtime-pool 13/4,936、sdk 17/3,383 |
| `@orrix/agent-os` 被 apps/web 引用 | 656 处 / 515 文件（event-contracts 527、kernel 41、adapter 36、sdk 30、runtime-pool 11 等） |
| `apps/web/src/app` | 888 文件 / 136,582 行；536 个 `route.ts`、104 个 `page.tsx`；`/api` 81 个一级组 |
| `apps/web/src/lib/server` | 780 文件 / 219,192 行（生产 627 / 174,348） |
| Prisma | 181 model / 8 enum；底座 140、行业 41（外贸 9、情报 1、内容工厂+营销 31） |
| 行业包 | 4 个：foreign-trade 153 文件/11,031 行；industry-intelligence-v2 30/1,456；marketing-reference 472/709,881；ecommerce-performance 7/270 |
| 行业路由 | 86 个 / 105 文件 / 5,462 行 |
| 开发期 Skills | `.claude/skills` 23 个目录（13 个 `ft-*`） |
| 硬耦合 | `DEFAULT_PACK_ID="foreign-trade"` 6 个生产调用点；SDK `process.cwd()` 扫描 `industry-packs` 3 处；Intel SSE 107 处 |
| Git | 发布线 `origin/V3.00.24.20-Beta` @ `c3df63ab`；本地 HEAD 领先 2 个部署脚本提交、15 个未跟踪文件；无 CODEOWNERS/分支保护文件 |
| CI | 9 个 job：domain-boundary、typecheck、lint、build、test、G1/G2、内容工厂 e2e、gitleaks、pnpm audit |

---

## 附录 C：文档债务更正清单（剥离期一并修正）

| # | 债务 | 位置 | 修正 |
|---|---|---|---|
| 1 | README 骨架仍在写旧四包（hermes-kernel 等） | README.md:172-185 | 改为 `@orrix/agent-os` 五入口 + 现状结构 |
| 2 | CODE_WIKI / docs/code-wiki 旧包名与旧数字（476 路由/94 页面/162 model/2 包） | CODE_WIKI.md、docs/code-wiki/ | 统一为实测（536/104/181/4）并标注口径 |
| 3 | CLAUDE.md §3.3 仍写拆分完成态旧包 | CLAUDE.md:117-134 | 更新为伞包现状 |
| 4 | prd2.0 父文档版本错误（PRD v1.2/AGENTS v3.0.0） | prd2.0.md:5 | 注明历史文档并链接现行版本 |
| 5 | prd.md 两个「15.」章 | prd.md:466,495 | 重编号 |
| 6 | ADR-001 无独立文件 | docs/decisions/ | 补档或注明归档位置 |
| 7 | 域名词不一致（os.acadai.cn vs orrix.ai） | docs/legal、验收报告 | 明确对外域名与内网域 |
| 8 | 开发期 Skills 与运行期 Skill 混述 | docs/code-wiki、.claude/skills | 新增术语区分（7.9） |
| 9 | `compatibleHermesApi` 与 `compatibleOsVersion` 口径未定 | 品牌报告/契约文档 | 按 5.3 双读策略更新 |

---

## 附录 D：与 V1.0.0-draft 的差异要点

完整 diff 见 `docs/spec/SPEC-v0.2.diff`。要点：

1. **新增**：第〇章变更摘要、1.2 双产品线、2.3 扩展信任模型、2.4 发行版、2.5 决策树、3.6 技术栈、3.7 NFR、4.2 底座 140 model 清单、4.7 ER 图、5.4 API 域矩阵、5.7 错误码、5.8 幂等、第六章、第七章 7.6-7.9、第八章、9.6 测试策略、9.7 工作量、第十章、第十一章、附录 B/C/D。
2. **修正**：`CONTRACT_VERSION → 2.0` 与 `compatibleHermesApi → compatibleOsVersion` 直接更名改为「外部契约不动 + 双读 + Phase 2 审批点 F」；model 数量由草稿口径（4+~35 移出 / ~142 保留）改为实测（41 移出 / 140 保留）；补充可靠性三 model。
3. **保留**：草案的模块归属结论（Q1）、混合持久化（Q2）、形态无关（Q3）、签名治理（Q4）、分支孵化（Q5）、Provider 中立（Q6）、认证分期（Q7）、闭源（Q8）均保留。
4. **未采纳**：草案「Stage 3/4」命名统一为 Phase/B 批次；草案「Phase 1 八项」细化为十项 + DoD。

---

## 附录 E：术语表

| 术语 | 含义 |
|---|---|
| ORRIX OS | 通用 AI 数字员工操作系统底座（本规格书对象） |
| ORRIX Core | 控制面（内核 + 应用层），内部标识 Hermes |
| ORRIX Edge | 执行面，内部标识 OpenClaw |
| ORRIX Pack | 插件层（行业包 / 企业包） |
| Distribution | 发行版 = 底座版本锁定 + 签名包组合 + 品牌配置 |
| Pack | 资产包（声明式），可装卸、可签名、可升级 |
| Plugin | 可执行扩展（Phase 2 起，沙箱运行） |
| Skill（运行期） | 包内声明式能力（prompt/DAG/工具绑定） |
| Capability | 可被稀疏激活的能力对象，版本化注册与晋升 |
| Harness | 策略/工作流/记忆/连接器策略/评估规则的可演进运行时配置 |
| Outbox | 事务性外发记录，保证「业务写入 + 副作用投递」一致 |
| db-fallback | LLM/依赖全部不可用时的只读降级模式，显式标记 |

---

**批准记录**

| 角色 | 动作 | 日期 |
|---|---|---|
| Workspace OWNER | **批准 G1（SPEC v0.2.0）并授权 G2（进入剥离执行）** | 2026-10-21 |
| AI Coding Agent | 起草 v0.2（候选输入 v1.0.0-draft） | 2026-10-21 |



