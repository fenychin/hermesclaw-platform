# M8 手动验证清单（End-to-End Verification Checklist）

> 适用范围：M8 阶段前端 Capability / Runtime / Runtime 审批三个页面 + 配套 API 路由
> 编写时间：2026-07-05
> 数据持久化版本：`RuntimeApprovalExecution` 表已同步到 `hermesclaw_test`（M8 前置任务）

---

## 0. 验证前准备（必做）

| 步骤 | 命令 / 操作 | 预期结果 |
|------|------------|----------|
| 0.1 | `cd apps/web && DATABASE_URL=...hermesclaw_test npx prisma db push` | 数据库已与 schema 同步（已执行） |
| 0.2 | `DATABASE_URL=...hermesclaw_test npx vitest run src/lib/server/__tests__/m8-process-restart-simulation.test.ts` | 9/9 通过（持久化保障） |
| 0.3 | 启动 dev server `pnpm dev` | localhost:3000 可访问 |
| 0.4 | 登录任意 ADMIN 角色用户 | 能看到侧边栏"设置" → 三个新入口 |

---

## 1. `/settings/capabilities` 页面验证

### 1.1 基础展示

- [ ] 页面顶部有 4 张统计卡片：可用 / 部分可用 / 不可用 / 未绑定，颜色分别为绿/黄/红/灰
- [ ] 状态筛选条带 5 个标签：全部 / 可用 / 部分可用 / 不可用 / 未绑定 + 数字
- [ ] 点击不同筛选标签，下方 Capability 卡片列表正确过滤
- [ ] "刷新" 按钮可触发重新拉取

### 1.2 Capability 三态展示（关键）

- [ ] **partial 状态**：黄色徽章 + reason 必须显示（例如 `hermes.memory` 应显示"当前 hermes mcp serve 版本未暴露 memory 读写 MCP 工具"）
- [ ] **available 状态**：绿色徽章 + runtimeId + health=healthy + activeLeaseCount + 最近心跳时间均显示
- [ ] **unavailable 状态**：红色徽章 + reason 应明确（如 `runtime rt-xxx 不可用 (status: unavailable)`）
- [ ] **unbound 状态**：灰色徽章 + 显示"该 capability 未绑定到任何 runtime 实例，调用前需先建立绑定"提示

### 1.3 执行证据展示

- [ ] 每个能力卡显示 runtimeId / health / activeLeaseCount / lastHeartbeatAt
- [ ] **数据可信度**：当 PoolManager 未注入时，CPU/内存/心跳字段可能为占位值；页面底部有"数据源"提示说明

### 1.4 审计追溯入口

- [ ] 每个能力卡底部有"查看审计链"折叠按钮
- [ ] 展开后展示完整 AuditLog 列表：action / actor / detail / 时间
- [ ] 每条审计有"复制 audit id"按钮 + "在新页面打开"图标
- [ ] 空状态显示"暂无审计记录"

---

## 2. `/settings/runtime` 页面验证

### 2.1 基础展示

- [ ] 页面顶部有 4 张统计卡片：实例总数 / Hermes 侧 / OpenClaw 侧 / 健康实例
- [ ] 域筛选条带 3 个标签：全部 / Hermes 侧 / OpenClaw 侧 + 数字
- [ ] 点击不同筛选标签，下方实例卡片列表正确过滤

### 2.2 实例健康状态（关键）

- [ ] healthy：绿色徽章 + 心跳显示
- [ ] degraded：黄色徽章 + "心跳延迟或资源接近告警阈值"
- [ ] unavailable：红色徽章 + "心跳丢失或进程已终止"
- [ ] unknown：灰色徽章 + "暂未上报心跳"
- [ ] 健康徽章 + leaseMode + capabilityKey 三个标识同时显示

### 2.3 域差异化展示（关键：任务 2 硬约束）

- [ ] **Hermes 实例**：蓝色徽章显示 `hermes`
- [ ] **OpenClaw 实例**：紫色徽章显示 `openclaw`
- [ ] runtimeId 以 `openclaw-` 开头 → 自动归类为 OpenClaw 域

### 2.4 高风险操作按钮（关键：M7 红线 — 事前阻塞）

- [ ] 每个实例卡片底部有红色"手动终止"按钮 + "(需审批)" 标签
- [ ] **关键**：点击后弹出 confirm 提示，并显示"⚠️ 这是一个高风险操作，将进入审批流程，不会直接执行"
- [ ] 点击确认后，调用 `/api/runtime/instances/{runtimeId}/terminate`
- [ ] 后端返回 `status: pending`（不是 terminated）
- [ ] 前端 toast 提示"审批请求已创建。runtime xxx 进入审批状态"
- [ ] **验证**：刷新 Runtime 页面，该实例仍处于 active 状态（未被直接终止）

### 2.5 治理联动说明

- [ ] 页面底部有蓝底"高风险操作治理联动"说明卡片
- [ ] 明确写出"事前阻塞审批：绝不允许高风险操作绕过审批直接执行"

### 2.6 审计追溯入口

- [ ] 每个实例卡底部有"查看审计链"折叠按钮（同 1.4）

---

## 3. `/settings/runtime-approvals` 页面验证

### 3.1 基础展示

- [ ] 页面顶部有"刷新"按钮
- [ ] 状态筛选：待审批 / 全部（默认"待审批"）
- [ ] 域筛选：全部域 / Hermes / OpenClaw（默认"全部域"）
- [ ] 右上角显示"共 X 条审批"

### 3.2 审批卡差异化展示（关键）

#### 3.2.1 时间倒计时

- [ ] pending 状态下显示 mm:ss:hh 倒计时
- [ ] 剩余时间 < 4h 时，倒计时徽章变红 + 闪烁动画（urgent）
- [ ] 倒计时实时更新（每秒刷新）
- [ ] 超过 expiresAt 后显示"已超时"

#### 3.2.2 域徽章

- [ ] Hermes 侧：蓝色徽章 `Hermes` + Server 图标
- [ ] OpenClaw 侧：紫色徽章 `OpenClaw` + Cloud 图标
- [ ] 风险等级徽章（LOW/MEDIUM/HIGH/CRITICAL）
- [ ] AutomationLevel 徽章（L1/L2/L3/L4）
- [ ] 状态徽章（待审批/已批准/已拒绝/已过期/执行中/已执行/执行失败）

#### 3.2.3 数据源标识（关键：M8 可验证性）

- [ ] DB 来源的审批显示灰色 `DB` 徽章
- [ ] 内存来源的审批显示蓝色 `MEM` 徽章
- [ ] hover 时显示 tooltip 说明

### 3.3 展开详情

- [ ] "展开详情 & 回退说明" 折叠按钮
- [ ] 展开后展示：
  - [ ] Payload 参数（JSON 格式化）
  - [ ] 执行结果（如果 executed）
  - [ ] 执行错误（如果 failed）
  - [ ] 时间线（发起/到期/执行开始/结束/审批）
  - [ ] **回退说明**（OpenClaw 侧特有）：紫色背景卡片解释"如果拒绝或失败将如何回退"
- [ ] AuditTracePanel（任务 5）

### 3.4 审批决策按钮（关键）

- [ ] pending 状态下显示"拒绝"和"批准放行"两个按钮
- [ ] 点击"拒绝"后调用 `/api/runtime/approvals/{id}/decide` with decision=rejected
- [ ] 点击"批准放行"后调用 `/api/runtime/approvals/{id}/decide` with decision=approved
- [ ] 成功后刷新列表，状态变更
- [ ] 失败时显示 toast 错误
- [ ] 决策提交期间按钮显示 loader

### 3.5 数据可信度说明

- [ ] 页面底部有蓝底说明卡片，明确数据来自 DB 持久化（跨进程一致）

---

## 4. 审批治理联动端到端验证（关键场景）

### 4.1 场景 A：手动终止 Hermes runtime → 完整审批流程

**前置**：准备一个 Hermes 侧 active lease 的 workspace

1. 进入 `/settings/runtime`，看到该实例 health=healthy
2. 点击"手动终止"按钮 → confirm 弹窗
3. 确认 → toast "审批请求已创建"
4. **关键检查**：runtime 实例仍处于 active 状态（**未被直接终止**）
5. 进入 `/settings/runtime-approvals`，筛选 `domain=Hermes` + `status=pending`
6. 看到刚才的审批，operationType=`runtime.manual_terminate_healthy_runtime`
7. 展开详情，看到 targetRuntimeId 与 Payload 一致
8. 点击"批准放行"
9. **关键检查**：状态变更为 `executed`（如果提供了 executor）或保持 `approved`（如果 M8 演示期间未提供 executor — 这是预期行为）
10. AuditLog 中有"approval.requested"和"approval.granted"两条记录

**预期结果**：✅ 通过

### 4.2 场景 B：进程重启后审批状态保持

**前置**：场景 A 中创建的审批（无论 approved 还是 pending）

1. 重启 dev server（`Ctrl+C` → `pnpm dev`）
2. 等待 5 秒
3. 进入 `/settings/runtime-approvals`
4. **关键检查**：审批仍然存在（数据来自 DB 而非内存）
5. **关键检查**：状态仍然正确（pending → approved 不丢失）
6. **关键检查**：source 徽章显示 `DB`（说明来自持久化）

**预期结果**：✅ 通过

### 4.3 场景 C：Capability partial 状态展示

**前置**：M5 已实现 partial 逻辑（`hermes.memory` / `hermes.skill` 触发 partial）

1. 创建一个 RuntimeBinding with capabilityKey=`hermes.memory`
2. 设置 `providerVersion` 与 runtime 健康状态匹配
3. 进入 `/settings/capabilities`
4. **关键检查**：该能力卡显示 partial 黄色徽章
5. **关键检查**：reason 显示具体原因（"当前 hermes mcp serve 版本未暴露 memory 读写 MCP 工具"）

**预期结果**：✅ 通过

### 4.4 场景 D：OpenClaw 侧审批差异展示

**前置**：在 DB 中直接创建一个 RuntimeApprovalExecution（可通过 requestRuntimeApproval API 或 Prisma Studio）

1. 调用 API: `POST /api/runtime/approvals/racp-test-oc/decide` 之前先用 requestRuntimeApproval 创建一条 CHANGE_PRODUCTION_CHANNEL_CREDENTIAL 审批
2. 进入 `/settings/runtime-approvals`，找到该 OpenClaw 审批
3. 展开详情
4. **关键检查**：显示紫色"回退机制"卡片，内容为"系统在执行前会快照 .openclaw.json，失败时自动从快照恢复；旧 Token 不会保留。"
5. **关键检查**：域徽章为紫色 openclaw（不是蓝色 hermes）

**预期结果**：✅ 通过

---

## 5. 失败 / 异常场景验证

### 5.1 非 ADMIN 角色访问审批决策

- [ ] 用 MEMBER 角色登录
- [ ] 进入 `/settings/runtime-approvals`
- [ ] 点击"批准放行"
- [ ] 后端返回 403 Forbidden
- [ ] 前端显示 toast 错误

### 5.2 Network 错误处理

- [ ] 断网（或关闭 dev server）
- [ ] 进入三个页面之一
- [ ] 看到"加载失败"提示 + 重试按钮

### 5.3 审批超时

- [ ] 创建一个 expiresAt 已过期的 RuntimeApprovalExecution（通过 Prisma Studio 直接改字段）
- [ ] 进入 `/settings/runtime-approvals`
- [ ] **关键检查**：CRON 定时器触发后，状态变为 `expired`，倒计时显示"已超时"
- [ ] **关键检查**：批准/拒绝按钮不显示（因为 expired 不需要审批）

---

## 6. 自动测试覆盖（回归保护）

| 测试套件 | 数量 | 验证场景 |
|----------|------|----------|
| `runtime-approval-binding.test.ts` | 18 | M7 审批基础流程 + 持久化 |
| `m8-process-restart-simulation.test.ts` | 9 | 进程重启模拟（DB 重建） |
| `m8-precondition-runtime-execution.test.ts` | 6 | 新表 / enum / 外键约束 / Cascade |
| `m8-component-data-logic.test.ts` | 14 | 前端展示数据序列化 |
| `m6b-core-e2e.test.ts` | 10 | M6b 核心链路 |
| `m6b-execution-event-adapter.test.ts` | 11 | M6b Adapter 集成 |
| `cli-credential-security.test.ts` | 14 | CLI 凭据安全 |
| **合计** | **82** | **全绿** |

---

## 7. 已记录的展示局限（透明披露）

由于 M8 演示期间以下后端数据源未完全实现，前端展示会有以下**已知的**限制：

| 限制 | 当前行为 | 解决路径 |
|------|----------|----------|
| `RuntimePoolManager` 内存态未注入 apps/web | CPU/内存/心跳可能为占位值；lastHeartbeatAt 取自 DB `RuntimeHeartbeat.recordedAt` | M9 在 apps/web 启动时注入 poolManager 单例 |
| OpenClaw 设备配对需要物理设备扫码 | 设备列表可能为空 | 沙盒环境下纯走 CLI 模拟 |
| 部分 OpenClaw 操作的 CLI 真实执行需要硬件配合 | `verified: false` 情况会在审计面板中明确标注 | 待沙盒环境补齐 |
| `MemoryService`/`SkillService` MCP 工具未实现 | capability 状态为 partial | M5/M6 后端逻辑已就位 |

**前端明确展示**以上限制（每页底部有"数据源说明"卡片），不掩盖、不虚构数据。

---

## 8. 验证签字

| 验证人 | 日期 | 通过 / 不通过 | 备注 |
|--------|------|---------------|------|
|  |  |  |  |
|  |  |  |  |