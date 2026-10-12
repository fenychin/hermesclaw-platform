---
name: general-utility
description: 通用工具类根技能。统一治理客户跟进/A/B 测试/单据流转等跨岗位通用能力的分类入口,沉淀可复用工作流模板,作为不归属于特定行业或岗位的通用技能父分类。
industry: builtin
role: 通用工具
allowed-tools: Read, Write, Edit, Grep
disable-model-invocation: true
---

# 通用工具类根技能(GENERAL)

## 能力清单 (can_do)

- 提供通用工具类技能的统一分类入口与能力注册表
- 沉淀跨岗位工作流模板(跟进/测试/流转/通知)
- 标准化通用输入 Schema(任务上下文 + 触发条件 + 执行参数)
- 标准化通用输出 Schema(执行结果 + 状态变更 + 下一步建议)
- 支持通用技能的版本化与绑定至智能体
- 复用 Hermes orchestration DAG 引擎编排多步任务
- 支持定时触发/事件触发/手动触发三种调度模式

## 约束条件 (cannot_do)

- 本根技能不可直接执行(disable-model-invocation: true),仅作为分类占位
- 不得执行高风险操作(删除/支付/合同签署)须人工审批
- 不得绕过 harness proposal 审批闭环
- 通用技能的执行结果须写入 AuditLog 可审计
- 不得绕过 RBAC 工作空间隔离
- 涉及多智能体协作时须通过 SkillBinding 走审批绑定

## 所需工具 / 连接器

- Hermes orchestration DAG 引擎 — 多步任务编排
- Hermes harness proposal — 审批闭环
- Hermes AuditLog — 执行审计
- industry-pack-sdk critical-action-registry — 高危动作注册
