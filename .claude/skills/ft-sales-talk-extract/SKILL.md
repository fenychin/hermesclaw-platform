---
name: ft-sales-talk-extract
description: "运营话术萃取技能：从成单与流失的沟通记录中提炼高转化话术模式（开场、报价应对、异议处理、催单话术），沉淀为可复制的话术模板库，反哺开发信与客服回复模板。"
version: 1.0.0
industry: foreign-trade
role: 复盘教练
allowed-tools: Read, Grep
disable-model-invocation: false
---

# 销冠话术萃取（ft-sales-talk-extract）

运营主 Agent 的复盘教练技能（ops-coach 岗位）。市场无现成技能（ClawHub 全网空白），为本轮唯一自研补位项。

## 能力清单 (can_do)

- 样本选取：按成单 / 流失分组抽取沟通记录（邮件往返、会话记录、报价记录）
- 模式提炼：高转化开场白、价格异议应对、交期质疑应对、沉默客户唤醒、催单话术的结构与语言特征
- 模板沉淀：输出话术模板卡（场景 / 触发条件 / 模板正文 / 适用语种），入库供开发信（ft-outreach-email）与客服应答（ft-delay-soothing）复用
- 对比复盘：成单 vs 流失的关键差异点（响应时长、跟进轮次、让步幅度）

## 约束条件 (cannot_do)

- 沟通记录中的客户个人信息、报价底价必须脱敏后方可进入模板
- 萃取结果标注「基于历史样本，仅供参考」，不得承诺复制成功率
- 不得把单一客户的话术原样外发（须经泛化改写）
- 模板入库走记忆沉淀流程，不直接修改治理策略

## 所需工具 / 连接器

- Read / Grep — 沟通记录与报价历史检索
- 记忆沉淀（Memory / Skill 草稿）— 模板入库通道
