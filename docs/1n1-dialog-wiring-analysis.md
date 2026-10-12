# 1+N+1 蓝图 × 对话框接线分析

- **性质**：只读分析文档（不修改任何代码）
- **日期**：2026-08-21
- **背景**：DeepSeek 恢复后，用户观察到 MiniMax 可用但「思考时间长」，并提出疑问：1+N+1 蓝图本应提升整体对话质量，为何没有贯彻到对话框内。本文回答「为什么没有接线」并给出「如何接线」的方案、权衡与分阶段路径。
- **结论先行**：1+N+1 蓝图当前**只落地在任务/案例执行域**，对话域唯一可能的承接者（`/api/conversations/respond` Answer Runtime）处于「建了一半 + 门禁全关 + 不支持 MiniMax」状态，因此对话框实际走的是 legacy 直答链路。蓝图未失效，而是**尚未接线**。

---

## 1. 版本记录

| 版本 | 日期 | 变更说明 |
|---|---|---|
| v0.1-draft | 2026-08-21 | 初稿：现状盘点 + 缺口清单 + 接线方案 + 权衡 + 分阶段路径。仅分析，未改代码。 |
| v0.2-draft | 2026-08-21 | 追加用户委托的审查结论：§9 对 v0.1 的批判性复核（4 个盲点）；§10 场景价值判定；§11 专业建议（双速架构 + 质量上界 + SLO）；§12 修订执行计划（P0 度量基线前置）。仅分析，未改代码。 |
| v0.3-draft | 2026-08-21 | 追加附录 A：MOE 稀疏蓝图的分层模型编排矩阵（MoE 类比校准、前1/N/后1 三层模型搭配、技能 profile 适配机制、per-role 配置演进、速度/质量稳态机制、落地对照表）。仅分析，未改代码。 |
| v0.4-draft | 2026-08-21 | 执行阶段落地记录：P0 度量基线（chat 埋点 + KB 盘点脚本 + 基线方案）；A MiniMax 执行器修复（callMiniMaxJson + executeLlmCall 三路分支）；B 双速路由骨架（dual-speed-router + 深度模式 UI 开关）；C 慢道接线（slow-lane-pipeline + 知识检索 + 证据注入）；D 三源融合（evidence-fusion + 冲突检测 + 标注）；E 评估门禁 + 放量（eval-gate + golden-questions + L2 环境变量）。全部代码已落地。 |

---

## 2. 现状盘点：两个域的语义差异

### 2.1 蓝图域（N3 HarnessPlan + N4 CaseRuntime + Knowledge Evidence Plane）

- **N3 HarnessPlan**（[docs/n3/harness-plan-design.md](../docs/n3/harness-plan-design.md)）＝**任务级最小执行计划**，绑定单个 `taskId`，节点四类：`CAPABILITY`（能力/检索）、`VALIDATOR`（收敛）、`APPROVAL_GATE`（审批）、`ACTION`（外部动作）。含授权（planHash/预算/有效期）、收敛（schema/evidence/conflict/policy）、回执验证。
- **N4 CaseRuntime**（[docs/n4/case-runtime-design.md](../docs/n4/case-runtime-design.md)）＝长周期 Case 状态机（DRAFT→ACTIVE→…→COMPLETED/FAILED）+ Epoch 边界 Checkpoint。
- **Knowledge Evidence Plane**（[docs/orrix-knowledge-evidence-plane-ultimate-plan.md](../docs/orrix-knowledge-evidence-plane-ultimate-plan.md)）＝「资产→派生物→索引→证据→Hermes 决策→OpenClaw 执行→回执」的可审计链，检索结果**永远是不可信输入**。
- **唯一桥接点已存在**：[harness-bridge.ts](apps/web/src/lib/server/knowledge/harness-bridge.ts) 的 `executeKnowledgeRetrieval` 把知识检索编译成 **CAPABILITY 节点**，产出的 `evidenceRefs: knowledge:<receiptId>` 进入 **VALIDATOR 节点的 evidence 收敛（D2）**，形成「检索证据 → Hermes 决策」前向链路。这正是不折不扣的 **1（任务/计划）+ N（知识检索能力）+ 1（证据收敛）**。

关键点：**这套机制的原子单位是「任务 + 证据 + 授权 + 审批 + 回执」，为可追责的 AI 行动设计**，不是为「一句话问答」的低延迟渲染设计。

### 2.2 对话域（两条路径）

| 路径 | 路由 | 现状 |
|---|---|---|
| Legacy 直答 | `/api/chat` → [chat-handler.ts](packages/hermes-kernel/src/handlers/chat-handler.ts) | 单次模型调用 + 浏览器工具循环，刻意不做计划/授权/收敛，换取首 token 速度。**当前对话框实际走的路径**。 |
| Answer Runtime | `/api/conversations/respond` → [conversation-orchestrator.ts](apps/web/src/lib/server/conversation-orchestrator.ts) | 结构化回答通道，但见 §3 缺口，实际**未启用**。 |

Answer Runtime 当前行为（[conversation-orchestrator.ts](apps/web/src/lib/server/conversation-orchestrator.ts#L139-L158)）：
- 规则型意图分类：`task > code_review > workspace_analysis > research > analysis > chat`；`ALLOWED_INTENTS = {chat, analysis, task}`，其余意图返回「需受控工作流」阻断回答。
- 回答模式：`brief / standard / deep`（规则判定）。
- 治理：`automationLevel=L1, riskLevel=low`，**不设 taskId / workflowRunId**。
- 生成：单次 LLM 调用 → schema 校验 → AnswerViewModel。

### 2.3 缺口清单（为什么没贯彻）

| 编号 | 缺口 | 证据 | 影响 |
|---|---|---|---|
| G1 | Answer Runtime **未走计划机制**：orchestrator 内无任何 `harness / knowledge / CAPABILITY / converge` 引用 | grep 验证 | 即使打开 respond，也只是「规则意图 → 单次 LLM」，不是 1+N+1 |
| G2 | 知识检索 CAPABILITY 桥接（`executeKnowledgeRetrieval`）**只服务 case/task 域**，未接入对话 answer 流 | [harness-bridge.ts](apps/web/src/lib/server/knowledge/harness-bridge.ts) 的调用方均在 harness-plan/case-runtime | 对话没有「取证」环节，全凭模型记忆 |
| G3 | **门禁全关**：`CONVERSATION_ANSWER_RUNTIME_V1`（服务端，关闭时 respond 返回 503）与 `NEXT_PUBLIC_CONVERSATION_ANSWER_RUNTIME_V1`（客户端，[answer-runtime-gate.ts](apps/web/src/lib/answer-runtime-gate.ts)）在所有 env / docker-compose 均未设置 | grep 验证 | 前端永远走 legacy useChat |
| G4 | LLM 执行器**不支持 MiniMax**：[executeLlmCall](apps/web/src/lib/server/answer-composition-service.ts#L529-L545) 只分 `anthropic → callAnthropicStructured` 与默认 `else → callDeepSeekJson` 两路 | grep 验证 | 选 MiniMax 会落进 else 分支去调 DeepSeek——**这正是「选 MiniMax 一直思考」历史 bug 的根因**（respond 通道 → DeepSeek 401 → 卡死） |
| G5 | 流式阶段无进度反馈：前端 [conversation-area.tsx](apps/web/src/components/pages/new/conversation-area.tsx) 在 `streamingContent` 为空时只显示「正在思考」spinner，`streamingReasoning` 要等正文出现才渲染 | 代码确认 | 推理模型的整段思维链期间，用户看不到任何进展 → 感知「思考很久」 |

---

## 3. 接线目标态

将知识证据平面以「认知型节点」形式接入对话 answer 流，这正是知识证据平面 Phase 1 的既定方向：**「Knowledge Query 以 N3 Harness 中的认知型节点运行」**（[ultimate-plan §九 Phase 1](../docs/orrix-knowledge-evidence-plane-ultimate-plan.md#L391)）。

### 3.1 意图分流（对话入口）

```
用户提问
  ├─ 闲聊 / 即时型  → 直答（现有 composeAnswer 单次生成，低延迟）
  └─ 知识 / 事实型  → 1+N+1 认知链：
       compile mini-Plan（1）
         → CAPABILITY[知识检索]（N，可并行，复用 executeKnowledgeRetrieval）
         → VALIDATOR[证据收敛]（确定性，禁止 LLM 裁决）
         → 最终合成 LLM 调用（1，证据注入系统提示）
```

分流判定建议：在现有 `classifyConversationIntent` 之上叠加**知识增强开关**（如：命中企业知识域关键词 / 显式要求引用 / 可选 toggle），而非替换现有意图分类，避免破坏 `ALLOWED_INTENTS` 语义。

### 3.2 认知节点映射（复用而非自研）

| 1+N+1 环节 | 复用对象 | 说明 |
|---|---|---|
| 计划编译 | N3 `compileHarnessPlan`（或对话域轻量子集） | 只构造「知识检索 + 收敛 + 合成」三件套，**不引入 APPROVAL_GATE / ACTION**（对话域只读） |
| 证据获取（N） | [harness-bridge.ts](apps/web/src/lib/server/knowledge/harness-bridge.ts) `executeKnowledgeRetrieval` | `KnowledgeAnswerWithEvidence → HarnessNodeResultV1`，`evidenceRefs` 引用 `knowledge:<receiptId>`；可并行执行多个查询 |
| 证据收敛（1） | N3 `converge` 的 evidence 收敛（D2） | 确定性代码，`grounded / insufficient_evidence / access_denied / approval_required / service_degraded` 逐类处置 |
| 最终合成 | 现有 `composeAnswer` + 证据注入 | 证据仅作上下文，`answerStatus !== grounded` 时**降级直答，禁止编造引用** |

### 3.3 流式阶段透传

复用 Answer Runtime 既有的流式 phase 契约（[use-answer-runtime-stream.ts](apps/web/src/hooks/use-answer-runtime-stream.ts#L68-L73)）：

```
planning  → composing → completed / partial / failed / cancelled
（取证/N 节点）  （合成流式）
```

前端改动点（G5 修复）：`planning` 阶段渲染「取证中：已检索 N 条证据 / 命中 M 条」进度；合成阶段把 `reasoning` 帧实时渲染 ThinkingBlock，而不是只显示 spinner。

### 3.4 模型执行器扩展（G4 修复）

`executeLlmCall` 增加 `minimax` 分支（MiniMax-M3 结构化 JSON 输出），否则「选 MiniMax → 落 deepseek」的隐性错误路由继续存在。

### 3.5 门禁策略（G3 修复）

- 服务端 `CONVERSATION_ANSWER_RUNTIME_V1=true`：启用 respond 通道（legacy `/api/chat` 保留作兜底）。
- 客户端 `NEXT_PUBLIC_CONVERSATION_ANSWER_RUNTIME_V1=true`：前端切到新流式卡。
- 两步分离，先服务端验证、再客户端放量，任一时刻可关回 legacy。

---

## 4. 权衡：延迟预算（必须正视）

真正的 1+N+1（编译 → N 节点检索 → 收敛 → 合成）引入**多轮 LLM/检索调用**，首 token 明显慢于直答——这正是用户已感知到的「思考变长」。因此接线必须带预算控制：

| 预算项 | 建议上限 | 目的 |
|---|---|---|
| 并行检索节点数 N | ≤ 3 | 控制总取证延迟 |
| 单节点超时 | 继承能力 `runtime.timeoutMs`，合成前统一 `Promise.race` | 防单点拖死 |
| 合成调用 | 走现有 maxTokens / 30s 超时 | 复用现有保护 |
| 降级条件 | 任一检索失败 / 证据不足 → 直答 | 宁快勿编 |

**决策前提**：知识增强只对「知识/事实型」提问生效，闲聊绝不付该成本，否则普通问答体验劣化而非提升。

---

## 5. 风险与决策点

| 编号 | 决策点 | 选项 |
|---|---|---|
| D1 | 哪些提问走 1+N+1（全部 chat/analysis？还是仅命中企业知识域关键词？） | 建议关键词/toggle 触发，默认不开 |
| D2 | 对话域是否允许 ACTION 节点 | 建议**只读**（认知节点），外部动作仍走既有受控工作流 |
| D3 | 是否开放给用户可见的「取证」阶段 | 建议开放（对应项目「结果如何产生必须可见」原则） |
| D4 | MiniMax 接入方式 | 合成走 SSE 流式（复用现管线）或一次性 JSON（对齐现有 `callDeepSeekJson` 模式），二选一 |

---

## 6. 分阶段实施路径（每阶段验收暂停）

| 阶段 | 内容 | 验收标准 | 回滚 |
|---|---|---|---|
| A | `executeLlmCall` 支持 MiniMax | 选 MiniMax 不再落 deepseek；单测覆盖 provider 分支 | 仅一函数，可单独回滚 |
| B | 打开 respond 门禁（先服务端后客户端） | 新路径基础回答与 legacy 等质；DeepSeek/MiniMax 均可流式 | 关 flag 即回 legacy |
| C | 接入知识 CAPABILITY 认知节点（意图分流 + `executeKnowledgeRetrieval` + 证据注入合成） | 证据回答有真实引用（Golden Dataset）；无证据降级直答不编造；延迟在预算内 | 关知识增强开关即回 B 态 |
| D | 流式阶段 UX（planning 取证进度 + reasoning 实时渲染） | 取证/思考阶段有可见进展，无裸 spinner 长时段 | 独立 UI 改动 |

---

## 7. 验收标准（总）

- [ ] 知识/事实型提问：答案携带可追溯引用（`knowledge:<receiptId>` → 资产版本 → 定位）
- [ ] 无证据 / 证据不足：`insufficient_evidence` 降级直答，**不编造引用**
- [ ] 闲聊型提问：不触发取证，延迟与直答一致
- [ ] 选 MiniMax：走 MiniMax 执行器，不再隐性路由到 DeepSeek
- [ ] 流式全程 phase 可见，无超过预算的裸「正在思考」
- [ ] 任一阶段可回滚到 legacy `/api/chat`（关 flag 即生效）

---

## 8. 结论

1. 蓝图未失效：它已正确落地在任务/案例域，并具备现成的知识检索 CAPABILITY 桥接。
2. 对话未接线：Answer Runtime 门禁全关、未走计划机制、LLM 执行器缺 MiniMax、前端无取证进度反馈。
3. 接线路径清晰且以复用为主（harness-bridge + 现有流式 phase），核心增量是「意图分流 + 认知节点接入 + 执行器扩展 + 前端进度」。
4. 必须带延迟预算与只读边界，否则「提升质量」会退化为「变慢且不可感知」。

---

# v0.2 追加：审查结论、专业建议与修订执行计划

> 委托背景：用户要求审查 v0.1 报告，并回答——「深度研究/深度提问/知识库场景增加蓝图规划是否会提高会话质量？项目深度报告/计划输出需要高质量，但普通问题必须保持极速体验」。

## 9. 对 v0.1 的批判性复核

### 9.1 成立的部分

五缺口诊断（G1–G5）、复用为主的接线路径（§3）、延迟预算意识（§4）均成立，不再重复。

### 9.2 四个盲点（v0.1 需要修正/补强）

| 编号 | 盲点 | 证据 | 修正 |
|---|---|---|---|
| B1 | **质量上界盲点**：v0.1 假设「接了知识检索就有质量提升」。实际上慢道质量上限 = 知识库内容覆盖率。[store.ts:678](apps/web/src/lib/server/knowledge/store.ts#L678) 确认 fail-closed 语义：空库/无匹配直接返回 `insufficient_evidence` + 空答案（不编造）。**空库时 1+N+1 慢道 = 纯延迟成本，零质量收益**。 | knowledge-store.test.ts「空库查询返回 insufficient_evidence 且 answer 为空」 | 接线前置条件是 **KB 内容门槛**（按 workspace 盘点已发布资产量），不是代码接线本身 |
| B2 | **忽略既有深度研究证据链**：v0.1 把「知识增强」当作对话唯一增量。但 [research-orchestrator.ts](apps/web/src/lib/server/workflow/research-orchestrator.ts#L273) 已有 `acquireEvidenceViaOpenClaw`（web 证据 + 失败审计 + evidence-insufficient 降级）。真正的机会不是「给对话加 KB」，而是**三源证据融合**：内部 KB + 外部 web + 工作区项目文件。当前深度研究对项目内部上下文是盲的。 | chat-data-chain-fix-plan §2.1 | 慢道的目标态应是证据融合，而非单源 KB 检索 |
| B3 | **触发策略只讲了自动检测**：关键词误判的代价不对称——快道误入慢道 = 所有普通问题变慢（用户明确反对）；慢道误入快道 = 质量损失但用户可手动升档。v0.1 的关键词方案默认把误判成本压在「速度」侧，方向反了。 | §3.1 | 默认快道 + **显式升档优先**，自动触发仅限强信号（见 §11.2） |
| B4 | **无度量设计**：v0.1 没有定义延迟 SLO 与质量指标，接线后无法证明「质量提升」真实发生，也无法发现「速度劣化」。 | — | P0 阶段先建基线（§12），度量不过门禁不放量 |

### 9.3 对用户核心问题的直接回答

**「深度研究/深度提问/知识库场景增加蓝图规划是否会提高会话质量？」——条件成立时显著提高，条件不成立时纯负优化。** 判定矩阵见 §10。

## 10. 场景价值判定矩阵

| 场景 | 慢道（1+N+1）价值 | 质量收益来源 | 前置条件 | 建议 |
|---|---|---|---|---|
| 普通闲聊/简单问答 | **零（负优化）** | 无 | — | 永远快道，SLO 最严 |
| 知识库提问（企业事实） | **最高** | 引用可溯 + 权限内真实内容，替代模型幻觉记忆 | KB 已发布资产 ≥ 门槛量 | 慢道首选场景 |
| 项目深度报告/计划输出 | **最高**（workspace 核心场景） | 三源融合（项目文件+KB+web）+ 冲突收敛 + 结构化输出 schema，直接决定报告可信度 | 同上 + 项目文件可检索 | 慢道 + 结构化 AnswerViewModel（章节+引用锚点），非裸 markdown |
| 深度提问（分析/对比/评估） | 中-高 | 证据注入降低编造率 | KB 覆盖该领域 | 显式触发或强信号 |
| 联网深度研究 | 中（已有 web 链） | 增量 = 融合内部 KB/项目源（当前对项目上下文盲） | KB 非空 | Phase D 再融合 |

**核心判据**：慢道价值 ∝ 该问题「需要 workspace 私有事实」的程度。越依赖私有事实（企业知识、项目状态），蓝图收益越大；越依赖公共知识/闲聊，收益越趋近零。

## 11. 专业建议

### 11.1 双速架构（Two-Lane）——同时满足「高质量」与「极致速度」

```
                    ┌─ 快道（默认）：现有直答链路
用户提问 → 路由判定 ─┤   首字 SLO：P95 < 2.5s，零新增环节
（规则，0ms）       │
                    └─ 慢道（显式/强信号）：单 Epoch 只读 mini-Plan
                        compile(1) → CAPABILITY×N 并行检索 → VALIDATOR 收敛 → 合成
                        首字 SLO：P95 < 12s（含取证），全程 phase 流式可见
```

- 慢道**不引入** Case 状态机、APPROVAL_GATE、ACTION 节点（对话只读）——即 N4 设计中「单 Epoch 直通」的形态，机器量最小。
- 快道代码路径完全不动，速度体验由架构保证而非调优保证。

### 11.2 触发策略（三层，安全方向 = 默认快道）

| 层级 | 触发方式 | 延迟成本 | 说明 |
|---|---|---|---|
| L1 显式 | 用户点「深度模式」/ 输入 `/deep` 或「深度研究」指令 | 0 | 最可靠，允许用户对任何问题升档 |
| L2 强信号自动 | 命中研究/报告/计划/知识库类关键词 **且** 该 workspace KB 资产 ≥ 门槛 | ~0（规则） | 误判率必须实测 < 5% 才放量 |
| L3 弱信号 | 其他一切 | — | **不触发**，保持快道 |

禁止用 LLM 做路由判定（引入路由延迟与不确定性）；如未来需要语义路由，必须 500ms 硬超时 + 超时降级快道。

### 11.3 质量上界管理（对应 B1）

- **KB 门槛**：workspace 已发布（Active）知识资产 < 门槛（建议 ≥ 10）时，慢道自动短路为快道，并附提示「知识库内容不足，已切换快速回答」——诚实降级，不空转取证。
- **空库短路必须在路由层**（进 plan 之前），否则每次慢道请求都白付一次检索往返。

### 11.4 感知速度工程（慢道的「体感」补救）

- 检索**并行化**：N 节点 `Promise.allSettled`，墙钟 = max 而非 sum；单节点继承 `runtime.timeoutMs` 硬超时。
- 全程 phase 流式：`planning → retrieving (1/3) → converging → composing`，复用现有 phase 契约（[use-answer-runtime-stream.ts](apps/web/src/hooks/use-answer-runtime-stream.ts#L68)）；取证阶段显示「已检索 N 源 / 命中 M 条证据」。
- 证据/嵌入缓存：同 workspace 高频查询缓存命中直接跳检索。

### 11.5 质量度量与门禁（对应 B4）

| 指标 | 快道基线 | 慢道门禁 |
|---|---|---|
| 首 token 延迟 P50/P95 | 记录 | 不得劣化快道；慢道自身 P95 < 12s |
| 引用覆盖率（有引用的回答占比） | 记录 | ≥ 80%（知识库提问场景） |
| 忠实度（答案与证据一致，抽样人评） | 记录 | ≥ 基线 +15pp |
| 编造引用数 | 记录 | **0（硬门禁，一票否决）** |
| 人工推翻率 | 记录 | ≤ 基线 |
| 路由误判率（快/慢分错） | — | < 5% 才开启 L2 自动触发 |

### 11.6 报告类输出的形态建议

项目深度报告/计划输出不要输出裸 markdown：复用 AnswerViewModel 做结构化（章节树 + 每节引用锚点 + 证据面板入口），与项目「结果如何产生必须可见」原则对齐；收敛阶段做冲突检测（多源矛盾显式标注，禁止投票平均——沿用 N3 收敛铁律）。

## 12. 修订执行计划（P0 度量前置，每阶段验收暂停 + 可回滚）

| 阶段 | 内容 | 验收标准 | 回滚方式 |
|---|---|---|---|
| **P0 基线**（先行，不改产品行为） | 埋点：各入口首 token P50/P95、回答质量抽样基线；盘点各 workspace KB 已发布资产量 | 基线报告产出；KB 空库/低库 workspace 清单产出 | 无需回滚（纯观测） |
| **A** MiniMax 执行器 | `executeLlmCall` 增 minimax 分支 | 选 MiniMax 不再隐性落 DeepSeek；provider 分支单测 | 单函数回滚 |
| **B** 双速路由骨架 | L1 显式触发（UI 深度模式开关）+ L2 强信号规则；慢道暂为直答透传（不接检索） | 普通问题延迟与现状一致（回归测试锁定）；显式升档链路可用；路由误判率实测 | UI 开关隐藏即回现状 |
| **C** 慢道接线（核心） | `executeKnowledgeRetrieval` 接入 + 并行检索 + 收敛 + 证据注入合成 + KB 门槛短路 + 预算硬限（N≤3、节点超时） | 知识库提问有真实可溯引用；空库自动短路提示；编造引用 = 0；慢道 P95 < 12s | 关深度模式开关即回 B 态 |
| **D** 深度研究证据融合 | research 分支增加 KB/项目文件源，与 web 证据过同一收敛器（冲突标注） | 深度研究答案含内部+外部双源引用；矛盾证据显式标注 | research 分支退回 web 单源 |
| **E** 评估门禁 + 放量 | Golden Dataset 回归 + §11.5 指标达标后，开启 L2 自动触发（默认仍快道） | §11.5 全部门禁通过；路由误判 < 5% | 关 L2 自动触发，保留 L1 显式 |

**关键排序原则**：P0 先证明「收益存在且可度量」，C 阶段才花接线成本；B/C 之间用「慢道透传」隔离路由风险与检索风险；自动触发（L2）永远最后放且随时可关。

## 13. v0.2 总结论

1. **会答用户问题**：蓝图规划对「知识库提问」和「项目深度报告/计划」场景质量提升显著（引用可溯 + 三源融合 + 冲突收敛）；对普通问题是纯负优化——所以架构必须是双速，且**默认快道**。
2. v0.1 的接线诊断成立，但漏了质量上界（KB 内容门槛）、三源融合、显式触发优先、度量基线四件事，v0.2 已补。
3. 执行计划以 P0 度量与 KB 盘点为前置，A/B/C/D/E 每阶段独立验收与回滚，速度体验由「快道代码不动 + 慢道显式触发」的架构保证。

---

# 附录 A：MOE 稀疏蓝图的分层模型编排矩阵（v0.3）

> 委托背景：用户提出 1+N+1 是「MOE 架构稀疏蓝图」，要求明确：前「1」配什么模型、「N」多 Agent 配什么模型、多 Agent 技能如何适配、后「1」最高判定者如何搭配模型——这是稳住交互速度和质量的优化关键。
>
> 模型池以当前系统真实可用集合为准（[models.ts](../../apps/web/src/config/models.ts)）：**GLM 5.2（low）/ Kimi K3（mid, 长上下文）/ DeepSeek V4 Pro（high）/ DeepSeek V4 Flash（low）/ MiniMax M3（mid, 多模态）**；Claude/Gemini/GPT 系列 `available: false`，解锁后按 §A.6 升级表替换。

## A.0 MoE 类比校准：宏观稀疏 MoE

神经 MoE 与本蓝图的映射关系必须先校准，否则会犯「拿 softmax 思路做工程路由」的错：

| 神经 MoE 概念 | 1+N+1 宏观对应 | 工程差异 |
|---|---|---|
| Router（学出来的 softmax 门控） | 前「1」计划编译（规则路由 / 显式计划） | **显式、可审计、可回归测试**，非黑盒权重 |
| Experts（同构 FFN 子网络） | 「N」专家池（异构：LLM / 向量检索 / 工具 / 多模态） | 异构能力体，各有 profile，不是同构副本 |
| Gating（top-k 稀疏激活） | 治理规则（预算上限、KB 门槛、意图分流） | 硬约束代码，非可学习分布 |
| Load balancing loss | 负载与成本预算（N≤3、token 预算、timeout） | 超限降级快道，非软惩罚 |

「稀疏」的工程含义唯一：**每个请求只激活少数专家（top-k，k≤3），且串行关键路径上的 LLM 调用次数被压到最少（≤2 次：计划编译 0~1 次 + 最终合成 1 次）**。这是速度与质量同时稳住的支点。

## A.1 编排总览（分层视图）

```
用户提问
   │
   ▼
┌─ 前「1」计划编译 ─────────────────────────────┐
│  首选：规则路由（意图分类 + KB 门槛检查）0ms   │
│  兜底：LLM 编译计划（仅模糊意图）              │
│   → DeepSeek V4 Flash（禁 reasoning 模型）     │
└──────────────┬────────────────────────────────┘
               ▼
┌─ 「N」专家并行池（激活 ≤3，Promise.allSettled）─┐
│  KB 检索        无 LLM（向量检索，harness-bridge）│
│  工具执行        无 LLM（浏览器/文件，参数抽取用 Flash）│
│  轻认知          V4 Flash（摘要/抽取/分类）     │
│  重认知          V4 Pro；长上下文 → Kimi K3     │
│  多模态          MiniMax M3（截图理解，独占能力）│
└──────────────┬────────────────────────────────┘
               ▼
┌─ 后「1」证据收敛（判定权）─────────────────────┐
│  确定性代码：schema 校验 / 证据充分性 / 冲突检测 │
│  零 LLM 铁律（例外见 A.4 冲突仲裁）             │
└──────────────┬────────────────────────────────┘
               ▼
┌─ 后「1」最终合成（合成权）─────────────────────┐
│  用户所选模型（UI 选择器映射；默认 MiniMax M3） │
│  证据注入系统提示 + 引用锚点 + 流式输出         │
└────────────────────────────────────────────────┘
```

## A.2 前「1」：计划编译层

**原则：快而守规矩，不是聪明。**

| 优先级 | 执行者 | 条件 | 延迟 |
|---|---|---|---|
| 1 | 规则路由（无 LLM） | 意图明确 + KB 门槛通过/短路判定清晰 | 0ms，目标覆盖 ≥80% 请求 |
| 2 | DeepSeek V4 Flash | 规则无法判定的模糊意图，输出结构化 mini-Plan（JSON schema） | 低首 token |
| 3 | GLM 5.2（Flash 不可用时的 fallback） | 同上 | 低成本 |

- **选型依据**：计划编译要的是 **JSON schema 遵循可靠 + 低首 token 延迟**。V4 Flash 是池中 tier=low 且主打「快速任务」的模型；schema 遵循度需在 B 阶段用 Golden Plan 样本验证（若不达标换 GLM 5.2 对比）。
- **明确禁配**：reasoning 类模型（MiniMax M3 推理模式 / DeepSeek reasoner 系）。计划编译在**串行关键路径**上，思维链耗时直接加到用户等待时间；计划质量上限由 schema 约束与治理规则保证，不由模型思考深度保证。

## A.3 「N」专家池：按节点类型分配 + 技能 profile 适配

### A.3.1 节点类型 × 模型分配矩阵

| 节点类型 | 模型 | LLM? | 选型理由 |
|---|---|---|---|
| KB 检索（CAPABILITY） | 向量检索（复用 `executeKnowledgeRetrieval`） | **无** | 确定性、零成本、零幻觉；fail-closed 语义天然防编造 |
| 工具执行（浏览器/文件/命令） | 工具本身 | **无** | 工具执行不产生智能；仅参数抽取可用 Flash 轻调用 |
| 轻认知（摘要/抽取/分类/网页消化） | DeepSeek V4 Flash | 有（小） | 小任务用小模型，省时省钱；并行跑不阻塞墙钟 |
| 重认知（代码审查/深度分析/逻辑推理） | DeepSeek V4 Pro | 有（大） | tier=high 主打复杂任务；按任务粒度升级 |
| 长上下文（超长文档/多文档比对） | Kimi K3 | 有（大） | 池中唯一长上下文特长模型 |
| 多模态（截图理解/图像证据） | MiniMax M3 | 有（中） | 池中唯一多模态，注册为独占能力，无可替代 |

**核心认知**：N 个节点的大部分**根本不该是 LLM**。检索与工具是确定性能力；LLM 只在「需要语义处理」的节点出现。「稀疏激活」首先体现在这里。

### A.3.2 技能适配机制：requirement profile（本附录关键机制）

**禁止在路由代码里硬编码模型名。** 每个 CAPABILITY 技能注册时声明 requirement profile，由模型分配器按 profile 从池中匹配：

```typescript
// 技能注册时声明（示意 schema，落地形态在 B 阶段细化）
interface SkillRequirementProfile {
  skillId: string
  capabilityTags: string[]        // ["knowledge.retrieval"] / ["vision"] / ["code.review"] ...
  modality: "text" | "image" | "video" | "none"
  latencyTier: "low" | "mid" | "high"   // 该节点可接受的首 token 档位
  costTier: "low" | "mid" | "high"
  contextLength?: "standard" | "long"   // 需要长上下文时设 long
  llmOptional: boolean            // true = 可无 LLM 完成（检索/工具类）
}
```

分配规则（确定性映射，非 LLM 决策）：

| profile 特征 | 匹配模型 |
|---|---|
| `llmOptional=true` | 无 LLM（检索/工具直通） |
| `modality≠text` | MiniMax M3（独占） |
| `contextLength=long` | Kimi K3 |
| `latencyTier=low` 且认知类 | V4 Flash |
| `latencyTier=high` 或重认知 tags | V4 Pro |
| 均不匹配 | 按默认池顺序降级（Flash → GLM → Kimi） |

**可持续性收益**：新增技能只写 profile；模型池升级（解锁 Claude/Gemini）只改分配表；路由代码零改动。这是「N」层可扩展的正确姿势，也是「Skill 优先、禁止默认自研」原则在模型层的对应物。

### A.3.3 并行执行语义

- N 节点 `Promise.allSettled` 并行：墙钟 = max(节点耗时)，不是 sum。M3 的 10s 推理与 Flash 的 1s 摘要并行跑。
- 部分失败不阻塞：成功节点的证据照常进入收敛器，失败节点记 `service_degraded`。
- 单节点硬超时：继承技能 `runtime.timeoutMs`，超时视为该节点失败。

## A.4 后「1」：判定权与合成权分家（最易做错的一层）

| 权力 | 执行者 | 理由 |
|---|---|---|
| **判定权（VALIDATOR 收敛）** | 确定性代码（零 LLM） | schema 校验、证据充分性、冲突检测、降级决策（grounded / insufficient_evidence / access_denied / conflict）。让 LLM 当裁判 = 引入幻觉风险——模型会「自信地」采信弱证据。N3 收敛设计本就是无 LLM 的，这条是架构铁律 |
| **合成权（最终输出）** | 用户所选模型（默认 MiniMax M3） | 吃 N 份收敛后证据，负责表达质量与引用锚点。模型选择权交给用户，系统只保证「无 grounded 证据时不许编引用」 |

**唯一例外——冲突语义仲裁**：两条证据矛盾且确定性规则无法裁决时，允许**一次** V4 Flash 级轻调用做语义比对，但输出必须显式标注不确定性（「证据存在冲突，以下按 X 陈述」），禁止静默择一。

## A.5 速度/质量稳态三机制

| 机制 | 内容 | 保证什么 |
|---|---|---|
| 并行墙钟 | N 节点 allSettled 并行，部分失败不阻塞 | 慢专家不拖死快请求；推理模型只出现在并行节点 |
| 预算硬限 | N≤3、单节点 timeoutMs、总 token 预算；超限降级快道 | 成本与延迟双双有上界 |
| 分层降级链 | 每 role 配 primary + fallback（Flash → GLM → Kimi；M3 多模态除外） | 单 provider 故障不拖死整链（对应本次 DeepSeek 密钥故障类单点风险） |

## A.6 现状差距与落地对照

当前 [resolveLlmProvider](../../apps/web/src/lib/server/llm-provider.ts) 是**全局单一 provider**（`HARNESS_LLM_PROVIDER` 一个 env 管所有调用，MiniMax → Anthropic → DeepSeek → GLM → Kimi 顺序回退）——「一套模型配所有角色」的结构性根源。

落地演进（属 B 阶段范围）：

| 项 | 现状 | 目标 |
|---|---|---|
| Provider 配置 | 全局单一 `HARNESS_LLM_PROVIDER` | per-role：`PLANNER_MODEL` / `EXPERT_<TAG>_MODEL` / `SYNTHESIZER_MODEL` 三类 env + profile 分配表 |
| 默认编排 | MiniMax 全场景 | PLANNER=V4 Flash（规则优先）；EXPERT 按 A.3.1 矩阵；SYNTHESIZER=用户所选（默认 M3） |
| 模型池扩展 | 硬编码 | 解锁 Claude/Gemini 后仅改分配表：e.g. 重认知 → Claude Sonnet 5，长上下文 → Gemini 3.1 Pro，多模态 → Gemini 3.1 Pro，其余不动 |
| 验证 | 无 | B 阶段 Golden Plan 样本测 Flash schema 遵循度；C 阶段用 P0 延迟基线对比慢道墙钟 |

## A.7 附录 A 小结

1. 前「1」：首选规则（0 LLM），兜底 V4 Flash，**禁 reasoning 模型**。
2. 「N」：按节点类型异构分配，多数节点无 LLM；技能适配靠 requirement profile 注册 + 确定性分配表，不硬编码模型名。
3. 后「1」：**判定权归确定性代码（零 LLM 铁律），合成权归用户所选模型**；冲突仲裁是唯一允许的轻 LLM 例外。
4. 速度靠「关键路径 LLM ≤ 2 次 + 并行墙钟 + 预算硬限」；质量靠「收敛零 LLM + 引用必须 grounded」。
5. 落地最小改动 = B 阶段把全局单一 provider 演进为 per-role 配置 + profile 分配表，默认值即本矩阵。
