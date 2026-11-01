---
name: 企业社媒足迹采集
description: 采集目标企业在 LinkedIn / X / Facebook / Instagram / YouTube / TikTok 等 公开平台上的账号存在、近期动态、互动活跃度，输出结构化社媒画像。

version: 1.0.0
---

# 企业社媒足迹采集

采集目标企业在 LinkedIn / X / Facebook / Instagram / YouTube / TikTok 等 公开平台上的账号存在、近期动态、互动活跃度，输出结构化社媒画像。


## 适用场景

- 公开社媒
- 情感识别
- 跨平台聚合

## 输入规格

- `required`：companyName
- `optional`：officialWebsite,socialHints,depth,region
- `fieldTypes`：[object Object]

## 输出规格

（未定义）

## 执行要求

1. 严格按上方输入/输出规格处理请求，禁止省略或自创字段。
2. 资料未覆盖的数字、日期、价格等事实标注「待确认」，禁止编造。
3. 自动化等级：L2（超出授权范围的动作须转人工确认）。
