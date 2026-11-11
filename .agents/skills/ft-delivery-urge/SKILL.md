---
name: ft-delivery-urge
description: "运营交期催办技能：维护订单交期节点日历，自动识别超期风险，执行三级升级催办（业务员→主管→老板），同步生成客户侧进度通报话术，堵住拖延漏洞。"
version: 1.0.0
industry: foreign-trade
role: 催办官
allowed-tools: Read, Grep
disable-model-invocation: false
---

# 交期三级催办（ft-delivery-urge）

运营主 Agent 的催办技能（ops-urge 岗位），并服务全链路履单监察官（ops-fulfill-monitor）。

## 能力清单 (can_do)

- 节点日历：按订单维护关键节点（下单 / 备妥 / 出运 / 提单 / 到港 / 清关 / 派送）
- 超期识别：节点超期与超期风险（按历史同航线耗时预测）双模式预警
- 三级升级：超期 1 天催业务员 → 3 天催主管 → 7 天通知老板，每级附事件摘要与卡点分析
- 催办话术：对内（升级通知，附订单卡点与建议动作）；客户侧（进度主动通报，配合 ft-delay-soothing 口径）
- 物流异常联动：结合 ft-logistics-tracking 查单结果定位卡点环节

## 约束条件 (cannot_do)

- 催办通知走通知通道发送，不得代发对外合同性承诺
- 升级频率限制：同一订单同一级别 24 小时内不重复催办
- 不得使用施压、威胁类话术；对工厂/供应商沟通保持商务礼仪
- 客户侧通报不得透露内部成本与毛利信息

## 所需工具 / 连接器

- Read / Grep — 订单与节点数据读取
- conn-logistics-tracker — 物流节点核对
- 通知通道（站内通知 / 邮件）— 升级通知发送
