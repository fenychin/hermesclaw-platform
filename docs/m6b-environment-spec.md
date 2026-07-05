# M6b 环境规格文档

> 日期：2026-07-05
> 来源：M6b 任务 0 环境确认

## OpenClaw Gateway 版本（冻结）

- **项目**：OpenClaw (npm 包 `openclaw`)
- **冻结版本**：v2026.6.11 (e085fa1)
- **安装方式**：`npm install -g openclaw@2026.6.11`
- **沙盒全局路径**：`C:\nvm4w\nodejs\node_modules\openclaw\`
- **CLI 可执行路径**：
  - `C:\nvm4w\nodejs\openclaw`（Unix shell wrapper）
  - `C:\nvm4w\nodejs\openclaw.cmd`（Windows cmd wrapper）
  - 入口：`C:\nvm4w\nodejs\node_modules\openclaw\openclaw.mjs`
- **本地源码沙盒（git clone，类比 hermes-agent-sandbox）**：
  - `d:\Users\frankfeny\Desktop\openclaw-sandbox\`
  - 克隆源：`https://github.com/openclaw/openclaw.git`
  - 冻结 tag：`v2026.6.11`（commit `e085fa1a3ffd32d0ea6917e1e6fb4ecbffbb77d2`）
  - 用途：M7 升级评估、影响分析、协议异构性假设失效检测（提供 `git diff v2026.6.11..v2026.6.x` 等精确对比能力）
  - 与 M5 沙盒的对等形态：
    - `hermes-agent-sandbox/` = Hermes Agent v0.17.0 (2026.6.19) 源码克隆
    - `openclaw-sandbox/` = OpenClaw v2026.6.11 (e085fa1) 源码克隆
  - **使用 `cd openclaw-sandbox && node openclaw.mjs --version` 即可在沙盒目录内独立运行任何 OpenClaw 命令，与全局 npm install 完全一致**
- **对比 M5 沙盒**（Hermes Agent）：
  - `d:\Users\frankfeny\Desktop\hermes-agent-sandbox\`（`uv sync --extra mcp` 构建的源码仓库）
  - `d:\Users\frankfeny\Desktop\hermes-agent-sandbox\.venv\Scripts\hermes.exe`（Python venv wrapper）
  - 注意：M5 Hermes Agent 以**源码克隆**形式存在（有完整的 `.venv`、`hermes_cli/`、`gateway/` 等源码目录），而 M6b OpenClaw 以 **npm 全局安装**形式存在（仅二进制/脚本，无源码仓库）

## 环境变量

### 必需（HermesClaw 项目侧）

| 变量 | 说明 | 示例 |
| ---- | ---- | ---- |
| `OPENCLAW_GATEWAY_URL` | Gateway WebSocket 地址 | `ws://127.0.0.1:18789`（默认） |
| `OPENCLAW_GATEWAY_TOKEN` | Gateway 认证 Token | 由 `openclaw gateway` 自动生成（可选，`auth=none` 时无需） |

### OpenClaw 配置

- **配置文件**：`C:\Users\frankfeny\.openclaw\openclaw.json`
- **状态目录**：`C:\Users\frankfeny\.openclaw\`
- **Gateway 绑定**：loopback (127.0.0.1)，端口 18789
- **日志文件**：`C:\Users\FRANKF~1\AppData\Local\Temp\openclaw\openclaw-2026-07-05.log`

## 通信协议

| 特性 | OpenClaw Gateway | Hermes Agent (M5) |
| ---- | ---- | ---- |
| **传输层** | WebSocket (ws://) | stdio (child_process.spawn) |
| **消息格式** | JSON-RPC 2.0 风格 | JSON-RPC 2.0 (MCP 2025-06-18) |
| **握手机制** | connect.challenge → connect.challenge.response → connected | MCP initialize → initialized |
| **认证方式** | Token / auth=none | 无（进程级隔离） |
| **请求模式** | request/response + event push | request/response + notification |

### WebSocket 握手流程

```text
Client                          Gateway
  |                                |
  |--- ws://127.0.0.1:18789 ----->|
  |                                |
  |<-- connect.challenge ----------|
  |    {nonce: "uuid", ts: ...}    |
  |                                |
  |--- connect.challenge.response >|
  |    {nonce: "uuid"}             |
  |                                |
  |<-- connected ------------------|
  |                                |
  |--- request (health) --------->|
  |<-- response (ok:true) --------|
```

## Gateway 启动命令

```bash
# 开发模式（auth=none，仅 loopback）
openclaw gateway run --port 18789 --force --allow-unconfigured --auth none

# 生产模式（auth=token）
openclaw gateway run --port 18789 --force

# 健康检查
openclaw gateway call health --json

# 状态查询
openclaw gateway call status --json
```

## 已知限制（沙盒环境）

| 限制 | 说明 | 影响 |
|------|------|------|
| **WebSocket 握手** | OpenClaw Gateway 要求 `connect.challenge` 握手，裸 WebSocket 客户端（Node.js ws lib）无法直接接入；需通过 `openclaw gateway call` CLI 桥接或实现完整握手协议 | GatewayClient.connect() 需要实现挑战-响应握手 |
| **Channel 凭据** | 沙盒环境中暂未配置真实 Telegram Bot Token；渠道功能接口已验证但未走通完整消息收发 | 端到端消息发送步骤延后验证 |
| **Device Pairing** | 设备配对涉及物理设备（移动端扫码→配对请求），沙盒无法模拟 | 仅验证 API 响应格式，不验证真实配对流程 |
| **MCP Server** | 沙盒中未配置任何 MCP Server | 仅验证列表查询正常返回空 |

## 现有 Adapter 架构（M6b 新增）

```text
apps/web/src/lib/server/adapters/openclaw/
├── gateway-client.ts           # CLI Bridge 客户端（execSync openclaw ...）
├── channel-config.ts           # Channel 配置与消息收发
├── mcp-registry.ts             # MCP Server 注册表查询
├── device-pairing.ts           # Device 配对与 Token 管理
├── execution-event-adapter.ts  # Gateway 事件 → ExecutionEvent + ActionReceipt
├── client.ts                   # [DEPRECATED] 旧 HTTP 客户端
├── mock.ts                     # [DEPRECATED] Mock 实现
├── event-emitter.ts            # [DEPRECATED] 兼容层 → @hermesclaw/openclaw-adapter
├── execution-bus.ts            # [DEPRECATED] 兼容层 → @hermesclaw/openclaw-adapter
├── index.ts                    # [DEPRECATED] 兼容层
└── types.ts                    # [DEPRECATED] 兼容层
```

## 重要：@/ 别名依赖声明

以上 M6b 新增的 5 个 adapter 文件（gateway-client、channel-config、mcp-registry、device-pairing、execution-event-adapter）中有 **4 个** 使用了 `@/` 路径别名导入（Prisma、receipt-store、audit、utils 等）。这些文件**只能在** apps/web 的 Next.js/Turbopack/Vitest（已配置 alias）环境中运行，**不能在** `tsx` 裸运行时直接执行。

这是**有意设计的**——它们属于 apps/web 集成层，不需要被沙盒脚本（tsx）直接 import。需要验证的映射逻辑（`mapGatewayEventToExecutionEvent`）已通过 M6b 核心链路 E2E 测试（`m6b-core-e2e.test.ts`，在 apps/web vitest 环境下运行）覆盖。

对比 M5（`session-adapter.ts` 使用 `await import("@/lib/...")` 是 tsx 环境适配妥协），M6b 的设计更干净——集成代码不再尝试兼容 tsx 裸运行时，彻底走 apps/web vitest 验证路径。
