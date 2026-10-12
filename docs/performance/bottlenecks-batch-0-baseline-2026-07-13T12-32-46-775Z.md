# Bottlenecks — cross-cutting (baseline-2026-07-13T12-31-27-489Z.json)

> 本文件为批次 0 骨架。批次 1+ 的真实瓶颈需结合人工 profile + Profiler 填入。
> 关联契约：PerfReport v1.0.0

## 清单（共 1 项）

| # | Severity | Category | Title | Risk | Rollback |
| --- | --- | --- | --- | --- | --- |
| b-1 | P1 | cross-cutting | 基线测量项失败：server not reachable at http://localhost:3000 | low | 无需回滚（仅测量，不改代码） |

## 详情

### b-1 — 基线测量项失败：server not reachable at http://localhost:3000

- **Severity**: P1
- **Category**: cross-cutting
- **Evidence**: baseline.failures 包含：server not reachable at http://localhost:3000
- **Hypothesis**: 可能为 dev 服务未启动 / DATABASE_URL 未配置 / 网络不可达。
- **Expected Gain**: 不可量化（测量未完成）
- **Risk**: low
- **Rollback**: 无需回滚（仅测量，不改代码）
