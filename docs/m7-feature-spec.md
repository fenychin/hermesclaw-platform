# M7 阶段特性规格：审批联动 + OpenClaw 镜像版本控制

> 日期：2026-07-05
> 阶段：M7（治理联动 + 多渠道路由）
> 前置：M6b 阶段关闭报告

---

## 1. 背景

M6b 阶段实现了 OpenClaw Gateway 2026.6.11 的本地接入和容器化部署，但留下了若干关键风险点需要在 M7 阶段通过审批联动机制闭环：

### 1.1 M6b 关键发现

| 发现 | 影响 |
|------|------|
| **协议异构性** | OpenClaw Gateway 仅暴露 `health` / `status` 两个 RPC 方法；Channel/MCP/Device 管理全部通过 CLI 命令完成。这意味着 M7 审批拦截位置必须插入在"CLI 命令执行前"，而非像 M5 Hermes 那样在 MCP request/response 之间。 |
| **版本绑定结论** | 当前所有 M6b 假设（CLI 桥接、Gateway RPC 限制、openclaw mcp status 返回等）均建立在 `openclaw 2026.6.11 (e085fa1)` 之上。一旦版本升级，部分假设可能失效。 |
| **部署契约** | 已通过 `docker/openclaw-gateway/docker-compose.yml` + `.env.example` 固化版本号，但仍需审批流程控制变更。 |

### 1.2 M7 阶段核心目标

将 OpenClaw 镜像版本升级纳入 M7 高风险操作审批联动范围，确保：
- 任何版本变更必须经人工审批（不绕过）
- 版本变更前后必须重新验证 M6b 结论的适用性
- 审批链留下审计轨迹（参考 AGENTS.md §5 #3 治理留痕）

---

## 2. 审批联动设计

### 2.1 新增高风险操作类型

在 `packages/hermes-runtime-pool/src/ports.ts` 中已定义 `HighRiskOperationType` 枚举。M7 阶段需新增以下类型：

```typescript
export type HighRiskOperationType =
  // ... 既有类型
  | "openclaw.image.upgrade"           // OpenClaw 镜像版本升级
  | "openclaw.config.modify"            // OpenClaw 配置文件变更（Channel/MCP/Device）
  | "openclaw.gateway.restart"          // Gateway 重启（影响所有进行中的连接）
  | "openclaw.channel.token.rotate"     // Channel 凭据轮换（安全敏感）
```

### 2.2 审批拦截位置

M6b 已经在 [gateway-client.ts](apps/web/src/lib/server/adapters/openclaw/gateway-client.ts) 中实现了 CLI bridge。M7 需要在以下位置插入审批检查点：

| 操作 | 拦截位置 | 审批前置条件 |
|------|----------|---------------|
| 镜像版本升级 | `docker/openclaw-gateway/docker-compose.yml` 中的 `OPENCLAW_IMAGE_TAG` 变更（通过 PR 流程） | 提交说明 + 重新运行 `scripts/openclaw-container-e2e-check.ts` 通过 + 影响分析报告 |
| Channel 配置变更 | `gateway-client.addChannel()` / `removeChannel()` 调用前 | 当前 workspace OWNER + 风险评估 + AuditLog 留痕 |
| Gateway 重启 | `gateway-client.disconnect()` + 重连前 | 影响范围分析 + 风险等级 ≥ medium |
| Channel Token 轮换 | `channel-config.ts` 的 `rotateToken()` 调用前 | 当前 workspace ADMIN 双人审批（参考 M5 Hermes secrets 双人审批模式） |

### 2.3 审批流程实现要点

1. **预记录模式（参考 M5 `createAuditEntry`）**：所有高风险操作前必须先创建 status="pending" 的 AuditLog 条目
2. **阻塞式审批**：调用 `await requestApproval()`，等待人工审批结果（status="approved" → 执行；status="rejected" → 中止并写 failed AuditLog）
3. **执行后更新**：操作完成后调用 `updateAuditEntry()` 更新 AuditLog 状态为 success/failed

---

## 3. OpenClaw 镜像版本升级流程（具体规范）

### 3.1 升级触发条件

仅在以下情况下允许升级：

- 官方版本修复了影响 HermesClaw 使用的关键 bug
- 官方新增了 HermesClaw 所需的 RPC 能力（如开放真正的 WebSocket RPC）
- 安全 CVE 修复
- 临时性：6 个月未升级则必须重新评估

### 3.2 升级流程（必须按顺序执行）

#### 步骤 1：提交升级提案

- 创建 docs/m7-feature-spec.md 的附录（附 OPENCLAW_VERSION_PROPOSAL 章节）
- 列出新版本相对当前版本的所有行为变更
- 标注这些变更是否影响 M6b 的协议异构性结论

#### 步骤 2：在 CI 中触发镜像升级评估

- PR 修改 docker/openclaw-gateway/docker-compose.yml 中 OPENCLAW_IMAGE_TAG
- 自动触发 scripts/openclaw-container-e2e-check.ts
- 必须通过以下检查：
  - 版本字符串与 OPENCLAW_VERSION 变量匹配
  - Gateway call health 返回 ok=true
  - spawnSync 调用凭据仍通过 env 注入（不在命令行）
  - ps 输出无 token 泄漏

#### 步骤 3：影响分析报告

- 重新阅读 OpenClaw 官方 changelog
- 评估以下 M6b 假设是否仍成立：
  - 协议异构性（CLI bridge vs WebSocket）
  - Gateway RPC 暴露范围（health + status 之外是否有新增）
  - 配置文件格式是否变更
- 任何假设失效需在报告中明确标注

### 3.2.5 升级前置：本地沙盒完整性检查

升级提案必须先在本地源码沙盒完成影响分析，沙盒路径：

- `d:\Users\frankfeny\Desktop\openclaw-sandbox\`（类比 `hermes-agent-sandbox`）
- 冻结 tag：`v2026.6.11`（commit `e085fa1a3ffd32d0ea6917e1e6fb4ecbffbb77d2`）
- 克隆源：`https://github.com/openclaw/openclaw.git`

完整性检查清单：

- 验证 tag 存在：`git ls-remote --tags https://github.com/openclaw/openclaw.git | grep "v$NEW_VERSION"`
- 沙盒内 fetch 新版本（不破坏当前冻结 tag）
- 对比协议层是否变化（CHANGELOG + src/gateway/）：`git diff v2026.6.11..v$NEW_VERSION -- CHANGELOG.md src/gateway/`
- 在新版本上重跑 M6b 核心 e2e 测试

若以上任一步骤失败，升级提案不予受理。

### 3.2.5 升级前置：本地沙盒完整性检查

升级提案必须先在本地源码沙盒完成影响分析，沙盒路径：

- `d:\Users\frankfeny\Desktop\openclaw-sandbox\`（类比 `hermes-agent-sandbox`）
- 冻结 tag：`v2026.6.11`（commit `e085fa1a3ffd32d0ea6917e1e6fb4ecbffbb77d2`）
- 克隆源：`https://github.com/openclaw/openclaw.git`

完整性检查清单：

```bash
# 1. 验证 tag 存在
git ls-remote --tags https://github.com/openclaw/openclaw.git | grep "v$NEW_VERSION"

# 2. 沙盒内 fetch 新版本（不破坏当前冻结 tag）
cd d:/Users/frankfeny/Desktop/openclaw-sandbox
git fetch origin tag v$NEW_VERSION --depth=1
git checkout v$NEW_VERSION

# 3. 对比协议层是否变化（CHANGELOG + src/gateway/）
git diff v2026.6.11..v$NEW_VERSION -- CHANGELOG.md src/gateway/

# 4. 在新版本上重跑 M6b 核心 e2e 测试
cd d:/Users/frankfeny/Desktop/HermesClaw-v3
npx tsx scripts/m6b-e2e-sandbox-check.ts
```

若以上任一步骤失败，升级提案不予受理。

#### 步骤 4：审批（Workspace ADMIN）

- 审批人阅读：升级理由 + 影响分析 + E2E 测试结果
- 必须在 PR 中明确 approve 而非简单 comment
- 审批后自动 merge

#### 步骤 5：部署验证

- 通过 docker compose 部署新镜像
- 重新运行 m6b-e2e-sandbox-check.ts
- 验证生产环境无回归

#### 步骤 6：文档更新

- 更新 docs/m6b-environment-spec.md 中的版本号
- 更新 docs/m6b-closure-report.md 中的"协议异构性"章节（如有变化）
- 在 CHANGELOG 中记录升级事件

### 3.3 紧急升级流程（安全 CVE 场景）

跳过步骤1提案，但必须：

- 步骤2-5 完整执行（不可跳过）
- 事后补写升级提案
- 通知所有 Workspace OWNER

---

## 4. 协议异构性结论的版本敏感性

### 4.1 M6b 当前结论（基于 2026.6.11）

```text
OpenClaw Gateway 是 Agent 执行引擎，不是通用 RPC 服务器。
- 仅暴露 health + status 两个 RPC 方法
- Channel/MCP/Device 通过 CLI 子进程管理
- 没有公开的 WebSocket RPC 用于 channel/send / mcp/list / devices/pair
```

### 4.2 假设失效场景

| 假设失效 | 影响 | 应对 |
| ---- | ---- | ---- |
| 未来版本开放 WebSocket RPC | M7 审批拦截位置需重新设计 | 监控 OpenClaw changelog，发现变化时立即重新评估 |
| 未来版本改变配置文件格式 | `gateway-client.ts` 需升级适配 | 影响面分析后回归测试 |
| 未来版本增加新 Channel 类型 | 需要新增 `ChannelType` 枚举值 + 配置适配 | 增量添加，向后兼容 |

### 4.3 监控机制

- 在 M7+ 阶段建立 OpenClaw 版本变更监控脚本
- 定期拉取 OpenClaw npm registry，对比当前生产版本
- 发现新版本时自动触发 M7 升级提案模板

---

## 5. 与 M5/M6 阶段治理边界的一致性

### 5.1 三域原则（AGENTS.md §2.1）

OpenClaw 镜像升级决策属于 OpenClaw Execution Runtime 域，但审批联动机制复用 Hermes Kernel 域的 AuditLog 基础设施，符合三域分离原则。

### 5.2 留痕原则（AGENTS.md §5）

所有审批联动操作必须写 AuditLog：

- `image.upgrade.proposed` → status="pending"（预记录）
- `image.upgrade.approved` → status="success"（审批通过）
- `image.upgrade.deployed` → status="success"（部署完成）
- `image.upgrade.rejected` → status="failed"（审批拒绝）

### 5.3 不绕过原则（AGENTS.md §1 #3）

紧急升级流程不允许跳过审批步骤；即使是高危 CVE，也必须：

- 同步部署修复
- 事后补写提案并通知 Workspace OWNER
- AuditLog 留痕说明紧急情况

---

## 6. 实施里程碑

| 里程碑 | 任务 | 交付物 |
| ---- | ---- | ---- |
| M7.1 | 审批联动基础设施 | `HighRiskOperationType` 扩展 + `requestApproval()` 实现 |
| M7.2 | OpenClaw 镜像升级流程实现 | `docker/openclaw-gateway/docker-compose.yml` PR 模板 + 自动化 CI 检查 |
| M7.3 | 容器化 e2e 验证脚本 | `scripts/openclaw-container-e2e-check.ts`（已交付，本阶段新增） |
| M7.4 | 影响分析模板 | 升级提案模板 + 影响分析 checklist |

---

## 7. 与 M6b 交付物的衔接

| M6b 交付物 | M7 衔接 |
| ---- | ---- |
| [docker/openclaw-gateway/docker-compose.yml](docker/openclaw-gateway/docker-compose.yml) | OPENCLAW_IMAGE_TAG 变更触发 M7 审批流程 |
| [scripts/openclaw-container-e2e-check.ts](scripts/openclaw-container-e2e-check.ts) | 升级 PR 必备验证步骤，CI 自动触发 |
| [gateway-client.ts](apps/web/src/lib/server/adapters/openclaw/gateway-client.ts) | execSync 调用前插入审批检查点（参见 §2.2） |
| [docs/m6b-environment-spec.md](docs/m6b-environment-spec.md) | 版本升级后必须同步更新版本号 |
| [docs/m6b-closure-report.md](docs/m6b-closure-report.md) | 协议异构性结论如失效，需在本文档附录更新 |

---

## 8. 待办与已知缺口

- [ ] M7.1 实际实现 `requestApproval()` 与 AuditLog 联动的具体代码（本文档仅定义接口）
- [ ] M7.2 设计 OpenClaw 镜像升级的 GitHub PR 模板和 CI 自动检查脚本
- [ ] M7.4 升级提案模板的具体格式（建议放在 `docs/templates/m7-upgrade-proposal-template.md`）
- [ ] 紧急升级流程的"同步部署"具体实现（PR 模板 + 自动化脚本）

---

## 9. 与空间九条最高规则的对照

| 规则 | M7 设计体现 |
| ---- | ---- |
| 规则 2（Contract-First） | 升级流程中的版本契约（OPENCLAW_VERSION / OPENCLAW_IMAGE_TAG）必须在 PR 标题中明确标注 |
| 规则 3（Runtime-First Evolution） | 升级流程本身就是 Runtime-First：先行为验证，后 PR 提交 |
| 规则 4（上游原则继承） | 通过 OpenClaw 官方 CLI 接口使用，不侵入 upstream |
| 规则 9（审计+测试） | 所有升级操作有 AuditLog 留痕，e2e 测试必跑 |

---

## 10. 引用

- [docs/m6b-closure-report.md](docs/m6b-closure-report.md) — M6b 阶段关闭报告（协议异构性结论源头）
- [docs/m6b-environment-spec.md](docs/m6b-environment-spec.md) — M6b 环境规格（含 OpenClaw 版本锁定）
- [docker/openclaw-gateway/docker-compose.yml](docker/openclaw-gateway/docker-compose.yml) — 部署契约核心
- [scripts/openclaw-container-e2e-check.ts](scripts/openclaw-container-e2e-check.ts) — 容器化 e2e 验证脚本

---

## 追溯性说明（M10 关闭时 Audit 1 标准复核，2026-07-06）

> 复核方法：按 L1/L2/L3 标准（m5-closure-report.md §4），先查本文件性质再评措辞
> 复核人：Claude（M10 实现工程师）
> 性质：M10 收尾前交付的措辞复核

### 本文件性质

**m7-feature-spec.md 是一份 `feature-spec`（特性规格），不是 `closure-report`（关闭报告）**。它定义 M7 的审批联动接口、流程规范、实施里程碑，但第 8 节明确写了：

> - [ ] M7.1 实际实现 `requestApproval()` 与 AuditLog 联动的具体代码（本文档仅定义接口）
> - [ ] M7.2 设计 OpenClaw 镜像升级的 GitHub PR 模板和 CI 自动检查脚本

这四个未勾选的待办项说明**作者自己承认这份文档是规格层面（L1 代码 + L1 规格），不是已完成的生产集成（L3）**。

### 复核结论

**无 L2/L3 措辞混淆**。本文件作为 feature-spec 的定位清晰——它说的是"应该怎样做"，而非"已经怎样做"。第 8 节未勾选待办清单本身就是最诚实的完成度声明。

唯一的措辞建议：第 11 行 "M6b 阶段实现了 OpenClaw Gateway 2026.6.11 的本地接入和容器化部署" 中的 "实现了" 指的是 M6b 的交付物（code exists + tests pass = L2），在 feature-spec 语境下可以接受——这是引用前置阶段的结论，而非本阶段自评。