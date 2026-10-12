---
name: generation-content
description: 内容生成类根技能。统一治理文本/邮件/报价单/报告/PPT/落地页等生成式能力的分类入口,沉淀可复用 prompt 模板与输出 Schema,作为岗位级生成技能(如开发信撰写员、报价代理)的父分类。
industry: builtin
role: 内容生成
allowed-tools: Read, Write, Edit
disable-model-invocation: true
---

# 内容生成类根技能(GENERATION)

## 能力清单 (can_do)

- 提供生成式技能的统一分类入口与能力注册表
- 沉淀可复用 prompt 模板(开发信、报价单、报告、PPT、落地页等)
- 标准化输出 Schema(结构化 JSON + Markdown 双形态)
- 支持岗位级生成技能的版本化与绑定至智能体
- 复用 OpenClaw 生态的 artifact-writer 物化生成结果
- 支持 streaming 输出与中断恢复

## 约束条件 (cannot_do)

- 本根技能不可直接执行(disable-model-invocation: true),仅作为分类占位
- 不得生成违反安全合规的内容(色情/暴力/儿童不良信息等)
- 生成涉及金额/合同/法律条款的内容须人工二次审核
- 不得伪造数据来源,引用须标注 traceId
- 不得绕过 RBAC 工作空间隔离

## 所需工具 / 连接器

- OpenClaw artifact-writer — 生成结果物化与完整性校验
- industry-pack-sdk validateSkillMd — 子技能 SKILL.md 规范校验
- Hermes MarkdownRenderer — 渲染生成内容预览
