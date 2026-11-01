---
name: 企业公开情报抽取
description: 从企业官网、搜索引擎摘要、新闻页等公开来源抽取结构化企业情报， 输出可被 CRM / 销售工作流直接消费的统一画像。

version: 1.0.0
---

# 企业公开情报抽取

从企业官网、搜索引擎摘要、新闻页等公开来源抽取结构化企业情报， 输出可被 CRM / 销售工作流直接消费的统一画像。


## 适用场景

- 结构化抽取
- 公开情报
- 可机读

## 输入规格

- `required`：companyName
- `optional`：officialWebsite,rawHtml,rawText,sources,language
- `fieldTypes`：[object Object]

## 输出规格

（未定义）

## 执行要求

1. 严格按上方输入/输出规格处理请求，禁止省略或自创字段。
2. 资料未覆盖的数字、日期、价格等事实标注「待确认」，禁止编造。
3. 自动化等级：L2（超出授权范围的动作须转人工确认）。
