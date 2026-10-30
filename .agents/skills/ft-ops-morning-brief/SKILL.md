---
name: ft-ops-morning-brief
description: "运营经营早报技能：每日 9 点前聚合昨日全局经营数据（询盘、成交、发货、客诉、回款、库存预警），生成老板早报（昨日概览 / 今日风险清单 / 待决策项），支撑老板驾驶舱决策。"
version: 1.0.0
industry: foreign-trade
role: 早报官
allowed-tools: Read, Grep
disable-model-invocation: false
---

# 经营早报驾驶舱（ft-ops-morning-brief）

运营主 Agent 的数据聚合技能（ops-brief 岗位）。

## 能力清单 (can_do)

- 数据聚合：从平台数据源汇总昨日核心指标 —— 新询盘数 / 回复率 / 成交订单 / 发货单 / 客诉新增与关闭 / 回款与汇率敞口
- 风险清单：超期未发货、客诉未关闭、库存缺货预警（来自 ft-inventory-risk-radar）、评价风险（来自 ft-review-invite）
- 早报模板：昨日概览（同比环比）→ 今日风险清单（按影响排序）→ 待决策项（需老板拍板的事项与建议）
- 定时产出：配合用户级定时任务（UserSchedule）每日 9 点前推送

## 约束条件 (cannot_do)

- 数据源只读聚合，不得替代财务对账（资金类数字以财务系统为准）
- 数据缺失时显式标注「数据缺失」，不得估算填充
- 不得在早报中展示具体客户联系信息（只报数量与订单号）
- 汇率与合规口径以系统配置为准，不得自行引用外部即时汇率作为结算依据

## 所需工具 / 连接器

- Read / Grep — 各业务数据源读取
- conn-email — 早报推送（单收件人，走门禁）
