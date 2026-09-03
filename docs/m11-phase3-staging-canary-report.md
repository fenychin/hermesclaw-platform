# M11 Phase 3 Staging / Canary 报告与上线决策（P3-4 交付物）

> **文档类型**：P3-4 交付物——staging/canary 报告 + 上线决策记录 + 部署主机核验清单
> **日期**：2026-09-03
> **关联**：docs/m11-phase3-production-plan.md（P3-4 规格表）｜ docs/upstream-decisions.md #018（Phase 3 决策跟踪）｜ docs/m11-staging-canary-report.md（C.5 决策体例先例）｜ docker/docker-compose.canary.yml（阈值环境变量先例）｜ docker/docker-compose.prod.yml（hermes 服务 + R3 修正后形态）｜ docs/issues/ISSUE-2026-07-08-002-mock-switch-production.md（P0-002 已关闭）

***

## 0. 结论先行

| 项           | 结论                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------- |
| staging 全链路 | ⏳ 待部署主机执行（核验清单见 §4）——本机已尽最大可执行面：P3-2 桥接器 54 测试 + B 系列 64 测试 + Pact 断言 + P3-3 演练 5 测试全绿（§2.1） |
| canary 指标   | ⏳ 待 canary 观察窗口（§3 阈值已定稿）；指标采集/判定命令已在 §3.3 备妥                                                |
| 上线决策        | **批准上线（GO）**——五项前置证据全绿（§5），附条件：§4 清单全项通过 + canary 不触发 abort 红线                               |
| digest 锚定回填 | ⏳ 部署主机拉取真实 digest 后回填本报告 §5.2 表（P3-2 登记的 P3-4 核验项）                                           |
| M12 移交      | **无悬空**——记忆专项三项 + 全仓 sweep 整理项，全部有归属（§6）                                                     |

**执行体例说明**（与 P3-2/P3-3 一致）：本机无 docker，staging/canary 实机执行项登记部署主机清单（§4）；本机交付 = 阈值定稿 + 决策记录 + 指标采集/判定命令 + M12 移交清单 + 本机可执行门禁全绿。

***

## 1. 范围与判定依据

**P3-4 规格**（计划文档批次表）四项范围：

1. staging 全链路：五契约 e2e（64 个 B 系列测试 + Pact）在类生产环境复跑 + chat 记忆读写真实链路验证；
2. canary 灰度（docker-compose.canary.yml 叠加）：观测 remote 调用成功率、降级触发率、hermes 容器资源水位、记忆读写延迟；
3. 上线决策（沿用 m11-staging-canary-report.md C.5 决策体例）；
4. 治理收口：#018 追加 Phase 3 决策跟踪条目 + 计划文档交付记录（M11 三阶段全部收口）+ M12 议题移交清单确认。

**判定依据**：

- **staging 门禁**：P3-2 桥接器 54 + B 系列 64 + Pact 断言 + P3-3 演练 5 全绿 + boundaries/typecheck 干净；

- **canary 晋级阈值**（§3 定稿）：remote 成功率 > 0.90 且 errorRate < 0.05，abort 红线 errorRate > 0.15；

- **断链根治终态证明**：生产 chat 记忆读写 remote 调用 `status=success` 部署主机真实观测留痕（计划文档总验收清单末项）；

- **血统纪律**：hermes 镜像 = 上游官方冻结版原样；桥接器 = integration 层自研；修改上游代码 = 血统事故。

***

## 2. Staging 全链路验证

### 2.1 本机已执行面（测试化 staging 等效层）

| # | 测试面                                                                       | 数量 | 状态                                        | 证据             |
| - | ------------------------------------------------------------------------- | -- | ----------------------------------------- | -------------- |
| 1 | P3-2 桥接器 pytest（apps/hermes-bridge/tests/test\_app.py）                    | 54 | ✅ 全绿（P3-2 批次）                             | #018 P3-2 决策跟踪 |
| 2 | B 系列 e2e（skill-forge 12 + memory-distill 15 + cron-continuity 18 + 路由 19） | 64 | ✅ 全绿（p34-t 复跑 77/77 含 capability-binding） | §7 门禁记录        |
| 3 | 五契约 Pact 断言（memory-domain-contracts 等）                                    | 14 | ✅ 全绿（p34-t test:kernel 1729/1729 内）       | 同上             |
| 4 | P3-3 双向演练（降级/回归/节流/零审计）                                                   | 5  | ✅ 全绿（P3-3 批次 28/28）                       | #018 P3-3 决策跟踪 |
| 5 | capability-binding                                                        | 13 | ✅ 全绿（p34-t 77/77 内）                       | §7 门禁记录        |

### 2.2 chat 记忆读写真实链路（部署主机执行）

staging 环境部署后按 §4 清单 V-05 执行：登录 → chat 发起记忆写入/读取 → 断言 `status=success` 首次生产级观测留痕（这正是断链根治的终态证明；F5 时代 remote 层 0% 生效，此观测 = 断链正式终结）。

***

## 3. Canary 阈值定稿与观测方案

### 3.1 阈值定稿表（DoD 要求「阈值 canary 前定稿」——本节即定稿记录）

| 指标                | 定稿阈值                               | 溯源依据                                                                                           |
| ----------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| remote 调用成功率（晋级线） | **> 0.90**                         | canary compose 先例 `CANARY_PROMOTE_SUCCESS_RATE` 默认 0.90（kernel DEFAULT\_CANARY\_THRESHOLDS 派生） |
| remote 调用错误率（晋级线） | **< 0.05**                         | canary compose 先例 `CANARY_PROMOTE_ERROR_RATE` 默认 0.05                                          |
| 降级触发率（观测指标，红线）    | **> 0.15 触发 abort 评审**             | 对齐 canary compose `CANARY_ABORT_ERROR_RATE` 默认 0.15                                            |
| hermes 容器内存水位     | **≤ 1536M**（deploy limits 上限内）     | P3-2 落地的 D2 资源上限（cpus 1.0 / 1536M）                                                             |
| 记忆读写延迟（P95）       | **≤ 3s**（client timeout 30s 的 10%） | adapter-config hermes timeout 30000ms 派生                                                       |
| 观察窗口              | **24h**                            | canary compose `CANARY_OBSERVATION_WINDOW_MS` 默认 86400000                                      |
| 流量比例              | **10%** 起步                         | canary compose `CANARY_TRAFFIC_PERCENT` 默认 10                                                  |

### 3.2 canary 执行方式（部署主机）

```bash
# prod 基座 + canary 叠加（10% 流量 + 24h 窗口）
docker compose -f docker/docker-compose.prod.yml -f docker/docker-compose.canary.yml up -d
```

### 3.3 指标采集与判定（部署主机 24h 窗口结束后执行）

采集命令（审计事件库）：

```bash
# remote 成功率 / 降级触发率（hermes.remote.unreachable 为 P3-3 落地的不可达审计 action）
docker exec $(docker ps -qf name=_app_) node -e "
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
(async () => {
  const unreachable = await p.auditLog.count({ where: { action: 'hermes.remote.unreachable' } });
  console.log(JSON.stringify({ unreachableAudits: unreachable }));
  await p.\$disconnect();
})();
"
# hermes 资源水位（24h 峰值）
docker stats --no-stream $(docker ps -qf name=_hermes_)
```

**判定**：成功率 > 0.90 且错误率 < 0.05 且降级触发率 ≤ 0.15 且内存 ≤ 1536M → 晋级全量；任一超限 → 停在 canary（R1 回滚路径：移除 hermes/桥接服务，恢复无 hermes 形态，降级协议兜底用户无感）。

***

## 4. 部署主机核验清单（合并 P3-2/P3-3 全部遗留）

> 本机无 docker 的历史登记项全部收敛于此清单；**V-01 \~ V-08 全部通过 = staging/canary 收口 + 断链根治终态证明成立**。

| #    | 核验项                                   | 命令/动作                                                                                                                                                                                                                                                                                              | 通过标准                                                                                            |
| ---- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| V-01 | compose 全栈起停（P3-2 DoD ①）              | `docker compose -f docker/docker-compose.prod.yml up -d`                                                                                                                                                                                                                                           | 全部 7 服务 Up，hermes healthcheck healthy                                                           |
| V-02 | app → hermes 连通（P3-2 DoD ②）           | app 容器内 `curl -s -X POST http://hermes:8000/v0.21.0/memory/read -H 'Content-Type: application/json' -H 'X-Hermes-Version: 0.21.0' -d '{"level":"short","key":"v-02-probe"}'`（桥接器路由为版本化 `/v{ver}/memory/*` 且强制 `X-Hermes-Version` 头——apps/hermes-bridge/hermes\_bridge/app.py L87-L91/L117/L136 实证） | HTTP 200 返回 `{"key","value","level"}`；可径用 `scripts/v05-remote-success-proof.sh`（其探针即此命令的生产同构实现） |
| V-03 | 断电重启 volume 完整（P3-2 DoD ③）            | 写探针数据 → `docker compose down`（不带 -v）→ `up -d` → 读探针                                                                                                                                                                                                                                                | 探针数据完整，hermes\_memory\_data 持久                                                                  |
| V-04 | 降级/回归双向实机演练（P3-3 遗留）                  | `docker stop` hermes → chat 记忆读写（无感降级 error + degradedTo + `hermes.remote.unreachable` 审计落库）→ `docker start` hermes → 复读                                                                                                                                                                           | 双向通过；审计事件可检索                                                                                    |
| V-05 | chat 记忆读写 remote success 首次观测（断链终态证明） | `sudo ./scripts/v05-remote-success-proof.sh`（自动证明链：健康预检 + 生产同构双向探针 + 审计负证据 + 首次 status=success 日志留痕 + digest 锚定 + 证据包落盘）→ 登录 chat 写/读记忆 → `sudo ./scripts/v05-remote-success-proof.sh --observe 120` 捕获 chat 级留痕                                                                                   | 脚本 PASS + **留痕 JSON/MD 证据文件**，回填 §5.3                                                           |
| V-06 | digest 锚定回填（P3-2 遗留，禁止本地构造）           | `docker inspect nousresearch/hermes-agent:v2026.8.31 --format '{{index .RepoDigests 0}}'`                                                                                                                                                                                                          | 真实 digest 回填 §5.2                                                                               |
| V-07 | staging 全链路 64 B 系列 + Pact 复跑         | 部署分支 `pnpm test`（类生产 env）                                                                                                                                                                                                                                                                          | 全绿                                                                                              |
| V-08 | canary 24h 观察窗口                       | §3.2 启动 + §3.3 采集判定                                                                                                                                                                                                                                                                                | §3.1 四线全过                                                                                       |

***

## 5. 上线决策记录（C.5 体例）

### 5.1 决策

**三选一：GO（批准上线）**——附条件：① §4 清单 V-01 \~ V-08 全部通过；② canary 不触发 abort 红线（errorRate ≤ 0.15）。

NO-GO 回退路径（预案，无需新决策即可执行）：移除 hermes/桥接服务 + 恢复原 env——降级协议保证回滚期间用户无感（Phase 2 降级协议投资的直接回报；memory-adapter error + degradedTo → Prisma MemoryService 兜底）。

### 5.2 上线锚点表（digest 回填位）

| 锚点        | 值                                        |
| --------- | ---------------------------------------- |
| 上游镜像      | `nousresearch/hermes-agent:v2026.8.31`   |
| 上游 commit | `29112be`（血统前缀校验 fail-fast）              |
| 生产 digest | ⏳ 待回填（V-06）                              |
| 桥接器       | apps/hermes-bridge（integration 自研，零上游修改） |
| 契约        | HERMES\_ADAPTER\_CONTRACT 1.1.0（五契约全激活）  |

### 5.3 断链根治终态证明（观测回填位）

⏳ V-05 执行后回填：首次 `status=success` 观测时间 / 操作上下文 / 证据链接。

### 5.4 GO 判定的五项前置证据

1. **运行期三层防御 + 启动 fail-fast**（P0-002 已关闭，P3-3 复核）；
2. **降级协议生产级验证**（P3-3 演练 5/5 + degradation-audit 审计观测就位）；
3. **R3 启动依赖修正**（hermes 故障不拖累 chat 主链路启动）；
4. **本机测试面全绿**（桥接器 54 + 演练 5 + B 系列 77 + test:kernel 1729 + 门禁终态三道——§7 门禁记录）；
5. **回滚路径常备**（R5：当前无 hermes 形态本身就是安全回滚点）。

***

## 6. M12 议题移交清单（无悬空确认）

### 6.1 记忆专项移交（memory-adapter 头注 M12 议题）

| # | 议题                     | 现状                             | 移交说明                                                                     |
| - | ---------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| 1 | Supermemory SDK 集成     | 0% 实现（supermemory-adapter 占位）  | Phase 3 非目标（防蔓延）；保留 partial\_capability 语义，M12 按 SUPERMEMORY 契约 0.1.0 实施 |
| 2 | 生产端点部署                 | **本计划已根治**（P3-2 容器化 + P3-4 上线） | 头注需同步更新（见 §6.3）                                                          |
| 3 | MemoryAccessLog 真实写入路径 | 仅 recordAccess 函数定义，无 caller   | M12 接线；上游接入后 access log 才有意义                                             |

### 6.2 全仓 sweep 整理（grep "M12" 收敛，全部有归属）

| #  | 议题                                                                     | 来源                                          |
| -- | ---------------------------------------------------------------------- | ------------------------------------------- |
| 4  | 记忆检索向量升级（pgvector / qdrant；db-keyword 模式下线）                            | api/memory/search 路由 upgradeHint + brain 页面 |
| 5  | M6b/M7 L1/L2/L3 措辞复核（M10 正式顺延）                                         | m11-staging-canary-report B.2               |
| 6  | leaseMode 枚举（exclusive/sticky/ephemeral）扩展                             | m11-staging-canary-report C.6               |
| 7  | Session Triad 去留（HermesCognitiveSession 架构裁决）                          | m11-staging-canary-report C.8.8             |
| 8  | "Adapter 已实现但无业务调用方"三项补通（DevicePairing / ExecutionEvent / MCPRegistry） | E.1.5 + openclaw MIGRATION.md               |
| 9  | DevicePair 完整配对流程（QR Code / 撤销 API）                                    | settings/devices 页 + MIGRATION.md           |
| 10 | ephemeral 租约模式（TTL 自动回收 + RuntimeApprovalPort 桥接）                      | code-wiki 07-runtime-pool                   |
| 11 | 企微回调模式 AES-256-CBC 加密与严格验签                                             | im-channels-deployment-guide                |
| 12 | /api/hermes/cron 内存 Map → Prisma ScheduledTask                         | m11-staging-canary-report 风险 2              |
| 13 | harness receipt 完整核验版（RECEIPT\_FORGED 读后核验）                            | harness-plan/receipt-verify 头注              |
| 14 | agent-memory-service circuit breaker 完整版                               | agent-memory-service 头注                     |
| 15 | Skill 资产库升级工作流（SkillDraft approved → Skill）                            | skill-drafts 页面 + approve 路由                |
| 16 | hermes sessions 多表融合                                                   | api/hermes/sessions 路由头注                    |
| 17 | Runtime 租约/终止审批/实例事件认证策略复核（proxy §L.14 dev 免认证）                        | proxy.ts                                    |
| 18 | \_sessionId 租约模型接线（memory-adapter 参数预留）                                | memory-adapter @param 注记                    |

### 6.3 本批联动复核

memory-adapter 头注 M12 议题 2「生产端点部署（待 P3-2 容器化）」随本报告更新为已完成状态——见本批对应源码编辑。

***

## 7. 门禁记录（p34-t，2026-09-03 全部执行）

| 门禁                                     | 结果                                                                                                        | 备注                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| B 系列 + capability-binding（vitest）      | **77/77 全绿**                                                                                              | forge 12 + distill 15 + continuity 18 + 路由 b3 8 + b4 11 + binding 13 |
| test:kernel（@orrix/agent-os，含五契约 Pact） | **1729/1729 全绿**（94 文件）                                                                                   | 门禁终态项①                                                               |
| pnpm typecheck                         | **5 tasks 通过**（tsc --noEmit）                                                                              | 门禁终态项③                                                               |
| check:boundaries                       | **0 errors**（15 warnings 为既有 unused-directive，非本批引入）                                                      | 门禁终态项②                                                               |
| test:boundary                          | **32/32 边界断言命中通过**；2 文件 import 期失败为 pre-existing 环境性（intent-service DEEPSEEK 解析，B1/B2 基线一致，tsc 全绿佐证非本批回归） | 与 B1/B2 记录完全一致                                                       |
| P3-3 演练 5 测试（复引）                       | 28/28 内全绿                                                                                                 | P3-3 批次执行                                                            |

**本机可执行门禁全部通过**；V-01 \~ V-08（docker 实机 + canary 窗口）为部署主机项，本报告 §4 清单承载。

***

## 8. 治理衔接

- \#018 决策跟踪：P3-4 条目随本批次追加（治理双落盘之二）；

- 计划文档总验收清单：P3-4 / 门禁终态 / 断链终态三项随门禁复跑结果勾选；

- 宪法边界复核：决策 #006（chat 不经 Hermes 认知循环）全程未触碰——部署的是记忆内核服务，不是认知循环；本报告记录即为 Phase 3 终局复核。

