---
name: ft-logistics-tracking
description: "客服穿透查单技能：按订单号或运单号聚合查询国际承运商（3100+，DHL/FedEx/UPS/ EMS 等）与国内快递的物流轨迹与签收状态，识别清关延迟、派送失败、包裹退回等异常节点，支撑客服 3 分钟内给客户有据回复。"
version: 1.0.0
industry: foreign-trade
role: 穿透查单官
allowed-tools: WebSearch, WebFetch, Read
disable-model-invocation: false
---

# 物流轨迹穿透查单（ft-logistics-tracking）

客服主 Agent「黄金 3 分钟查单与有据止损」的查单执行技能。输入订单号/运单号，输出结构化查单卡片。

## 能力清单 (can_do)

- 输入：trackingNumber（必填）、carrierHint（可选承运商提示）、orderNo（可选订单关联）
- 轨迹聚合：国际承运商（官网公开查询页 / 通用聚合查询服务）+ 国内快递（邮政/顺丰/通达系）双通道查询
- 异常节点识别：清关滞留、派送失败、地址不全、退回在途、超期未更新
- 输出：查单卡片（当前节点 / 最新事件时间 / ETA / 异常原因 / 客服回复口径建议）
- 异常件自动标记升级建议（转 sup-cooling 情绪降温 / ops-urge 催办）

## 约束条件 (cannot_do)

- 仅做公开轨迹查询，不得登录或绕过承运商反爬限制
- 不得修改订单、不得代表公司承诺赔偿（转审批）
- 查询失败时明确报告失败原因，不得编造轨迹节点
- 单次会话查询上限 20 单，超出建议批量导出人工处理

## 所需工具 / 连接器

- WebSearch / WebFetch — 承运商公开轨迹页查询
- Read — 读取订单表中的运单号映射
- conn-logistics-tracker — 物流轨迹连接器（多承运商聚合，若已配置）
