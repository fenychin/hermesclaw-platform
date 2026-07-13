# Bottlenecks — v3.45 批次 0（基于 baseline-2026-07-13T12-41-38-209Z）

> 本文件是批次 0 的真实瓶颈分析（非脚本骨架）。
> 数据来源：[baseline-2026-07-13T12-41-38-209Z.json](baseline-2026-07-13T12-41-38-209Z.json)
> 生成时间：2026-07-13
> 关联契约：PerfReport v1.0.0（packages/event-contracts/src/perf-event.ts）
> 测量环境：dev 模式（Turbopack），`localhost:3000`，PostgreSQL via `localhost:5432`

---

## 0. 测量环境与已知偏差

| 偏差源 | 说明 | 对测量值影响 |
| --- | --- | --- |
| **Turbopack 冷编译** | 首次访问每个路由触发 §11.3 L0 冷编译（5-15s） | API 首次样本偏高（已在报告中标注） |
| **SSE 流式** | `/api/v1/stream/industry-intel` 是 SSE 长连接，无法用 curl `--max-time 10` 测完整周期 | 仅测 TTFB（响应头到达时间） |
| **dev 模式 + N=10 样本** | 不是生产负载 | p95 抖动较大，绝对值偏高于生产模式 |
| **psql 不在 PATH** | tsx 子进程调 `psql` 失败（shell PATH 问题） | DB EXPLAIN 失败 3 项 |
| **单一 workspace / 单用户** | 无并发、无 tenant 隔离压力 | 不反映真实多租户负载 |

> 这些偏差**不否定**识别的瓶颈，但**绝对值不能直接用于批次 1+ 的优化目标对比**。
> 批次 1 起所有优化都必须 `pnpm build && pnpm start` 在生产模式下重做 baseline。

---

## 1. P0 瓶颈（立即处理）

无 P0 瓶颈。所有 API 在 dev 模式下 p99 < 200ms，无 500/超时，无内存增长。

---

## 2. P1 瓶颈（批次 1-2 处理）

### P1-B1 — `/api/audit` 首次冷编译延迟 **190ms**

| 字段 | 值 |
| --- | --- |
| **Category** | backend（前端首屏拉审计日志会触发） |
| **Severity** | P1 |
| **Evidence** | `baseline-2026-07-13T12-41-38-209Z.json` audit-list 样本数组：`[190.84, 70.63, 58.92, 79.65, 69.61, 67.17, 54.18, 66.95, 63.49, 51.25]`，首样本 = **190.84ms**，后续稳定 51-80ms |
| **p50 vs p95** | p50=67ms / p95=190ms —— **3.8× 长尾抖动** |
| **Hypothesis** | 首次冷编译吞掉 190ms；后续稳定 → 真实 API 处理时间 ~67ms（与 agents/models 同量级）。冷编译是 §11.3 L0 问题，**不是 DB/查询问题** |
| **Expected Gain** | 生产模式 `next build && next start` 下首样本应 < 80ms（与 agents/models 持平） |
| **Risk** | low（仅生产模式构建） |
| **Rollback** | 回退到 `pnpm dev`（影响开发体验，但不影响生产） |
| **归属批次** | **批次 1**（生产模式构建 + 真实 baseline 对比）+ **批次 3**（route bundle 拆分） |

### P1-B2 — `/api/v1/stream/industry-intel` SSE TTFB 测量缺失

| 字段 | 值 |
| --- | --- |
| **Category** | backend / sse |
| **Severity** | P1 |
| **Evidence** | baseline SSE 样本为空数组，errors=1。原因：`--max-time 2` 仍超出 execSync 容忍窗口，SSE 长连接触发 SIGPIPE |
| **Hypothesis** | 不是 SSE 性能问题，是测量脚本的 execSync 调用边界与 SSE 流式语义不兼容 |
| **Expected Gain** | 改用 `curl --max-time 2 -N -w "%{time_starttransfer}"` 仅测 TTFB；或直接读取 sandbox `/health` 的 `sseConnections` 指标 |
| **Risk** | low |
| **Rollback** | 恢复原 measureRoute（10s 超时 + 10 样本） |
| **归属批次** | **批次 2**（SSE/订阅/事件总线优化）配合 |

---

## 3. P2 瓶颈（批次 3-5 处理）

### P2-B1 — `psql` 未在 PATH，DB EXPLAIN 全部失败

| 字段 | 值 |
| --- | --- |
| **Category** | database / cross-cutting |
| **Severity** | P2 |
| **Evidence** | failures 列表 3 项：`db.explain.audit-log-recent / workflow-run-by-workspace / memory-by-workspace` 全部 `Command failed: psql ...` |
| **Hypothesis** | Windows + Git Bash 环境下 `psql` 不在 `$PATH`；Next.js 项目用的 `pg` 库在进程内可连 PostgreSQL，但 shell execSync 调 psql 失败 |
| **Expected Gain** | 改用 `node -e "const {Client}=require('pg'); ..."` 内嵌查询；或加 `npm i -g postgresql-client` |
| **Risk** | low |
| **Rollback** | 恢复 baseline.ts 直接 execSync psql |
| **归属批次** | **批次 5**（Prisma + DB 索引优化）前置 |

### P2-B2 — memtest 浏览器侧数据缺失

| 字段 | 值 |
| --- | --- |
| **Category** | memory / frontend |
| **Severity** | P2 |
| **Evidence** | baseline.memtest.listenerDelta=0 / timerDelta=0 / wsDelta=0，note 标明"需人工在 Chrome DevTools 完成后填入" |
| **Hypothesis** | 批次 0 设计为不跑浏览器自动化（避免 §14 SSE 死亡螺旋） |
| **Expected Gain** | 引入 `@playwright/test` 跑 20 次 mount/unmount + 50 次路由切换，采集真实 listener / timer 计数 |
| **Risk** | medium（引入新依赖 = 触发 F 表"架构变更"审批） |
| **Rollback** | 跳过浏览器 memtest，仅保留服务端测量 |
| **归属批次** | **批次 1**（React 重渲染检测需 memtest 数据） |

---

## 4. 已知安全债（不属本轮）

| # | 债 | 来源 | 处理路径 |
| --- | --- | --- | --- |
| K-1 | IntelStreamContext 与 IntelEventBus 双轨过渡期 | 实测 `apps/web/src/contexts/{intel-stream-context.tsx, intel-event-bus.ts}` 共存 | 批次 2 强制迁移（每步可 revert） |
| K-2 | 7 处进程内 Map 缓存无 TTL/LRU | 实测 `packages/industry-pack-sdk/src/loader.ts` 等 | 批次 4 引入统一缓存抽象 |
| K-3 | AuditLog 无 PERFORMANCE action 类别 | 实测 `packages/event-contracts/src/audit-action.ts` 旧状态 | **本次批次 0 已修复**（追加 10 个字面量） |
| K-4 | `docs/performance/` 目录不存在 | 实测 | **本次批次 0 已修复** |
| K-5 | PerfEvent schema 不存在 | 实测 | **本次批次 0 已修复**（新增 perf-event.ts + 15 单测） |

---

## 5. 批次 1+ 启动前必须满足的前置条件

1. **生产模式 baseline**：`pnpm build && pnpm start` 后重跑 `pnpm perf:baseline`，得到可信 p50/p95/p99
2. **psql 可用**：修复 P2-B1，否则批次 5 无法做 EXPLAIN
3. **浏览器 memtest**：修复 P2-B2，否则批次 1 的"渲染频率"基线无证据
4. **PERFORMANCE 审计已落地**：批次 0 末应写一条 `AuditAction.PERF_BASELINE_WRITE`（需 §12.5 确认走 audit.ts `createAuditEntry`）

---

## 6. 与已修复的 MANIFEST §4.5 反模式对比

| MANIFEST §4.5 反模式 | 当前状态 | 本轮是否动 |
| --- | --- | --- |
| SSE dev 模式禁用 | ✅ 已修（`app-shell.tsx` dev 模式 `OpenClawStreamBridge = () => null`） | ❌ 不动 |
| 渲染限流 15s | ✅ 已修（`intel-stream-context.tsx:41 MIN_UPDATE_INTERVAL_MS = 15_000`） | ❌ 不动（但需确认 IntelEventBus 是否同步迁移该常量） |
| PostgreSQL | ✅ 已切（`schema.prisma` provider=postgresql，apps/web/.env.local DATABASE_URL=postgres） | ❌ 不动 |
| IntelEventBus 单例 | ✅ 已实装（`apps/web/src/contexts/intel-event-bus.ts` 模块级单例 + 退避） | ⚠️ 批次 2 复核双轨是否完全淘汰旧 Context |

---

## 7. Audit Trail

- 关联 action：`AuditAction.PERF_BASELINE_WRITE`（`performance.baseline.write`）
- audit_trace_id：待批次 0 完成后回填（需 §12.5 审批后写 `apps/web/src/lib/server/audit.ts`）
- baseline 文件路径：`docs/performance/baseline-2026-07-13T12-41-38-209Z.json`（机器可读）

---

## 8. 评审检查清单

- [x] 真实数据来源（baseline JSON，非脚本骨架）
- [x] 每个瓶颈含 Evidence / Hypothesis / Gain / Risk / Rollback
- [x] P0/P1/P2 分级
- [x] 测量偏差显式标注（dev 模式 + N=10）
- [x] 不删/不弱化任何治理检查
- [x] 与 MANIFEST §4.5 已修反模式交叉对比
- [ ] **未达成**：audit_trace_id 回填（需批次 0 末追加审计写入步骤）
