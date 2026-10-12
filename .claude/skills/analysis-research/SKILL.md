---
name: analysis-research
description: 分析研究类根技能。统一治理询盘分拣/分级/客户画像/竞品分析/成本核算/单证解析等分析式能力的分类入口,沉淀分析方法论与判断规则,作为岗位级分析技能(如询盘分拣员、市场研究员)的父分类。
industry: builtin
role: 分析研究
allowed-tools: Read, Grep, WebFetch, WebSearch
disable-model-invocation: true
---

# 分析研究类根技能(ANALYSIS)

## 能力清单 (can_do)

- 提供分析式技能的统一分类入口与能力注册表
- 沉淀分析方法论(规则引擎/打分模型/置信度阈值)
- 标准化分析输入 Schema(原始数据 + 上下文 + 历史样本)
- 标准化分析输出 Schema(结论 + 证据 + 置信度 + 建议动作)
- 支持岗位级分析技能的版本化与绑定至智能体
- 复用 Hermes research-workflow 编排多步分析链路
- 支持低置信度结果的人工二次确认兜底

## 约束条件 (cannot_do)

- 本根技能不可直接执行(disable-model-invocation: true),仅作为分类占位
- 不得基于不完整数据强下结论,信息不足须标记 "待人工确认"
- 不得修改原始数据源(邮件、CRM、单证)
- 涉及客户隐私/商业机密的数据不得外泄
- 分析结论须可追溯至原始证据(traceId 串联)
- 不得绕过 RBAC 工作空间隔离

## 所需工具 / 连接器

- Hermes research-workflow — 多步分析编排
- OpenClaw web-search — 实时市场情报检索
- industry-pack-sdk output-extractors — 结构化结论提取
- Hermes AuditLog — 分析决策审计追溯
