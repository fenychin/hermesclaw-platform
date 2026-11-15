## 本次唯一动作：写入审查报告文档（不改任何代码）

新建 `docs/design/config-doctor-plan-deep-review.md`，内容为上方已完成的深度审查全文，结构如下：

1. **元信息与审查方法**：审查对象（Config Doctor 执行方案）、审查日期 2026-11-11、方法（3 路代码探索 + 4 处关键事实亲自核实）
2. **总体结论**：方向正确、骨架可用；7 个 P0 使其不可开工；核心判断为「价值排序倒置」
3. **证据索引表**：4 条已核实事实及代码位置
   - `chat-route-service.ts:1004` `disableTools: preflight.simple`
   - `capability-registry.ts:338/392` `refreshCapabilityHealth` 实为写操作
   - `api/approvals/[id]/decide/route.ts:84-90` 自审隔离仅覆盖 `PUBLISH_REVIEW`
   - `ai-safety/auto-approve-policy.ts` `AI_AUTO_APPROVABLE_REASONS` 白名单制
4. **P0 阻断性缺陷 7 条**：自签闭环 / 事务包 IO / 只读诊断写库 / preflight 禁用工具 / 回滚安全网虚构 / 提示词注入传导为动作提案 / 部署形态单点门禁与工作区作用域缺失——每条含「问题—后果—修复建议」
5. **P1 设计缺陷 10 条**：脱敏与可修复性冲突、缺故障码分类学、探针假阳性、计划陈旧性、幂等并发、内核 deps 契约、租约校验越层、第三套实现风险、op 语义不明、反馈洪水与隐私
6. **P2 工程治理 6 条**：kill switch/配额/熔断、诊断 RBAC、AGENTS.md 独立审批、迁移兼容、审计动作注册纪律、测试缺口
7. **结构性问题**：价值排序倒置论证（可观测性应为 PR-0）
8. **修订后执行计划 PR-0 → PR-3**：含每 PR 范围、关键文件、验收门、止损点
9. **开放问题 3 条**：os.acadai.cn 形态、双人审批可行性、技术明细展示位置
10. **与 AGENTS.md 条款映射附录**：§3.5 / §4.2 / §6.2.1 / §6.5 / §6.7 / §12.2.3 / §12.3 / §12.4 / §13

不改动任何源码、schema、配置；不执行构建、迁移、部署；不创建其他文件。