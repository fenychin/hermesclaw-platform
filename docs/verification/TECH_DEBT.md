# 平台级技术债登记（Platform Tech Debt Log）

> 本文件登记**需未来偿还**的平台级技术债（区别于 `EXEMPTIONS.md` 的门禁临时豁免）。
> 每条必须含：影响范围、现状证据、偿还方向、owner、复审期限。
> 登记即承诺追踪，不得静默放任。

---

## N1-F1 | 既有审计设施为 fail-open，威胁治理可信度地基

- **登记日期**：2026-08-13
- **发现来源**：N1-0 门禁核查（ORRIX Capability Registry 写路径开工前）
- **严重级**：平台级（影响 N1/N2/N3 多里程碑的治理闭环）
- **Owner**：@fenychin
- **复审期限**：**N3（Harness 编译器）开工前必须偿还**；最迟 2026-09-13 复审

### 现状证据

既有审计写入路径全部为 **fail-open**（审计失败不阻断主流程）：

| 位置 | 函数 | fail-open 表现 |
|---|---|---|
| `apps/web/src/lib/server/audit.ts:145` | `writeAuditLog` | 内部 `try/catch` 静默吞错，仅 `logger.error`，不抛出、不返回失败信号 |
| `apps/web/src/lib/server/audit.ts:235` | `createAuditEntry` | 失败返回 `{ auditId: 'lost-*', ok: false }`，不抛错 |
| `apps/web/src/lib/server/audit.ts:301` | `updateAuditEntry` | 静默吞错 |
| `apps/web/src/lib/server/audited-write.ts:66` | `auditedWrite` | 不检查 `createAuditEntry` 的 `ok` 标志即执行写操作 thunk |

注释自述：「审计写入失败不阻断主流程，故全程 try/catch 静默吞错」（`audit.ts:11`）。

### 影响

1. **与 N1 硬约束冲突**：N1 第 0 部分规则 7 要求「审计写入失败时 fail-closed，禁止继续执行注册/转换」，但既有设施语义相反。N1 被迫**自研 fail-closed 审计双写**（写 `OrrixCapabilityAuditEvent` + 既有 `AuditLog`，任一失败即整体回滚 + `AUDIT_WRITE_FAILED`），不能复用 fail-open 封装。
2. **N3 Harness 闭环地基不可信**：Harness 编译器的治理链（审批、策略、审计）若建立在 fail-open 审计上，「无日志即无执行」的治理承诺无法兑现。必须在 N3 前把审计失败语义统一为 fail-closed。

### 偿还方向

1. 在 `apps/web/src/lib/server/audit.ts` 增加 fail-closed 变体（如 `createAuditEntryStrict`，失败抛 `AuditWriteFailedError`），或统一 `createAuditEntry` 的失败语义为可感知失败。
2. 决策：哪些审计动作**必须** fail-closed（治理留痕、写操作前置审计、审批决策），哪些可保留 fail-open（观测性、best-effort 日志）。
3. N1 落地的自研 fail-closed 封装应作为偿还方向的参考实现，待 N3 前统一回迁到 `audit.ts`。

### 状态

- **OPEN**（编号 **N1-F1**；**不在 N1 范围**——N1 仅以局部 `fail-closed-audit.ts` 规避且仅限 Registry 域调用，平台级审计语义统一评估 N3 开工前复审）

---

## N1 Code Review Follow-up（N2 开工前处理）

> 来源：PR #29 code review（2026-08-13）。四项为治理/性能 follow-up，不阻塞 N1 合并，
> 但应在 N2（Selector 评分排序）开工前关闭。

| # | 问题 | 位置 | 处置 |
|---|---|---|---|
| N1-R1 | `revokeCapability` 无 HTTP 路由（紧急 kill switch 不可达） | `registry-service.ts` / 路由族 | N2 前补 `/api/v2/capabilities/[id]/revoke` 路由 |
| N1-R2 | 幂等检查在事务外，并发重复注册触发唯一约束 → 500 而非幂等成功 | `registry-service.ts:250` | 幂等检查移入事务，捕获 P2002 转幂等返回 |
| N1-R3 | `resolveCapabilities` 逐实现 `findFirst` 状态（N+1） | `registry-query.ts:213` | 改单次 `findMany` + `implementationId IN [...]` |
| N1-R4 | resolve 接受 `caseType` 但忽略（静默返回未过滤） | `registry-query.ts:178` | N2 实现 caseType 过滤，或在响应中显式标注「未过滤」 |

> **处置状态（2026-08-13，N1 收尾 PR `feature/n1-review-cleanup`）**：
> - N1-R1 ✅ **CLOSED** — `feat(api)` 新增 `/api/v2/capabilities/[id]/revoke` 路由 + 2 路由测试（ADMIN 角色，reason 必填，复用 `revokeCapability`）
> - N1-R2 ✅ **CLOSED** — `fix(registry)` 捕获唯一约束 P2002 转幂等成功（零重复写/审计），+ 2 单测
> - N1-R3 ⏳ **归入 N2** — N2-3 升级 resolve 时改单次 `findMany`（消除 N+1）
> - N1-R4 ⏳ **归入 N2** — N2-3 升级 resolve 时实现 `caseType` 过滤


