---
name: 企业社媒足迹采集
description: "采集目标企业在 LinkedIn / X / Facebook / Instagram / YouTube / TikTok 等公开平台上的账号存在、近期动态、互动活跃度，输出结构化社媒画像。"
version: 1.0.0
industry: foreign-trade
role: 社媒情报官
allowed-tools: WebSearch, WebFetch, Read
disable-model-invocation: false
---

# 企业社媒足迹采集

枚举企业公开社交平台账号、近期内容、整体情感倾向；输出 schema：knowledge/extraction/social-schema.json。

## 能力清单 (can_do)

- 输入 companyName（必填），可选 officialWebsite / socialHints / depth（quick|standard|deep）/ region
- 产出 companyName / platforms / socialSignals / overallSentiment / confidence / sources / extractedAt / schemaVersion
- 依赖公开能力：web.search（平台内搜索）、web.fetch（公开页抓取）、entity.extract（@handle / 粉丝数 / 帖子抽取）

## 约束条件 (cannot_do)

- depth=deep 且 region 属于 {RU,IR,KP,SY} 时必须触发人工审批（requiresApprovalWhen）
- 不得采集非公开（需登录/好友关系）内容，不得绕过平台反爬限制
- 输出必须符合 social-schema.json 契约（outputSchemaRef）

## 所需工具 / 连接器

- web.search — 平台内搜索
- web.fetch — 公开页抓取
- entity.extract — 实体抽取
- social-schema.json — 输出契约（knowledge/extraction/）
