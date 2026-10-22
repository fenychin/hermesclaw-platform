# ORRIX OS 文档索引

> 状态：B1-B10 已完成（v1.0.0-draft 基线）；B11 双轨治理 + 行业包入口/控制台/UI 规范迭代中。
> 唯一事实源：[SPEC.md](../../SPEC.md)；迁移/门禁记录：[docs/spec/b3-migration-matrix.md](../spec/b3-migration-matrix.md)。

## 阅读路径

| 角色 | 建议顺序 |
|---|---|
| 平台/后端工程师 | [terminology.md](terminology.md) → [deployment.md](deployment.md) → [security.md](security.md) → SPEC §5/§7 |
| 运维/SRE | [deployment.md](deployment.md) → [operations.md](operations.md) |
| 包作者（行业/企业定制） | [terminology.md](terminology.md) → [ui-standards.md](ui-standards.md) → SPEC §7 → `industry-packs/` 示例 + `check:pack-boundary` |
| 商务/售前 | [brand/README.md](brand/README.md) → README「与发行版的关系」 |

## 文档清单

- [terminology.md](terminology.md)：术语表 —— 三域、包运行时、治理对象、阶段批次。
- [deployment.md](deployment.md)：部署与配置 —— 环境变量、数据库迁移基线、行业包安装/签名、LLM Gateway、首次启动。
- [operations.md](operations.md)：运行手册 —— 健康检查、监控指标、包回滚、幂等/死信处置、故障排查。
- [security.md](security.md)：安全模型 —— 租户隔离、RBAC、审批与自动化等级、审计、供应链签名、Secret。
- [brand/README.md](brand/README.md)：品牌与视觉资产（名称/定位语/Logo/主题 token 约定）。
- [base-sync-protocol.md](base-sync-protocol.md)：**双轨同步协议**（A/B/C 分类、生产↔ORRIX 流程、DoD、check:sync-log 门禁）。
- [pack-catalog.md](pack-catalog.md)：**能力包目录**（官方插件功能/用法 + 行业包 GICS 分类）。
- [integration-compat.md](integration-compat.md)：**智慧大脑第三方集成兼容/稳定性规范**（Skill/Connector/MCP/Plugin 超时/重试/熔断/健康）。
- [gics-mapping.md](gics-mapping.md)：Compass 行业字典 → GICS 映射与约束。
- [marketing-studio.md](marketing-studio.md)：**营销工作室**（与智慧大脑同级的一级入口：主动获客闭环：内容生产→分发→引流→复盘→监测；模板由插件包提供）。
- [data-policy.md](data-policy.md)：**底座数据治理**（行业无关数据边界 + check:base-data 门禁）。
- [ui-standards.md](ui-standards.md)：**UI 版式规范**（页面骨架/卡片/排版/侧栏/空态；基准页：插件市场、行业包）。

## 设计文档入口

- 契约与事件：`packages/agent-os/src/event-contracts/`
- 包数据访问（ADR-041）：[docs/decisions/ADR-041-pack-data-access-phase1.md](../decisions/ADR-041-pack-data-access-phase1.md)
- 迁移矩阵与阶段快照：[docs/spec/b3-migration-matrix.md](../spec/b3-migration-matrix.md)
- 同步日志（发行版回迁项）：[docs/spec/base-sync-log.md](../spec/base-sync-log.md)

