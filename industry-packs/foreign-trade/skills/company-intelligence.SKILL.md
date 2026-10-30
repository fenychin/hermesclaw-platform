---
name: 企业公开情报抽取
description: "从企业官网、搜索引擎摘要、新闻页等公开来源抽取结构化企业情报，输出可被 CRM / 销售工作流直接消费的统一画像。"
version: 1.0.0
industry: foreign-trade
role: 企业情报分析师
allowed-tools: WebFetch, Read, Grep
disable-model-invocation: false
---

# 企业公开情报抽取

基于已抓取的官网 HTML / 文本，结构化抽取企业画像；输出 schema：knowledge/extraction/company-schema.json。

## 能力清单 (can_do)

- 输入 companyName（必填），可选 officialWebsite / rawHtml / rawText / sources / language
- 产出统一画像字段：companyName / officialWebsite / websiteCandidates / products / regions / contacts / socials / latestSignals / confidence / sources / extractedAt / schemaVersion
- 依赖公开能力：entity.extract（LLM/正则实体抽取）、web.fetch（rawHtml/rawText 为空时补充抓取）

## 约束条件 (cannot_do)

- 仅限公开来源，不得抽取需登录/付费墙/个人隐私数据
- 输出必须符合 company-schema.json 契约（outputSchemaRef），禁止自由发挥字段
- 置信度 confidence 低于阈值的结果必须显式标注，不得伪装为高置信事实

## 所需工具 / 连接器

- entity.extract — 实体抽取
- web.fetch — 补充抓取
- company-schema.json — 输出契约（knowledge/extraction/）
