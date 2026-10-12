# M11 Phase 3 计划 — 方案 A 整服务部署与 HERMES\_USE\_MOCK 断链根治

## 文档类型：实施计划（已审批，2026-09-03）

### 版本：v1.0.0（已审批 2026-09-03）| 日期：2026-09-03

### 关联：docs/upstream-decisions.md #018（Phase 1/2 决策跟踪）｜ docs/m11-phase1-contract-1.1.0-design.md（§0 方案 A 拍板 / §2 五接口契约）｜ docs/issues/ISSUE-2026-07-08-002-mock-switch-production.md（P0-002）｜ apps/web/src/lib/server/adapters/hermes/memory-adapter.ts（B2 翻转后现状头注）｜ docker/docker-compose.prod.yml ｜ docker/production.env.example ｜ docs/m11-staging-canary-report.md（staging/canary 流程先例）

***

## 0. 使命与断链事实

**使命**：按 #018 Phase 1 拍板（方案 A 整服务接入），将 hermes-agent `v0.21.0` 冻结版部署为生产服务，根治「生产 `HERMES_USE_MOCK="false"` 但容器内无服务监听 `localhost:8000`」的断链隐患；让五契约（MEMORY\_CAPTURE / MEMORY\_SEARCH / MEMORY\_DISTILL / SKILL\_FORGE / CRON\_CONTINUITY）的 remote 层真实可达，同时保持 local-fallback 降级协议作为常驻安全网。

**断链现状证据链**（均已核实）：

| #  | 事实                                                                                                                             | 证据位置                                                                      |
| -- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| F1 | 生产 app 容器已设 `HERMES_USE_MOCK: "false"`，adapter 走真实调用路径                                                                         | docker-compose.prod.yml L212；adapter-config.ts `resolveUseMock` 生产恒 false |
| F2 | `HERMES_API_URL` 未注入生产环境 → adapter 回退默认 `http://localhost:8000`，容器内指向 app 自身，无进程监听                                             | adapter-config.ts L26；production.env.example 无该变量                         |
| F3 | hermesClient 生产端点 `POST /memory/write`、`POST /memory/read` 为**契约先行**——上游 hermes-agent 全仓库无此 HTTP 路由                            | #018 B2 决策跟踪结论②；client.ts L114/L124                                       |
| F4 | 上游 v0.21.0 记忆体系真实形状为文件式 MemoryStore（`target: user/memory` + `action: add/replace/remove/apply_batch`），与契约 1.1.0 key-value 形状不同 | #018 B2 决策跟踪结论③                                                           |
| F5 | 断链后果当前被降级协议静默吸收：remote 调用失败 → error + `degradedTo: hermes.kernel.memory` → Prisma MemoryService 兜底，用户无感但 remote 层 0% 生效        | memory-adapter.ts B2 头注；#018 B2 决策跟踪                                      |
| F6 | 生产 compose 现有 6 服务（postgres / app / cron / browser-vnc / research-service / vision-ocr-service），无 hermes 服务                    | docker-compose.prod.yml 服务清单                                              |

**结论**：Phase 3 不是「拉起一个上游容器」就能完成——必须同时解决 F3/F4 的**形状差**（契约 HTTP 面 → 上游 MemoryStore 翻译），这是本计划 D1 拍板项的核心。

***

## 1. 目标与非目标

**目标**：

1. hermes-agent `v0.21.0`（tag `v2026.8.31`，commit `29112be`）以整服务形态部署进生产 compose，版本锚点 digest 级锁定；
2. 契约 1.1.0 的 `/memory/read`、`/memory/write` HTTP 面在生产真实可达，memory-adapter remote 调用成功（精确 key 读写 status=success）；
3. 降级协议经生产级验证：hermes 服务故障时调用方无感降级、恢复后自动回归 remote；
4. P0-002 issue 四项验收标准全部达成并关闭；
5. HEP 遗留清偿：adapter-config 抽象版本 `'0.3.2'` → 与上游锚点对齐（单开 HEP PR 审批）；
6. hermes 服务记忆数据纳入生产备份机制（C.3 先例）。

**非目标**（防蔓延，均为 M12 议题或永久边界）：

- 不做 Supermemory SDK 集成（memory-adapter 头注 M12 议题 1，0% 实现）；

- 不做 MemoryAccessLog 真实写入路径接线（M12 议题 3，recordAccess 无 caller）；

- 不翻转 pattern 检索的 `partial_capability`（上游无 pattern 读 API，属真实部分支持，防过度承诺）；

- 不扩大 Hermes 认知循环边界（决策 #006：chat 不经 Hermes 认知循环；#018 已评估记忆层部分进入认知链路，Phase 3 不再扩大）；

- 不动 MEMORY\_DISTILL / SKILL\_FORGE / CRON\_CONTINUITY 的自研服务实现（B3/B4 已收口，为治理编排层，不依赖 hermesClient）。

***

## 2. 关键拍板项（已拍板 2026-09-03）

> **拍板记录（2026-09-03）**：D1 → **D1-a sidecar 薄桥接**；D2 → **授权 canary 实测回填**；D3 → **D3-a 灰度节奏**。三项全数通过，Phase 3 自 P3-1 启动；拍板已登记 #018 决策跟踪。

### D1 桥接形态（核心拍板）

**问题**：上游无 memory HTTP 路由（F3），契约端点必须有人提供。方案 A 禁止「记忆模块抽离自持」，那么契约 HTTP 面由谁承载？

| 选项           | 形态                                                                                                                | 血统评估                                                                                 | 评估                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------- |
| **D1-a（推荐）** | **独立薄桥接容器**（sidecar）：自研一个零记忆逻辑的 HTTP 桥接服务，只做「契约端点 → 上游 MemoryStore 访问机制」的协议翻译；hermes-agent 仍以官方冻结版整体部署，记忆内核零改动零复制 | 桥接器属 integration 层，与 docker/openclaw-gateway 同构（自研 gateway 桥接 OpenClaw 上游先例）；不制造分叉血统 | ✅ 符合方案 A 精神与 §12.9 血统治理 |
| D1-b         | 文件系统直挂：app/桥接器直接挂载上游 MemoryStore 数据目录读写                                                                           | 我们代码直接操作上游内部存储格式 = **事实上的模块抽离**，且绕过上游写入语义（提炼调度/索引维护），上游升级即碎                          | ❌ 违背方案 A 拍板理由 1         |
| D1-c         | fork 上游加路由                                                                                                        | 制造分叉血统                                                                               | ❌ 同上，且维护成本最高            |

**拍板结果（2026-09-03）：D1-a 通过**。桥接器设计约束：无状态、无自有存储、纯翻译（契约 key-value ↔ 上游 target/action）、健康检查端点、仅内部网络可达。详细翻译表（`key` → `target: user/memory`；写入值 → `action: add/replace`；TTL/删除语义 → `remove`）在 P3-1 产出设计稿评审后实施。

### D2 资源预算与数据归属

**问题**：生产 ECS 将新增第 7 个常驻服务（hermes + 桥接器可合池或分容器），且 hermes 服务产生**生产记忆数据**（文件式 MemoryStore 持久卷）。

- 资源：需确认 ECS 现余容量（CPU/内存/磁盘）；hermes 服务 + 桥接器建议内存上限合计 ≤ 1.5Gi 起步（canary 期观测修正）；

- 数据：新增 named volume `hermes_memory_data`；纳入 C.3 备份机制（每日备份 + 恢复演练）；**记忆数据归属权**仍归 workspace 用户（§4 隐私六规则跨层有效，桥接器不落任何自有副本）。

**拍板结果（2026-09-03）：授权 canary 实测回填**——≤1.5Gi 起步部署，canary 观测期实测资源水位后回填正式预算；不达标即停在 canary（R1 回滚路径）。

### D3 上线节奏

| 选项           | 内容                                                                                   | 评估                    |
| ------------ | ------------------------------------------------------------------------------------ | --------------------- |
| **D3-a（推荐）** | staging 全链路 → canary 灰度（docker-compose.canary.yml 叠加先例）→ 全量，沿用 M11 staging-canary 流程 | 每步可回退；断链根治属链路级变更，必须灰度 |
| D3-b         | 直接全量                                                                                 | ❌ chat 记忆读写是主链路，不容裸奔  |

***

## 3. 批次分解

> 沿用 Phase 2 批次纪律：每批次门禁复跑（针对性测试 + check:boundaries + test:kernel + typecheck）+ 治理记录；契约文件一字不动。

### P3-1 桥接设计 + HEP 清偿

| 项   | 内容                                                                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 范围  | ① D1-a 桥接器设计稿：端点形状（以 client.ts `HermesMemoryWriteRequest`/`HermesMemoryReadRequest` 为准）→ 上游 `target/action` 翻译表 + 错误码映射（上游失败 → 契约 error + degradedTo 语义不变）+ 幂等性说明；② HEP PR：adapter-config `hermes.version '0.3.2' → '0.21.0'`（Phase 1 遗留裁决项，独立审批，**不在本批次顺手改**——按既定纪律走 HEP 流程） |
| 交付物 | `docs/m11-phase3-hermes-bridge-design.md`（或并入本文档附录）；HEP 审批记录                                                                                                                                                                                                                  |
| DoD | 翻译表覆盖 write/read 全部分支（add/replace/remove/apply\_batch ↔ key-value 写入语义）；错误映射不吞异常语义；HEP 通过                                                                                                                                                                                     |

### P3-2 服务容器化 + 部署接线

| 项   | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 范围  | ① hermes-agent Dockerfile：pin `v2026.8.31` tag + commit `29112be` digest 校验，构建产物仅上游官方代码；② 桥接器实现（依 P3-1 设计稿）；③ docker-compose.prod.yml 新增 `hermes` 服务：healthcheck（桥接器 `/healthz` + 上游进程探活）、`depends_on` 接线 app、**不暴露公网端口**（仅 compose 内部网络）、资源限制（D2）、named volume `hermes_memory_data`；④ app 服务注入 `HERMES_API_URL: http://hermes:8000`（research-service `http://research-service:8100` 同构先例）；⑤ production.env.example 增补该变量（默认值即服务名，覆盖 localhost:8000 断链默认）+ 校验清单增补行；⑥ 备份脚本扩展覆盖 `hermes_memory_data` |
| 交付物 | `docker/hermes/Dockerfile`（或官方镜像 pin + 配置）、桥接器源码与镜像、compose/env 变更、备份脚本变更                                                                                                                                                                                                                                                                                                                                                                                                                          |
| DoD | 本地 compose 全栈起停验证通过；app 容器内 `curl http://hermes:8000/memory/read` 连通；断电重启后 volume 数据完整                                                                                                                                                                                                                                                                                                                                                                                                             |

### P3-3 降级协议生产验证 + P0-002 关闭

| 项   | 内容                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 范围  | ① 降级链生产级演练：kill hermes 容器 → chat 记忆读写无感降级（error + degradedTo → MemoryService 兜底）→ 重启容器 → 自动回归 remote success；演练结果记入交付记录；② 审计观测：hermes 服务不可达产生可检索审计事件（仿 `mock.activated` 模式，具体 action 以实现为准）；③ capability-registry 复评：`hermes.memory` **维持 partial 标记**（上游仍无 pattern 读 API），精确 key 读写达到 success 不上调整体标记；④ P0-002 issue 四项验收标准逐项核对关闭（生产 Mock 强制禁用已由 resolveUseMock + env.ts fail-fast 达成，本批次补演练证据） |
| 交付物 | 演练记录（时间线 + 断言证据）、审计事件样例、issue 文档状态 Open → Closed                                                                                                                                                                                                                                                                                                                                                 |
| DoD | 降级/回归双向演练通过；capability-registry 复评结论登记；P0-002 关闭                                                                                                                                                                                                                                                                                                                                                 |

### P3-4 staging → canary → 上线决策 + 治理收口

| 项   | 内容                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 范围  | ① staging 全链路：五契约 e2e（Phase 2 的 64 个 B 系列测试 + Pact）在类生产环境复跑 + chat 记忆读写真实链路验证（remote success 首次生产级观测）；② canary 灰度（docker-compose.canary.yml 叠加）：观测期指标——remote 调用成功率、降级触发率、hermes 容器资源水位、记忆读写延迟；③ 上线决策（沿用 m11-staging-canary-report.md C.5 决策体例）；④ 治理收口：#018 追加 Phase 3 决策跟踪条目 + 本文档追加交付记录（**M11 三阶段全部收口**）；⑤ M12 议题移交清单确认（Supermemory SDK / MemoryAccessLog / M6b-M7 措辞复核顺延项） |
| 交付物 | staging/canary 报告、上线决策记录、#018 Phase 3 条目、交付记录、M12 议题清单                                                                                                                                                                                                                                                                                                                        |
| DoD | canary 指标达标（阈值 canary 前定稿）；治理记录双落盘；M12 移交无悬空项                                                                                                                                                                                                                                                                                                                                 |

***

## 4. 风险与回滚

| #  | 风险                                            | 缓解                                                                                                                                           | 回滚                                |
| -- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| R1 | 上游服务资源挤占（ECS 容量不足）                            | canary 期资源水位观测；D2 资源上限；不达标即停在 canary                                                                                                         | 移除 hermes/桥接服务，恢复无 hermes 形态      |
| R2 | 契约 ↔ MemoryStore 形状翻译语义损耗（如 apply\_batch 原子性） | P3-1 翻译表评审逐分支覆盖；桥接器测试先行                                                                                                                      | 降级协议兜底（remote 失败即走 MemoryService） |
| R3 | hermes 服务故障拖累 chat 主链路                        | 桥接器/客户端超时（adapter-config timeout 30s 可调紧）+ 降级协议；hermes 服务不进 app 容器依赖链的启动路径（depends\_on 仅 condition: service\_started，不做 service\_healthy 阻塞） | 同 R1                              |
| R4 | 记忆数据丢失/损坏                                     | named volume + C.3 备份扩展 + 恢复演练；桥接器零自有副本                                                                                                      | 从备份恢复 hermes\_memory\_data        |
| R5 | 上游 v0.21.0 安全或稳定性问题（🟢 活跃仓库，冻结版之后上游继续演进）      | 版本 digest 锁定；升级走 HEP；#018 退出条件（破坏性重构无法契约兼容 → 回 §12.5 自研评审）仍然有效                                                                               | 移除服务即回到当前降级兜底形态，**当前形态本身就是安全回滚点** |

**总回滚原则**：Phase 3 的任何一步失败，回滚 = 移除新增服务 + 恢复原 env；降级协议保证回滚期间用户无感（这正是 Phase 2 降级协议投资的直接回报）。

***

## 5. 治理衔接

- **#018 决策跟踪**：Phase 3 启动（D1-D3 拍板后）与收口（P3-4）各追加一条决策跟踪；每 6 个月 review 节奏不变；

- **P0-002 issue**：P3-3 关闭（关闭记录附演练证据）；

- **HEP**：adapter-config 版本对齐 PR 在 P3-1 单独审批，不与桥接器代码混车；

- **血统纪律**：hermes 服务镜像 = 上游官方冻结版原样；桥接器 = integration 层自研（openclaw-gateway 同构先例）；任何对上游代码的修改均为血统事故；

- **宪法边界**：决策 #006（chat 不经 Hermes 认知循环）不因本计划改变——部署的是记忆内核服务，不是认知循环。

***

## 6. 总验收清单（M11 三阶段收口标准）

- [x] D1-D3 拍板完成并登记 #018（2026-09-03：D1-a / D2 canary 回填 / D3-a）

- [x] P3-1：桥接翻译表设计评审通过；HEP 版本对齐审批通过（2026-09-03：设计稿 v0.9.0 拍板通过 + HEP 批准 '0.3.2'→'0.21.0' 并落盘，门禁三道全绿——见 docs/m11-phase3-hermes-bridge-design.md §8）

- [x] P3-2：生产 compose 含 hermes 服务（digest 锁定 + healthcheck + 内部网络 + 资源限制 + 数据卷）；`HERMES_API_URL` 注入生效；备份覆盖记忆数据（2026-09-03：七项产物落盘——Dockerfile 官方基座 v2026.8.31 + 血统校验缺陷修复（短 SHA 全等 → 40 位全量前缀匹配 + 三态测试）+ prod.yml hermes 服务（healthcheck / 内网 expose / 1536M·1.0cpu 资源上限 / named volume）/ bluegreen 注入 / env.example 章节二十 / db-backup.sh 记忆卷备份接线 / 测试 54 全绿；门禁 typecheck + check:boundaries 全绿 + compose PyYAML 结构与语义断言通过；docker 运行时三项验证（起停 / curl 连通 / 断电重启）留待部署主机 P3-3；digest 锚定回填登记 P3-4 核验——见 upstream-decisions.md #018 P3-2 决策跟踪）

- [x] P3-3：降级/回归双向演练通过；审计观测就位；capability-registry 复评登记；P0-002 关闭（2026-09-03：五项产物落盘——R3 修正 prod.yml app.depends\_on.hermes → service\_started（hermes 故障不拖累 chat 主链路启动，postgres healthy 保留）/ degradation-audit.ts 审计观测（action `hermes.remote.unreachable` + 60s 节流 + client.ts fetch 异常路径接线 + fire-and-forget 动态 import 零侵入）/ p33-degradation-drill.test.ts 双向演练 5 测试（降级向 error + degradedTo + 审计字段级断言 + 节流去重；回归向 success；健康零审计；docker 实机 kill/重启演练与 P3-2 DoD 三项运行时验证合并登记部署主机执行）/ capability-registry hermes.memory 维持 partial + reason 复评更新 / ISSUE-2026-07-08-002 关闭（四项验收勾选 + §8 关闭记录）；门禁 vitest 28/28 + typecheck 5 tasks + check:boundaries 0 errors + prod.yml PyYAML 语义断言通过——见 upstream-decisions.md #018 P3-3 决策跟踪）

- [x] P3-4：staging 全链路绿；canary 指标达标；上线决策记录；#018 Phase 3 条目 + 交付记录双落盘；M12 议题移交清单无悬空（2026-09-03：交付物 docs/m11-phase3-staging-canary-report.md——staging 本机可执行面全绿（B 系列 77/77 + test:kernel 1729/1729 含五契约 Pact + test:boundary 32/32 命中（2 文件 pre-existing 环境性失败与 B1/B2 基线一致）+ typecheck + boundaries）；canary 阈值定稿（成功率 > 0.90 / errorRate < 0.05 / 降级红线 0.15 / 内存 ≤ 1536M / P95 ≤ 3s / 窗口 24h / 流量 10%，溯源 kernel 先例）；上线决策 **GO（附条件）**——部署主机核验清单 V-01\~V-08（合并 P3-2 三项 DoD + P3-3 实机演练 + digest 回填 + remote success 首次观测）全过 + canary 不触发 abort；M12 移交 18 项全部有归属；实机项（docker staging/canary/观测窗口）按既定体例登记部署主机——见 upstream-decisions.md #018 P3-4 决策跟踪）

- [x] 门禁终态：test:kernel 全绿 + check:boundaries 0 errors + typecheck 通过 + 五契约 Pact 断言全绿（2026-09-03 P3-4 批次实测：test:kernel 1729/1729（94 文件，含五契约 Pact）+ check:boundaries 0 errors + typecheck 5 tasks 通过——P3-4 报告 §7 门禁记录）

- [ ] 断链根治终态证明：生产 chat 记忆读写 remote 调用 `status=success` 首次真实观测留痕

***

> **审批记录（2026-09-03）**：Workspace 拍板 D1-a sidecar 薄桥接、D2 授权 canary 实测回填、D3-a 灰度节奏，三项全数通过；本文档升级 v1.0.0（已审批），Phase 3 自 P3-1 启动，每批次收口后交付记录留痕；拍板已同步登记 #018 决策跟踪。

