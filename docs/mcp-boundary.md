# MCP 边界文档（U2 — v3.44.10-dev）

## 文档目的

明确 `mcp-registry`（OpenClaw 治理面）与 `mcp-client`（Hermes 执行面）的职责边界，消除"两套并行实现"的认知误区。

**结论：两者本就是不同概念，不存在重复造车，仅文档化边界即可。**

---

## 边界定义

### A 套：mcp-registry（OpenClaw 治理面）

| 维度 | 内容 |
|------|------|
| **文件** | [adapters/openclaw/mcp-registry.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/adapters/openclaw/mcp-registry.ts) |
| **三域归属** | OpenClaw 执行域 |
| **职责** | MCP Server 的注册、配置、生命周期管理（list/show/status/add/unset/probe） |
| **数据源** | OpenClaw Gateway CLI（`openclaw mcp list/add/unset/probe`） |
| **协议** | CLI Bridge（spawnSync 调用 openclaw CLI） |
| **管理对象** | "有哪些 MCP Server 可用"（注册表） |
| **不负责** | 不执行 MCP 工具调用，不建立 stdio/SSE 连接 |
| **API 路由** | `/api/openclaw/mcp`（GET 列表 / POST 添加 / DELETE 删除 / POST [name] 探测） |
| **前端** | `/settings/mcp-servers`（MCP Server 管理页） |
| **治理** | 通过 GatewayClient CLI Bridge + RBAC（VIEWER/ADMIN） |

### B 套：mcp-client（Hermes 执行面）

| 维度 | 内容 |
|------|------|
| **文件** | [adapters/hermes/mcp-client.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/adapters/hermes/mcp-client.ts) |
| **三域归属** | Hermes 控制域 |
| **职责** | 与 MCP Server 建立 stdio 连接，执行 JSON-RPC 2.0 工具调用 |
| **数据源** | Hermes Agent 子进程（`hermes mcp serve`）的 stdin/stdout |
| **协议** | JSON-RPC 2.0 over stdio（MCP 规范 2025-06-18） |
| **管理对象** | "如何与 MCP Server 通信"（执行层） |
| **不负责** | 不管理 MCP Server 注册，不增删改 Server 配置 |
| **调用方** | `session-adapter.ts`（通过 RuntimePool 获取租约 → spawn 子进程 → MCP 调用） |
| **治理** | ActionReceipt + AuditLog（`mcp.tool.called`） |

---

## 协作关系

```
用户注册 MCP Server（治理面）
  ↓
  A 套 mcp-registry.addMCPServer("filesystem", ...)
    → openclaw mcp add filesystem ...
    → 写入 OpenClaw Gateway 注册表
  ↓
用户发起 Chat（执行面）
  ↓
  session-adapter → RuntimePool 获取租约
    → spawn hermes mcp serve 子进程
    → B 套 mcp-client.callTool("messages_send", ...)
    → JSON-RPC 2.0 over stdio
    → ActionReceipt + AuditLog
```

**关键区别**：
- A 套管理的是**外部 MCP Server**（如 filesystem、github 等，注册到 OpenClaw）
- B 套连接的是**Hermes Agent 自身**（hermes mcp serve，通过 stdio 调用其消息类工具）

两者**不重叠**：
- A 套不建立 stdio 连接
- B 套不管理注册表

---

## UIRR 决策表

| 层 | A 套 mcp-registry | B 套 mcp-client |
|---|------------------|----------------|
| L1 Industry Pack | ❌ | ❌ |
| L2 Harness 治理 | ✅ RBAC + 审计 | ✅ ActionReceipt + 审计 |
| L3 OpenClaw 上游 | ✅ openclaw mcp CLI | ❌（不涉及） |
| L4 Hermes Agent 上游 | ❌（不涉及） | ✅ hermes mcp serve |
| L5 既有 adapter | ✅ 已完整 | ✅ 已完整 |
| **结论** | 复用，不自研 | 复用，不自研 |

---

## 后续路线图

| 阶段 | 动作 | 状态 |
|------|------|------|
| M1（已完成） | `/api/openclaw/mcp` 路由级 e2e 测试（12/12 通过） | ✅ |
| B.2（待启动） | mcp-registry 打通到 CapabilityRegistry（§3.1.1） | 📋 |
| M5b（待启动） | B 套 mcp-client 补齐 memory/skill MCP 工具调用 | 📋 |

---

## 变更记录

| 版本 | 日期 | 变更 |
|------|------|------|
| v1.0 | 2026-07-13 | U2 初始文档化边界，明确两者非重复实现 |
