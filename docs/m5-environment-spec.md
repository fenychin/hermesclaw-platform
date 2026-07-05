# M5 环境规格文档

> 日期：2026-07-05
> 来源：M5 任务 0 环境确认 + 问题 1 配置转正

## Hermes Agent 版本

- **项目**：[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)
- **冻结版本**：v0.17.0 (2026.6.19)
- **沙盒克隆路径**：`d:\Users\frankfeny\Desktop\hermes-agent-sandbox`
- **安装方式**：`uv sync --extra mcp`

## 环境变量

### 必需

| 变量 | 说明 | 示例 |
|------|------|------|
| `HERMES_BIN` | Hermes 可执行文件绝对路径 | `D:\Users\frankfeny\Desktop\hermes-agent-sandbox\.venv\Scripts\hermes.exe` |

> **查找优先级**（由 `ProcessProvisioner.resolveHermesBinary()` 实现）：
> 1. 构造函数传入的 `hermesBin` 参数（来自 `HERMES_BIN` 环境变量或显式传入）
> 2. 在系统 `PATH` 的各目录中逐一查找 `hermes.exe` / `hermes.cmd` / `hermes.bat` / `hermes`，使用 Node.js `fs.accessSync` 验证可执行权限
> 3. 作为最终回退，尝试 `execSync("hermes --version")`
> 4. 全部失败 → `resolveHermesBinary()` 返回 `null`，`provision()` 在创建任何资源前抛出明确错误

### 可选

| 变量 | 说明 | 默认值 | 使用者 |
|------|------|--------|--------|
| `HERMES_MODEL_PROVIDER_API_KEY` | LLM Provider 凭据 | 无（从 Prisma secrets 表注入） | Hermes Agent 子进程 |
| `HERMES_WORKSPACE_DIR` | 工作目录 | 由 provisioner 根据 `workspaceRoot` 自动设置 | Hermes Agent 子进程 |
| `HERMES_SESSION_STORE_PATH` | 会话数据库路径 | `{workspaceDir}/sessions` | Hermes Agent 子进程 |
| `HERMES_LOG_DIR` | 日志目录 | `{workspaceDir}/logs` | Hermes Agent 子进程 |
| `HERMES_PROFILE` | Profile 名称 | `{workspaceId}-{runtimeId}` | Hermes Agent 子进程 |
| `HERMES_MCP_DEBUG` | 启用 MCP 调试日志 | `false` | HermesMCPClient |
| `HERMES_SKIP_TTY_CHECK` | 跳过 TTY 检查 | 不设置 | Hermes Agent 子进程（仅沙盒验证） |

## 工作目录结构

```
{os.tmpdir()}/hermesclaw-runtime/
  {workspaceId}/
    {runtimeId}/
      sessions/       ← HERMES_SESSION_STORE_PATH
      logs/           ← HERMES_LOG_DIR
```

## 启动命令

```bash
# 直接 spawn
hermes -p {workspaceId}-{runtimeId} mcp serve

# 通过 uv 启动（沙盒验证时使用 hermesSpawnArgs 覆盖）
uv run --directory {sandboxDir} hermes -p {profile} mcp serve
```

## MCP 协议版本

- 对齐 MCP 规范 **2025-06-18**（JSON-RPC 2.0 over stdio）
- Server info: `name: "hermes"`, `version: "1.26.0"`

## 可用 MCP 工具（10 个）

`conversations_list`, `conversation_get`, `messages_read`, `attachments_fetch`, `events_poll`, `events_wait`, `messages_send`, `channels_list`, `permissions_list_open`, `permissions_respond`

> 不含 memory 读写和通用 skill 执行工具。这是已知能力缺口（详见 `docs/m5-known-verification-gaps.md`）。
