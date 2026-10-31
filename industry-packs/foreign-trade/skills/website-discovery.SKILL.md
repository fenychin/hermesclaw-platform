---
name: 企业官网发现
description: "通过公开搜索引擎与候选域名启发式评分，为目标企业定位最可能匹配的官方网址。适用于外贸、制造业、SaaS 拓客等需要先确定「目标企业是谁」的场景。"
version: 1.0.0
industry: foreign-trade
role: 情报检索员
allowed-tools: WebSearch, WebFetch, Read
disable-model-invocation: false
---

# 企业官网发现

基于公司名 + 已知 hint，调用 OpenClaw 公开 connector capability，产出候选官网 URL 列表（带 score + 来源）。

## 能力清单 (can_do)

- 输入 companyName（必填），可选 knownDomains / region / languageHints / depth（quick|standard|deep）
- 产出 companyName / websiteCandidates（[{url, score, source}]）/ primaryWebsite / discoveryConfidence（0..1）
- 依赖公开能力：web.search（L0 公开搜索）、web.fetch（L0/L1 静态抓取）、entity.extract（实体抽取）

## 约束条件 (cannot_do)

- depth=deep 且 region 属于 {RU,IR,KP,SY} 时必须触发人工审批（requiresApprovalWhen）
- 不得抓取需登录/付费墙的页面，仅限公开来源
- 输出必须带 discoveryConfidence 置信度，低置信度不得直接作为唯一事实引用

## 所需工具 / 连接器

- web.search — 公开搜索引擎
- web.fetch — 静态网页抓取
- entity.extract — 域名/实体抽取
