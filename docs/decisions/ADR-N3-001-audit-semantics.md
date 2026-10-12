# ADR-N3-001：Harness 审计语义裁决（N1-F1 复审）

- **状态**：Accepted
- **日期**：2026-08-14
- **决策人**：@fenychin（release owner）
- **背景**：TECH_DEBT.md `N1-F1` 记录「既有审计设施为 fail-open，威胁治理可信度地基」，平台级审计语义统一评估定在「N3 开工前复审」。

## 决策

1. **Harness 外部写路径审计 fail-closed**：任何 ACTION 节点产生外部写（或经 `execution-proposal` 触发 Edge 执行）时，业务写入 + 能力域审计（`OrrixCapabilityAuditEvent`）+ 平台审计（`AuditLog`）置于同一 `prisma.$transaction`，任一审计写入失败即整体回滚。**复用 N1 的 `fail-closed-audit.ts`（`auditedRegistryWrite`）语义**，不新写第二套 fail-closed 封装，也不改用 fail-open 的 `writeAuditLog` 作为主路径。

2. **读路径 / 观测路径审计 best-effort**：`capability.route.*`（N2 路由审计）、`harness.execution.degraded` 等只读/观测事件的审计失败**不阻断**主流程，记为降级告警。与写路径的 fail-closed 明确区分。

3. **平台级审计语义统一的后续期限**：本 ADR 只裁决 Harness 域（N3）；平台级 `writeAuditLog` / `createAuditEntry` / `auditedWrite` 的 fail-open→fail-closed 统一迁移，仍按 `N1-F1` 原定，**在 N4 开工前复审**（不做 N3 内扩张）。

## 后果

- N3 的 ACTION/外部写路径复用 `fail-closed-audit.ts`，禁止在 `packages/event-contracts` 或 `harness-plan/` 内新写审计封装（避免第三套）。
- 读路径（编译/授权/降级）审计沿用 N2 `route-audit.ts` 的 best-effort 模式。
- N4 开工前需再次复审平台级统一，防止「每个域一套审计语义」的碎片化。
