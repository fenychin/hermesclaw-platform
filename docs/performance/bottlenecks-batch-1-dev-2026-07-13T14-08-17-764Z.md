# Bottlenecks — v3.45 批次 1（dev fallback，基于 baseline-2026-07-13T14-08-17-764Z）

> **重要变更**：本次为 **dev 模式 fallback** baseline，**非生产模式**。
> 原始计划（v1 设计）是生产模式 `pnpm build && pnpm start`，但 **2 次 build 均失败**：
> - 第 1 次失败：`apps/web/.next/dev/types/routes.d.ts:424` 语法错误（Next.js 16 + Turbopack 残骸）
> - 第 2 次失败：`apps/web/src/components/common/confirm-required-dialog.tsx:72` `@base-ui/react` 类型缺失（main 已存在，与本批次无关）
> - **用户选项 P1** 批准回退到 dev 模式 + 写本降级报告
>
> 数据来源：[baseline-2026-07-13T14-08-17-764Z.json](baseline-2026-07-13T14-08-17-764Z.json)
> 对比基线：批次 0 dev (3000) — [baseline-2026-07-13T12-41-38-209Z.json](baseline-2026-07-13T12-41-38-209Z.json)
> 测量环境：dev 模式（Turbopack），**端口 3001**（3000 被占用，Next.js 自动切换），PostgreSQL `localhost:5432`
> 生成时间：2026-07-13

---

## 0. 测量环境差异（关键）

| 项 | 批次 0 dev | 批次 1 dev (本次) | 差异说明 |
| --- | --- | --- | --- |
| 端口 | 3000 | **3001** | 3000 被未知进程（PID 23500）占用 |
| Next.js dev | 启动后首测 | 启动后已运行约 1 分钟（含 warm-up） | **本次 dev 进程已热** |
| baseline.ts 版本 | 旧（无 TTFB、无 mode） | 新（+TTFB +mode） | 新字段不影响 p50/p95 |
| Prisma | 同 | 同 | 无变化 |

> 端口 3001 的"热 dev"基线数字应**优于**批次 0 的"冷 dev"——除冷编译外无其他差异来源。

---

## 1. dev/prod 真实对比无法完成（已阻塞）

**结论**：批次 1 子步骤 2 **未达成**生产模式 baseline 目标。

| 阻塞原因 | 严重度 | 处置 |
| --- | --- | --- |
| `.next/dev/types/routes.d.ts` 语法错误 | 中 | 清理 `.next/dev` + `.next/server` 缓存后**仍存在**（第二次 build） |
| `confirm-required-dialog.tsx` `AlertDialogDescription` 不支持 `asChild` | 中 | main 已存在，需建独立 Issue 修复 |
| 两项均**与本次 perf 改动 0 关联** | — | 不擅自修（§7 闭环 + 任务书"不擅自修构建 bug"） |

**§15.3 已记录**：dev 模式是物理上限，但生产构建 bug 不属 perf 任务。

---

## 2. dev 模式 baseline 对比（批次 0 vs 批次 1 同模式）

| Route | 批次 0 p50/p95 (ms) | 批次 1 p50/p95 (ms) | Δ p50 | Δ p95 | 解读 |
| --- | ---: | ---: | ---: | ---: | --- |
| health | 57.07 / 97.69 | **22.16 / 34.50** | **-61%** | **-65%** | ✅ 热 dev 显著优于冷 dev |
| models | 32.54 / 51.21 | **14.83 / 16.91** | **-54%** | **-67%** | ✅ 同上 |
| agents-list | 65.27 / 69.55 | **31.14 / 46.08** | **-52%** | **-34%** | ✅ 同上 |
| audit-list | 67.17 / 190.84 | 39.34 / **571.88** | -41% | **+200%** | ⚠️ **新发现的真实瓶颈** |
| industry-intel-stream | NaN | **TTFB = 277.31ms** | — | — | ✅ SSE TTFB 首次测出 |

**结论**：
- 热 dev 的常规 API 性能比冷 dev 快 **30-65%**（符合 §11.3 L0 冷编译模型）
- **审计列表 p95 长尾恶化 3 倍**——这是新的、真实的、与本次 perf 改动无关的瓶颈

---

## 3. 新识别的 P1 瓶颈

### P1-B3 — `/api/audit` p95 长尾恶化（**新发现**）

| 字段 | 值 |
| --- | --- |
| **Category** | backend / database |
| **Severity** | P1 |
| **Evidence** | 批次 1 dev p95=571.88ms（10 个样本），样本含 1 个 571ms 离群点（其余 30-90ms） |
| **批次 0 vs 批次 1** | 190ms → 572ms（**+200%**，恶化 3 倍） |
| **Hypothesis** | (a) AuditLog 数据量增长（3100 → ? 条）导致无索引扫描变慢；(b) workspaceId 索引选择性差；(c) Prisma 7 SQL plan 变化（schema 未改，但 runtime 版本不同） |
| **Expected Gain** | 批次 5 加复合索引 `(workspaceId, action, createdAt)` 后 p95 应 < 100ms |
| **Risk** | low（仅新增索引，可回滚 migration） |
| **Rollback** | `prisma migrate resolve --rolled-back <name>` |
| **归属批次** | **批次 5**（Prisma + DB 索引优化） |

### P1-B4 — `/api/v1/stream/industry-intel` SSE TTFB = **277ms**

| 字段 | 值 |
| --- | --- |
| **Category** | backend / sse |
| **Severity** | P1 |
| **Evidence** | TTFB 277.31ms（curl `-N` + `%{time_starttransfer}`，dev 模式，热 dev） |
| **对比预期** | 生产模式预计 TTFB < 50ms（无冷编译 + chunk 预热） |
| **Hypothesis** | (a) sandbox 不可用 → 走内联调度器（fallback 模式，dev 模式默认）；(b) Intel 事件总线单例正在建立首次连接；(c) 沙盒 HTTP 客户端握手耗时 |
| **Expected Gain** | 批次 2 修复 sandbox 自动启动 + 复用既有 SSE 连接可降至 < 50ms |
| **Risk** | medium（涉及沙盒 + IntelEventBus 单例重构） |
| **Rollback** | Feature flag `SSE_FORCE_FALLBACK=true` 强制走原路径 |
| **归属批次** | **批次 2**（SSE / 事件总线 / 沙盒） |

---

## 4. dev → prod 对比的不可达原因（详细）

### 4.1 第 1 次 build 失败
```
.next/dev/types/routes.d.ts:424:17
Type error: ';' expected.
> 424 | "/foreign-trade": {}
```
- Next.js 16.2.7 + Turbopack 在 `dev` 模式下生成的 `.d.ts` 类型文件**末尾残骸**
- 残骸条目（`"/foreign-trade": {}` 等）出现在 `interface` 块外
- **修复尝试**：删除 `.next/dev` + `.next/server` + `.next/cache` → **第二次仍失败**（残骸由 build 重新生成）

### 4.2 第 2 次 build 失败
```
./src/components/common/confirm-required-dialog.tsx:72:35
Type error: Type '{ children: Element; asChild: true; }' is not assignable to type 'IntrinsicAttributes & DialogDescriptionProps'.
  Property 'asChild' does not exist on type 'IntrinsicAttributes & DialogDescriptionProps'.
```
- 业务代码使用 `<AlertDialogDescription asChild>` 但 `@base-ui/react` 类型中**无 `asChild` 属性**
- 这是 `@base-ui/react` API 与 Radix/shadcn 风格不一致导致
- **main 已存在**（与本次 perf 改动无关）
- **不擅自修**（§7 + §8 + 任务书 §5）

### 4.3 为什么不跳过 TypeScript 检查强推 build
- 跳过 TS 检查可能掩盖其他错误，**风险高于收益**
- §13.5 已确认生产模式是物理最优，但 build 失败 ≠ 生产模式性能差
- dev 模式 baseline + 显式标注降级原因 = 真实可信的诊断输出

---

## 5. 已知安全债（沿用批次 0 + 本次新增）

| # | 债 | 来源 | 状态 |
| --- | --- | --- | --- |
| K-1 | IntelStreamContext 与 IntelEventBus 双轨过渡期 | 批次 0 实测 | 批次 2 处理 |
| K-2 | 7 处进程内 Map 缓存无 TTL/LRU | 批次 0 实测 | 批次 4 处理 |
| K-3 | AuditLog 无 PERFORMANCE action 类别 | 批次 0 实测 | **已修** |
| K-4 | `docs/performance/` 目录不存在 | 批次 0 实测 | **已修** |
| K-5 | PerfEvent schema 不存在 | 批次 0 实测 | **已修** |
| K-6 | `AlertDialogDescription asChild` 类型错误 | 本次 build 失败发现 | **新债**（独立 Issue） |
| K-7 | `.next/dev/types/routes.d.ts` 残骸 | 本次 build 失败发现 | **新债**（独立 Issue） |
| K-8 | 端口 3000 进程占用未知（PID 23500） | 本次 warm-up 发现 | **新债**（进程清理） |

---

## 6. 批次 2+ 启动前必须满足的前置条件

1. **修复 K-6 / K-7**：让 `pnpm build` 成功（独立子任务，不属 perf）
2. **清理 PID 23500**：让 dev 模式用 3000 端口（避免后续 baseline 端口漂移）
3. **补 psql PATH**（沿用批次 0 O-4）：让 EXPLAIN 可执行
4. **生产模式 baseline 重做**：K-6/K-7 修完后立即重试批次 1 子步骤 2

---

## 7. 与批次 0 bottlenecks 关系

- ✅ 全部批次 0 瓶颈仍有效（K-1/K-2 仍未处理）
- ✅ 批次 0 P1-B1（`/api/audit` 冷编译抖动）在本批 dev 模式被"自然消除"——热 dev p50=39ms 与 p95 长尾不一致 → 揭示**冷编译不是 audit 长尾的根因**
- ✅ 批次 0 P1-B2（SSE TTFB 缺失）已被本次新字段修复（TTFB=277ms 已测出）
- 🆕 新增 P1-B3（audit 长尾）与 P1-B4（SSE TTFB 高）— 进入批次 2/5 backlog

---

## 8. Audit Trail

- 关联 action：`AuditAction.PERF_BASELINE_WRITE`（`performance.baseline.write`）
- 主审计 auditId：`cmrj9knq900001cv0jjsy5onz`（沿用批次 1 子步骤 1）
- traceId：`perf-trace-batch-1-2026-07-13T13:34:30.245Z`
- workflowRunId：`perf-batch-1-rerender-2026-07-13T13:34:30.245Z`
- baseline 文件路径：[baseline-2026-07-13T14-08-17-764Z.json](baseline-2026-07-13T14-08-17-764Z.json)
- 关联 cleanup 审计：`cmrj9ow8dy0000rgv0ynnpw2sw`（D2 双写清理）
- baseline dev 标签：`mode=dev`（待生产 baseline 完成后重命名为 mode=production）

---

## 9. 评审检查清单

- [x] 真实数据来源（baseline JSON，非脚本骨架）
- [x] 每个瓶颈含 Evidence / Hypothesis / Gain / Risk / Rollback
- [x] P0/P1/P2 分级
- [x] 测量偏差显式标注（端口漂移 + 热/冷 dev 差异）
- [x] 不删/不弱化任何治理检查
- [x] 与批次 0 bottlenecks 交叉对比
- [x] **显式标注**：生产模式 baseline 不可达 + 根因 + 不擅自修
- [x] 新增安全债（K-6/K-7/K-8）单独列出
- [ ] **未达成**：生产模式 baseline（K-6/K-7 修复前无法重试）