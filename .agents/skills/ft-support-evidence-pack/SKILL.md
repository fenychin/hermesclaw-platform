---
name: ft-support-evidence-pack
description: "客服证据归集技能：从邮箱（AgentMail 邮件通道）、工单平台（Zendesk API：工单/评论/附件）、聊天记录中只读归集客诉证据链，输出证据清单、时间线与责任判定建议，供止损决策与纠纷申诉使用。"
version: 1.0.0
industry: foreign-trade
role: 证据归集官
allowed-tools: WebFetch, Read, Grep
disable-model-invocation: false
---

# 客诉证据包归集（ft-support-evidence-pack）

客服主 Agent 的证据链技能（sup-evidence 岗位）。证据组合：Zendesk 工单平台 + 邮件通道双源。

## 能力清单 (can_do)

- Zendesk 侧（配置 ZENDESK_SUBDOMAIN + ZENDESK_API_TOKEN 环境变量后启用）：
  按 ticket id / 客户邮箱拉取工单列表、评论流、附件清单（GET /api/v2/tickets、/api/v2/tickets/{id}/comments）
- 邮件侧：经官方邮件通道收件箱检索与客诉相关的往来邮件（主题/附件/时间戳）
- 聊天记录侧：读取会话历史中客诉相关消息片段
- 输出证据包：证据清单（来源/时间/摘要）、按时间轴排列的事件线、责任判定建议（物流方/工厂/客户侧）、纠纷申诉材料要点
- 证据打包归档，关联到客户与订单

## 约束条件 (cannot_do)

- 只读拉取：不得在 Zendesk / 邮箱中修改、删除或代发任何内容
- 证据原文不得篡改；摘要必须可回溯到原文
- 入库前脱敏：客户手机号、支付账号等敏感字段脱敏处理
- API 凭据仅从环境变量注入，不得写入技能内容或对话输出

## 所需工具 / 连接器

- WebFetch — Zendesk REST API 只读调用
- conn-email / AgentMail 官方邮件通道 — 邮件证据源
- Read / Grep — 会话历史检索
