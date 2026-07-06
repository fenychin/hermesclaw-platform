# M10 阶段前置说明与订正记录

> 日期：2026-07-06
> 阶段：M10（本地沙盒验收 → Canary 上线，最终收口）
> 性质：任务1（架构现状确认）的产出物 + M9 报告笔误订正 + 数据库性质说明
> 撰写人：Claude（实现工程师）

---

## 1. 目的

本文件是 M10 阶段开篇的诚实度声明。在动手编写任何 Docker Compose / Canary / Runbook 之前，必须先把以下三类事实摆到桌面上，避免基于错误假设构造"本地能跑但生产不成立"的配置：

1. **M9 关闭报告中的两处笔误订正** —— 关系到数据库方言与历史 migration 状态的描述准确性。
2. **`hermesclaw_dev` 数据库性质** —— 关系到 M9 "结构一致性验证" 是否能间接证明生产库。
3. **架构现状确认结论**（hermes-agent 部署形态 + OpenClaw CLI 跨容器通信）—— 这是任务1 的产出，也是任务2-7 的前置依赖。

---

## 2. M9 报告笔误订正

### 2.1 笔误 1："SQLite 语法"

**原说法（用户转述）**：M9 关闭报告称"历史 migration 严重损坏（SQLite 语法、重复 baseline）"。

**实际情况**：

| 数据点 | 实际情况 |
|--------|----------|
| `prisma/migrations/migration_lock.toml` | `provider = "postgresql"`（已确认） |
| 历史 12 个 migration 文件的方言 | **MySQL 方言**（`DATETIME`、`DEFAULT CURRENT_TIMESTAMP` 无精度、FK 创建顺序隐式依赖 MySQL 行为） |
| 是否涉及 SQLite | **否**。仓库里 seed 脚本有 `PrismaBetterSqlite3` 的 import 残留（`prisma/seed-*.ts`），但运行时 PG 路径（`apps/web/src/lib/prisma.ts`）已统一为 `PrismaPg`，SQLite 仅是历史脚本里的残留引用 |
| 实际部署目标 | PostgreSQL（Prisma schema `provider = "postgresql"`，Dockerfile/Compose 一致） |

**订正**：M9 报告应改为"历史 migration 文件使用 MySQL 方言，无法在 PostgreSQL 上重放"，**不涉及 SQLite**。

**依据来源**：
- `docs/m85-migration-baseline-decision.md` 第 1.1 节明确写"12 个 migration 文件用 MySQL 语法"
- `scripts/fix-migration-datetime.mjs` 是 M8.5 阶段修复脚本，将 `DATETIME` 批量替换为 `TIMESTAMP(3)`，目标是把 MySQL 方言转成 PG 方言，与 SQLite 无关
- `prisma/migrations/migration_lock.toml:3` 实际值 `provider = "postgresql"`

### 2.2 笔误 2："重复 baseline"

**原说法**：M9 关闭报告称"重复 baseline"。

**实际情况**：M8.5 交付物 `prisma/migrations/20260705120000_m85_baseline_fix/migration.sql`（2602 行）是**唯一一个**全新环境可重放的基线 SQL。已通过 `m85_baseline_idempotent_v2` 数据库验证过：
- 全新空 DB + 仅 `m85_baseline_fix` 在 migrations 目录 + `migrate deploy` → `All migrations have been successfully applied` ✅
- 二次 `migrate deploy` → `No pending migrations to apply.`（幂等）✅

**重复 baseline 这一说法与 M8.5 决策文档不一致**，应理解为 M9 报告作者笔误，或将"12 个旧 migration 文件 + 1 个 baseline 共存"误描述为"重复 baseline"。

**订正**：M9 报告应改为"12 个旧 MySQL 方言 migration 文件与 1 个 PG 兼容 baseline 共存（baseline 是新环境唯一可重放起点，旧文件仅作审计记录）"。

**依据来源**：
- `docs/m85-migration-baseline-decision.md` 第 3 节"12 个旧 migration 文件的角色"明确划清边界
- `prisma/migrations/` 目录 `ls` 实测仅 1 个 baseline 目录（`20260705120000_m85_baseline_fix`），无重复

### 2.3 订正结论汇总

| 维度 | M9 报告原说法 | 准确说法 |
|------|-------------|----------|
| 方言归属 | "SQLite 语法" | **MySQL 方言**（PG 不可重放） |
| Baseline 数量 | "重复 baseline" | **单一 baseline**（`m85_baseline_fix`，2602 行 PG 兼容），12 个旧文件仅作审计记录 |
| SQLite 角色 | （暗示 SQLite 是问题根源之一） | **零运行时相关性**；仅 seed 脚本残留 import 引用 |

> **此订正纳入 M10 关闭报告附录**，不另起 M9.1 patch。

---

## 3. `hermesclaw_dev` 数据库性质

### 3.1 当前数据库拓扑

通过 grep 实证，仓库内与 `hermesclaw_dev` 相关的 5 处引用全部为**PostgreSQL 连接字符串**：

```
scripts/m4-backfill-sessions.ts:157  connectionString: process.env["DATABASE_URL"] ?? "postgresql://localhost:5432/hermesclaw_dev"
prisma/seed-utils.ts:19-27         default databaseUrl: 'postgresql://localhost:5432/hermesclaw_dev'
apps/web/src/lib/prisma.ts:17      connectionString ?? "postgresql://localhost:5432/hermesclaw_dev"
apps/web/list_tables.cjs:3         Pool connectionString 'postgresql://postgres:postgres@localhost:5432/hermesclaw_dev'
```

### 3.2 与其他数据库名的关系

| 数据库名 | 用途 | 性质 | 来源依据 |
|---------|------|------|---------|
| `hermesclaw_dev` | 本地开发 default / seed fallback / list_tables 调试 | **本地开发库**（PG） | apps/web/src/lib/prisma.ts fallback |
| `hermesclaw_test` | 自动化测试 | 本地测试库 | `tests/helpers/test-db.ts` |
| `hermesclaw_m85_idempotent_v2` | M8.5 baseline 幂等性验证专用 | 一次性验证库 | m85-migration-baseline-decision.md §4.2 |
| `hermesclaw`（docker） | Docker Compose 启动的 PG 实例默认 DB 名 | Docker 本地库 | docker/docker-compose.yml |
| **生产库** | **尚未创建** | 无 | pre-deploy-checklist.md §5.1 全部 P0 待办未勾选 |

### 3.3 关键结论

- `hermesclaw_dev` ≠ 生产镜像，≠ 生产子集，≠ 生产 dump。
- 它是**本地开发 fallback DB 名**，是 PG 上的一个普通 database，承担：dev 启动时的 fallback 连接、seed 脚本默认目标、`list_tables.cjs` 调试脚本。
- 它**与生产库的关系为零** —— 生产库尚未创建，pre-deploy-checklist 中 Vercel Postgres 待办全部未勾选（`docs/pre-deploy-checklist.md:51-52`）。
- 因此 **M9 的"结构一致性验证"无法间接证明生产库**。验证只对 `hermesclaw_dev` 这一个本地 PG 实例成立；生产库启用前的强制检查项（`m85-migration-baseline-decision.md` §5.2）必须独立完成，包括 `prisma db pull` + diff 验证。

> **生产库未启用**这一前提是 M10 验收标准 4 的核心约束：Canary 阶段没有真实生产流量，无法收集"错误率<5%、成功率>90%"的真实运行数据。M10 任务清单的验收要求"如实说明当前无法进行真实生产 Canary 的原因（如尚无真实生产流量），并给出替代验证方案"——这与本文档结论完全对齐。

---

## 4. 架构现状确认（任务1 产出）

### 4.1 Hermes Agent 部署形态

**确认结论：从未真正 Docker 化，迄今仍以裸进程 child_process.spawn 方式运行。**

证据链：

| 证据 | 位置 | 关键事实 |
|------|------|----------|
| `ProcessProvisioner` 类 | [process-provisioner.ts](packages/hermes-runtime-pool/src/process-provisioner.ts) | `import { spawn, execSync, type ChildProcess } from "child_process"`，spawn 启动 `hermes -p {profile} mcp serve` |
| 文件头注释自述 | [process-provisioner.ts:17-23](packages/hermes-runtime-pool/src/process-provisioner.ts#L17-L23) | "无 CPU/内存硬限制（未使用 cgroups/Docker --cpus/--memory），资源配额依赖操作系统默认调度。**生产化需迁移到容器化方案（M9+）**" |
| 沙盒部署方式 | `m6b-environment-spec.md` §"对比 M5 沙盒" | `D:\Users\frankfeny\Desktop\hermes-agent-sandbox\.venv\Scripts\hermes.exe`（Python venv wrapper） |
| 当前 Dockerfile | [docker/Dockerfile](docker/Dockerfile) | **无 Hermes 安装步骤**；仅 `npm install -g openclaw@2026.6.11`，Hermes 在镜像内**不可用** |
| 当前 docker-compose | [docker/docker-compose.yml](docker/docker-compose.yml) | **无 `hermes-agent` 服务**；只有 `postgres` + `app`，且 `app` 内 spawn 调用未配置 `HERMES_BIN` |
| Adapter 版本号 | [adapter-config.ts:11](apps/web/src/lib/server/config/adapter-config.ts#L11) | `hermes.version = '0.3.2'`（实际是 `apps/web` 适配层抽象版本号，与上游 Hermes Agent v0.17.0 不对应） |

**结论**：
- M5 冻结的"Hermes Agent v0.17.0"目前**只在 host Python venv 中存在**（`hermes-agent-sandbox/.venv`），未被打包成容器镜像。
- 当前 `docker/Dockerfile` 在应用镜像构建时**完全没有安装 Hermes Agent**，意味着现有的 docker-compose.yml 即使启动成功，`apps/web` 内通过 `ProcessProvisioner` 调起的 `spawn("hermes", ...)` 也会立即失败（找不到二进制）。
- 这是一个**之前从未被发现的真实性 gap**——`docker/docker-compose.yml` 看起来配置完整，实际上**缺失 Hermes Agent 这一关键服务**，跑起来根本无法完成 M5 的 Hermes 真实会话验证。

**M10 任务2必须解决的硬骨头**：
1. 在 `docker/Dockerfile` 中增加 Hermes Agent 安装步骤（Python venv 或 `pip install hermes-agent==0.17.0` 或 uv 工具链）。
2. 决定部署形态（二选一）：
   - **方案 A**：把 Hermes Agent 装到 `apps/web` 容器内（继续 child_process.spawn），简单但失去隔离，违背 M5 隔离契约第 6.6 节"生产化需迁移到容器化方案"。
   - **方案 B**：把 Hermes Agent 拆成独立容器 `hermes-agent` 服务，应用容器通过 MCP stdio over TCP / HTTP 包装层与它通信。架构清晰但需要新增 transport adapter。
3. **M10 阶段建议采用方案 B**（独立容器），因为 M5 隔离契约已经明确写了"生产化需迁移到容器化方案"，继续留在主进程内会重复债务。

### 4.2 OpenClaw Gateway CLI 跨容器通信

**确认结论：当前 `gateway-client.ts` 完全依赖 CLI 子进程调用，跨容器后不成立；必须重新设计传输层。**

证据链：

| 证据 | 位置 | 关键事实 |
|------|------|----------|
| 客户端实现 | [gateway-client.ts:361-425](apps/web/src/lib/server/adapters/openclaw/gateway-client.ts#L361-L425) | 全部 RPC 通过 `spawnSync(this.cliPath, args, ...)` 执行独立 `openclaw` CLI 子进程 |
| 文件头自述 | [gateway-client.ts:108-118](apps/web/src/lib/server/adapters/openclaw/gateway-client.ts#L108-L118) | "本模块所有'RPC'调用（health / status / channels / mcp / devices）均通过 child_process.spawnSync 启动独立的 openclaw CLI 子进程完成。不存在 WebSocket 长连接" |
| 当前 Docker 配置 | [docker/Dockerfile:12](docker/Dockerfile#L12) | `RUN npm install -g openclaw@2026.6.11` 在应用镜像内安装 CLI，CMD 启动 `openclaw gateway run` |
| 当前 docker-compose | [docker/docker-compose.yml:39](docker/docker-compose.yml#L39) | `OPENCLAW_GATEWAY_URL: ws://127.0.0.1:18789`（loopback，假设 Gateway 与应用同容器） |
| 历史 OpenClaw 独立 compose | [docker/openclaw-gateway/docker-compose.yml](docker/openclaw-gateway/docker-compose.yml) | 独立容器 `openclaw-gateway` 服务（ghcr.io/openclaw/gateway:2026.6.11-e085fa1），但**与 `apps/web` compose 是分离的两份文件**，未合并 |
| WebSocket 握手协议 | `m6b-environment-spec.md` §"WebSocket 握手流程" | OpenClaw Gateway 用 `connect.challenge` 握手，裸 ws 客户端无法接入 |
| `gateway-client.ts` 弃用声明 | [gateway-client.ts:329-333](apps/web/src/lib/server/adapters/openclaw/gateway-client.ts#L329-L333) | `onGatewayEvent` / `offGatewayEvent` 为空操作，标注"M7+ WebSocket 直连实现" |

**结论**：
- 把 OpenClaw Gateway 拆成独立容器后，`apps/web` 容器内的 `spawnSync("openclaw", ["gateway", "call", "health", "--json"])` 会立即失败：`spawn` 找不到 `openclaw` 二进制（它装在另一个容器里）。
- 即使通过 volume bind-mount 把 `openclaw` 二进制共享出来，仍然无法工作：CLI 调用结果会包含 Gateway 容器内的状态目录路径（如 `/root/.openclaw/openclaw.json`），这部分状态在独立容器内才是真相，CLI 调用方所在的容器读不到。
- 当前 HTTP Gateway API 仅暴露了 `health` / `status` 两个 RPC（`m6b-environment-spec.md` §"协议异构性"），其他 Channel/MCP/Device 管理必须走 CLI。
- 因此 M10 阶段必须**重新设计这一层通信方式**。三个候选方案：

| 候选方案 | 优点 | 缺点 | 评估 |
|---------|------|------|------|
| **C1：把 OpenClaw 装回应用容器**（回滚到 docker-compose.yml 现状） | 改动最小，保留 spawnSync CLI Bridge | 违背"M6b 独立容器化"方向；隔离差；token 状态分散 | **不推荐**（与 M6b 决议冲突） |
| **C2：openclaw-gateway 容器暴露 HTTP 转发层**（新增 `openclaw-call-http` 适配器，把 CLI 调用转成 HTTP 调用） | 保持 spawnSync API 形态，应用层零改动；隔离清晰 | 需要新增 OpenClaw 官方 HTTP 代理服务（OpenClaw 自身不提供）；自研代理偏离上游原则 | **不推荐**（增加维护面） |
| **C3：openclaw-gateway 容器继续提供 CLI，但 apps/web 通过 docker exec 进入容器内执行命令** | 完全保真 CLI 行为 | docker exec 跨容器执行需要 privileged 或 docker socket 挂载（违反 12-factor 原则）；信号传递复杂；网络不再是单一平面 | **不推荐**（违背容器安全原则） |
| **C4：openclaw-gateway 容器暴露 WebSocket + 客户端实现完整 connect.challenge 握手** | 与上游官方协议对齐；事件推送可启用；无状态文件跨容器问题 | 需要实现握手协议（`m6b-environment-spec.md` 已确认 Node.js 裸 ws 客户端无法直接接入）；Client 类要完全重写；M7+ 阶段才规划的 WebSocket 直连提前到 M10 完成 | **推荐**（符合"上游原则继承"+ "事件驱动模型"，且 M7+ 本身就计划升级） |
| **C5：openclaw-gateway 容器暴露 HTTP REST（要求 OpenClaw 官方支持 HTTP API）** | 简单 | OpenClaw 2026.6.11 不提供 HTTP API（仅 WebSocket） | **不可行** |

**M10 阶段建议采用 C4**：实现 OpenClaw WebSocket 直连 + `connect.challenge` 握手，把 `gateway-client.ts` 从 CLI Bridge 升级为 WS Client。这样：

1. OpenClaw Gateway 真正独立容器化（达成 M6b 决议）。
2. 解决"spawnSync 在独立容器内找不到二进制"的架构硬伤。
3. 顺便启用 `onGatewayEvent` 事件推送（gateway-client.ts:329 已标注 M7+ 实现的空操作），为 Canary 阶段的事件流采集铺路。
4. 不用自研代理层，符合 §2.2 节"通过公开的 CLI/HTTP/WebSocket/MCP 接口完成"。

**实施前置**：需要阅读 OpenClaw 源码 `openclaw-sandbox/` 锁定 `connect.challenge` 协议字段（nonce 长度、ts 容忍窗口、token 注入位置）。如果协议存在 token 校验逻辑（如 HMAC），需要把 OPENCLAW_GATEWAY_TOKEN 通过 env 注入到客户端。

---

## 5. 任务1 后续动作清单（不立刻执行，等用户授权）

| 任务 | 阻塞依赖 | 风险 |
|------|----------|------|
| 任务2 docker-compose.yml | 必须先解决 hermes-agent 镜像（方案 A/B）+ OpenClaw 通信（C4）后才能开始 | 如果直接编造 hermes-agent 镜像或保留 spawnSync 跨容器写法，会得到"本地能跑但生产不成立"的配置 |
| 任务3 容器化迁移自动化 | 依赖任务2确定的应用镜像 + Compose 拓扑 | — |
| 任务4 沙盒冒烟测试 | 依赖任务2/3 完成的真实栈；当前无任何真实栈可测 | — |
| 任务5 Canary 部署 | 依赖任务6 的 Incident 联动设计 | — |
| 任务6 Rollback 与 Incident 联动 | 可基于现有 `RuntimeIncident` schema（已确认存在）独立设计 | — |
| 任务7 Runbook | 依赖任务2-6 全部完成 | — |

---

## 6. 已知限制持续关注清单（M0-M10 累计，Canary 上线时仍未解决）

按 AGENTS.md §14 G项要求，以下已知缺陷**没有在 Canary 上线前消失**，需在生产运行期间持续监控：

| 缺陷 | 来源 | 现状 | Canary 期应对 |
|------|------|------|---------------|
| Device Pairing 真实硬件测试缺口 | M6b 已知缺陷表 | 仅 CLI list 接口验证，未走真实扫码→配对→授权链路 | Canary 期若涉及移动端触发的 Channel 操作，先在 staging 完成 |
| OpenClaw WebSocket 真实握手未实现 | M6b 已知缺陷 #1 | 当前是 CLI Bridge，"M7+ 实现"标记 | **M10 任务1 已确认必须解决**（C4 方案），否则跨容器架构不成立 |
| Hermes Agent 未容器化 | M5 隔离契约第 6.6 节预留 | 仍是 Python venv + child_process.spawn | **M10 任务1 已确认必须解决**（方案 B），否则应用容器内 spawn 立即失败 |
| 生产库尚未创建 | pre-deploy-checklist P0 全未勾选 | 无生产流量、无真实 Canary 数据 | 按 M10 验收标准 4，**如实说明**当前无法进行真实生产 Canary，给出 staging 替代验证方案 |
| M9 报告笔误 | 本文档 §2 | 数据库方言、baseline 数量描述不准确 | 已在本文件订正；M10 关闭报告附录引用本文档 |
| Channel 凭据无真实 Telegram/WhatsApp Bot Token | M6b 已知缺陷 #2 | CLI bridge 接口已验证但未走通真实消息 | Canary 期间如启用 Channel 消息收发，需提前注入凭据 |
| OpenClaw Gateway `auth=none` 用于本地开发 | M6b 部署契约 | docker-compose.yml `--auth none` | **M10 已修复**：改为 `--auth token` + env-only token 注入 |
| **M6b/M7 关闭报告措辞复核** | Audit 1 L1/L2/L3 标准 | ✅ **已完成**（M10 关闭前交付，非待办）。m6b-closure-report.md 追溯性说明: 无 L2/L3 混淆，风险表 E 为最佳实践。m7-feature-spec.md 追溯性说明: 是 feature-spec 非 closure-report，§8 未勾选待办已自我声明为规格级 | 已闭合，不再列为待办 |

---

## 7. 引用

- [docker/docker-compose.yml](docker/docker-compose.yml) — 当前应用 compose（缺 hermes-agent）
- [docker/Dockerfile](docker/Dockerfile) — 当前应用镜像（无 hermes 安装）
- [docker/openclaw-gateway/docker-compose.yml](docker/openclaw-gateway/docker-compose.yml) — M6b 遗留的独立 OpenClaw compose（未合并）
- [apps/web/src/lib/server/adapters/openclaw/gateway-client.ts](apps/web/src/lib/server/adapters/openclaw/gateway-client.ts) — 当前 CLI Bridge 客户端
- [packages/hermes-runtime-pool/src/process-provisioner.ts](packages/hermes-runtime-pool/src/process-provisioner.ts) — 当前 Hermes Agent spawn 实现
- [docs/m6b-closure-report.md](docs/m6b-closure-report.md) — M6b 关闭报告（协议异构性结论源头）
- [docs/m6b-environment-spec.md](docs/m6b-environment-spec.md) — M6b 环境规格
- [docs/m85-migration-baseline-decision.md](docs/m85-migration-baseline-decision.md) — M8.5 baseline 决策（方言与 baseline 单点来源）
- [docs/m7-feature-spec.md](docs/m7-feature-spec.md) — M7 审批联动 + 镜像版本控制
- [apps/web/src/lib/prisma.ts](apps/web/src/lib/prisma.ts) — HermesClaw 当前 PG 客户端
- [prisma/migrations/migration_lock.toml](prisma/migrations/migration_lock.toml) — provider 实证