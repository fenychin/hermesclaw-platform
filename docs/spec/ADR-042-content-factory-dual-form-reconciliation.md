# ADR-042：content-factory 双形态调和（D-B3-03 归包 vs SPEC §7.6.4 归底座）

> 状态：采纳（2026-11-01，Workspace ADMIN 授权清偿 base-sync-log 2026-10-25 欠账 ②）
> 关联：`docs/spec/b3-migration-matrix.md` D-B3-03 · `SPEC.md` §7.6.4 · ADR-041（包数据访问相位）

## 1. 冲突原文（矛盾未对冲处）

- **D-B3-03**（b3-migration-matrix，2026-10-21）：outbound/growth 整体归 **content-factory 包（一包两模块）**；底座 schema 收敛目标 148 model（B4 基线）。
- **SPEC §7.6.4**：营销工作室（Marketing Studio）是 **ORRIX-OS 底座核心**，与「智慧大脑」同级的一级入口；"底座负责营销工作台、**数据模型**与闭环编排"。

字面并读的矛盾：模型归包（D-B3-03）与"底座负责数据模型"（§7.6.4）同时成立 ⇒ 双形态（growth 模型在底座 schema 与 packs/content-factory.prisma 重复定义，当前实测两处并存）被误读为可长期维持的架构，而非过渡态。

## 2. 裁决

1. **D-B3-03 维持为目标态，不作修订**：growth/outbound 全部 35 张工作区级数据模型归属 content-factory 包；底座 schema 收敛至 148（B4 基线）；B3.2/B3.3 包化迁移是唯一退出路径。
2. **§7.6.4 语义收窄（本 ADR 权威解释）**：营销工作室"底座核心"指**一级入口、工作台壳层与闭环编排**（路由 `/growth`、SidebarGrowth、审批/配额/审计挂钩）；其中"数据模型"指**编排运行时经 pack-runtime 挂载读写的包表**，不是底座自有 model。底座不得为营销工作室新增自有业务表。
3. **现状双形态定性为过渡态**：`schema.prisma`（183，含 growth 副本）与 `prisma/packs/content-factory.prisma` 并存，系 B3.2c 删除点恢复的历史遗留；随 B3.2/B3.3 执行消除，届时底座侧副本删除、schema 收敛 148。过渡期内以 `prisma/packs/*.prisma` 为包侧单一事实源（pack-runtime schema-provisioner 消费），底座副本只读兼容。
4. **过渡期门禁约定**：R5 扫描（含 agent-os）与 divergence 审计按现路径执行；`schema.prisma` 的 growth 副本不视为漂移，B3.3 执行时随包化迁移一并删除并收敛基线。

## 3. 后果

- B3.2/B3.3 执行时：包表迁移按 ADR-041 相位处理；底座 `schema.prisma` 删 growth 副本 = 148 收敛，迁移以 additive-down 形式落 `000N_` 序号（b3-migration-matrix 跟踪）。
- 本 ADR 不改代码、不改迁移；仅消解文档矛盾、冻结"双形态=过渡态"的解释权。
- 每 6 个月 review；若 §7.6.4 产品范围扩张（新增底座自有营销表）须先修订本 ADR。

## 4. 决策人与记录

- 决策人：Workspace ADMIN（2026-11-01"清偿登记全部欠账"指令，含本项）
- 登记：`docs/spec/base-sync-log.md` 对应 Sync 条目；b3-migration-matrix D-B3-03 行与本 SPEC §7.6.4 各加注本文指针。
