# DeepSeek Harness（dsh）Code Wiki

> 分析对象：`d:\Users\frankfeny\Desktop\deepseek-harness-master\deepseek-harness-master`
>
> | 项目 | 信息 |
> |---|---|
> | 名称 | DeepSeek Harness（CLI 命令 `dsh`） |
> | 开发方 | [DeepSeek AI](https://deepseek.com) |
> | 版本 | 0.1.1-rc.2（developer preview，存在破坏性变更） |
> | 许可证 | MIT |
> | 语言/运行时 | TypeScript（全 ESM，`strict: true`），Node.js `^22.19.0 \|\| >=24` |
> | 包管理 | pnpm workspaces（锁定 `pnpm@11.7.0`，经 Corepack 启用） |
> | 插件框架 | Cordis（vendored 于 `vendor/`） |
> | 核心理念 | **Everything is a plugin** —— 模型适配器、工具注册表、会话日志、Agent 循环本身都是插件 |

---

## 目录

1. [项目概览](#1-项目概览)
2. [总体架构](#2-总体架构)
3. [仓库目录结构](#3-仓库目录结构)
4. [主要模块职责](#4-主要模块职责)
5. [关键类与函数说明](#5-关键类与函数说明)
6. [依赖关系](#6-依赖关系)
7. [项目运行方式](#7-项目运行方式)
8. [扩展开发指引](#8-扩展开发指引)
9. [附录 A：ctx 服务键速查表](#附录-actx-服务键速查表)
10. [附录 B：模型可见工具清单](#附录-b模型可见工具清单)

---

## 1. 项目概览

DeepSeek Harness 是一个开源的 **Agent Harness（智能体运行时骨架）**。它把"驱动一个 LLM Agent 完成任务"所需的全部能力——模型调用、工具执行、会话持久化、审批、沙箱、子代理、Web UI 等——拆成可独立替换的 Cordis 插件。

三个关键特征：

- **一切皆插件**：没有需要打补丁的特权核心；扩展 dsh 的方式是"在其它插件旁边挂载一个新插件"。所有注册都是 effect（效果），插件卸载时自动回退。
- **配置驱动组合**：一次运行的 dsh 是一棵由分层配置（bundle → profile patch → home patch → `--patch` 覆盖层）在启动时组合出的插件树；任何一行配置都可以被上层补丁替换。
- **能力缝（Capability Seam）**：每个可替换能力由三角色构成——Service Definition（声明接口）/ Service Provider（实现）/ Consumer（通常是模型可见工具）。换掉 Provider 即改变整个产品的行为（例如把文件系统与子进程指向远程沙箱，Bash、PTY、LSP 随之整体迁移）。

官方自带两套开箱即用的 profile：

| Profile | 组合 | 形态 |
|---|---|---|
| `web` | `dsh-base` + `dsh-web-app` | 浏览器 GUI，默认监听 `127.0.0.1:3080` |
| `headless` | `dsh-base` + `dsh-headless` | 一次性单任务运行器，无服务器、无 UI |

---

## 2. 总体架构

### 2.1 分层视图

```text
┌──────────────────────────── 交互面 ────────────────────────────┐
│  Web GUI (apps/web + packages/client/*)                        │
│  CLI (apps/cli: dsh web / --profile headless)                  │
│  自动化: SDK(JSON-RPC stdio) / ACP 服务器 / Typert API 网关     │
├──────────────────────────── 产品主干 ─────────────────────────┤
│  agent-loop(ReactLoopAgent) ← agent ← tools ← system-prompt    │
│        ↓ stream()                    ↓ execute()               │
│  llm(适配器缝)                       工具执行管线(五段瀑布)      │
│        ↑ 会话日志 session(append-only) 是模型上下文唯一事实源    │
├────────────────────────── 能力缝 / 执行世界 ───────────────────┤
│  shell(bash/pwsh)   fs(read/write/edit/glob/grep)              │
│  subprocess(进程基座, node-pty)   sandbox(Landlock/Seatbelt/…) │
│  terminal(持久 PTY×6 工具)   lsp(语义导航)   mcp(外部工具桥)    │
├──────────────────────────── 平台服务 ─────────────────────────┤
│  settings / credentials / approval / commands / storage        │
│  session-persistence(JSONL/SQLite) / attachment / spill / jobs │
│  subagent / workflow / skill / goal / plan / schedule / todo   │
├──────────────────────────── 框架底座 ─────────────────────────┤
│  vendor/cordis(Context·Service·事件·Loader)  cosmokit  timer … │
└────────────────────────────────────────────────────────────────┘
```

### 2.2 Cordis 框架核心概念

Cordis 是 vendored 进仓库的插件框架（`vendor/cordis`），要点：

- **插件**：实现 `Service` 的对象——可以是带可选 `inject` 与 `apply(ctx)` 字段的函数，也可以是生命周期由框架管理的 Service 子类。
- **Context（上下文）**：服务的仓储。每个服务以稳定的键占位（如 `ctx.tools`、`ctx.llm`、`ctx.sessions`），其他插件按键查找服务而非导入具体实现。
- **依赖注入**：通过 `static inject = [...]` 声明依赖，插件等到所需服务存在才激活——装载顺序由服务需求表达，而非手工启动序列。
- **类型化事件**：服务用 TypeScript declaration merging 声明事件名，四种派发模式：
  - `emit`：不等待、观察、无返回值；
  - `parallel`：等待、并行、无返回值；
  - `serial`：等待、按注册顺序、有返回值；
  - `waterfall`：链式传递返回值（等价 around 中间件）。**waterfall 监听器必须调用 `next()` 向下游委托，不调用即短路**——这是"单一决策权"事件的基础语义（如审批、pre-step 否决）。
- **注册皆 effect**：prompt 段、工具 schema、适配器、Provider、监听器都经 `ctx.effect()` / `ctx.on()` 安装并返回 disposer，热重载与卸载据此可预测地回退。
- **Loader 配置（cordis.yml）**：支持 `!!js` 表达式节点、entry 级 `config` 插值、每次挂载决策求值的 `disabled` 字段，以及 overlay 叠加机制。
- **作用域（Scope）**：dsh 在 Cordis 上叠加了带标签的 Scoped Context——注册可见性沿父链向下继承、事件准入沿父链向上扩展，是子代理隔离与工具限制下放的基础（见 `packages/core/scope`）。

### 2.3 能力缝（Capability Seam）

一个能力缝 = 三角色，缺一不可：

```text
Service Definition（接口声明，挂在 ctx.<key>）
        ↓ 实现                    ↑ 使用
Service Provider            Consumer（多为模型可见工具）
（可整体替换）              （schema 加入提示词装配）
```

典型例子：文件系统与子进程共享同一个"执行世界"，把两者都指向 E2B 远程沙箱后，bash、PTY 终端、LSP 全部随迁，无需 fork 任何上层消费者（见 `packages/e2b`）。

### 2.4 分层组合：Profile 与 Bundle

启动时的插件树按以下顺序叠加到空条目表上（后者覆盖前者同 `id` 行，或插入新行）：

```text
① bundle 层：profile 声明的 bundles 顺序（base → web-app/headless）
② profile 用户层：$DSH_HOME/profiles/<name>/cordis.patch.yml
③ home 用户层：$DSH_HOME/cordis.patch.yml（机器级偏好）
④ overlays：--patch 文件（argv 序）+ agent-presets 根注入 + 遥测开关补丁
```

- 每个 bundle 在自己的 `package.json` 中以 `"dsh": {"bundle": {"patch": "./cordis.patch.yml"}}` 自我声明；
- 每个 profile 是 `$DSH_HOME/profiles/<name>` 下含 `package.json`（声明 `dsh.profile.bundles`）、空 `cordis.patch.yml` 与 `pnpm-workspace.yaml` 的目录；
- 内置模板：`web = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']`，`headless = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless']`；
- 用 `dsh --profile web --dump-config` 可打印本机实际启动的完整补丁树（每行标注来源）。

### 2.5 回合执行流（Turn Flow）

**step** = 一次模型请求及其调用的工具；**turn** = 零或多个 step。

```text
turn/start                                   ← 持久会话事件
  claim 下一步输入 + 一条排队消息
  装配 prompt sections + tool schemas
  → agent/pre-step   (waterfall) reject | enter(messages)   ← 决定模型看到什么
     step/start
     追加 user/message；从日志派生模型历史 deriveMessages()
     agent/request → llm/stream(waterfall) → assistant/chunk* → assistant/message
     tool/call* → tools/pre-execute(allow/deny/ask)
                → tools/execute(around) → tools/post-execute(accept/block)
                → finalizeContent(工具自定义) → tools/result(冻结广播)
     step/end
     工具欠下一次请求或新输入到达 → claim → 下一个 step
  → agent/turn-stopping (serial)
turn/end                                     ← 持久会话事件
```

其中 `turn/*`、`step/*`、`user/message`、`assistant/*`、`tool/*` 为持久会话事件；`agent/*`、`tools/*`、`llm/stream` 为活扩展点（waterfall 监听器须调 `next()`）。

### 2.6 会话日志：唯一事实源

- 会话日志是 append-only 的 `SessionEvent` 流，也是模型上下文的唯一事实源；`deriveMessages()` 从日志投影出模型历史，原始 `assistant/chunk` 保留重放与 UI 保真度。
- **Model-visible ⟺ logged 不变式**：凡进入模型请求的内容必须能从日志重建（运行时有 invariant 断言）；新增模型可见输入必须新增 `SessionEventMap` 事件。
- fork、resume、transcript、telemetry、persistence 全部从该流派生；崩溃恢复不截断日志而是合成 `turn/end {reason:'interrupted'}` 等终态事件。
- 存储格式版本 `SESSION_FORMAT_VERSION = 0`（SQLite 后端用单调递增 `SCHEMA_VERSION`）；压缩（compaction）以 surface 层 replace 实现且保持可重放。

### 2.7 Host / Client 双面编译

TypeScript 工程被组织为两个互不相交的聚合程序（Project References）：

| 文件 | 角色 |
|---|---|
| `tsconfig.json` | 解决方案根（仅引用两个聚合，自身不成程序；也是 tsx 运行 examples/scripts 的解析入口） |
| `tsconfig.host.json` | Host 聚合：Node 侧包、examples、tests、scripts、website |
| `tsconfig.client.json` | Client 聚合：`packages/client/*`、`apps/web` |
| `tsconfig.base.json` | 共享 compilerOptions 与 source `paths` 映射（vitest 解析门面） |

两侧各自对同名 Context 键做 declaration merging，放进同一个 `ts.Program` 会冲突，因此保持两个聚合。唯一例外是 `api/remotes`（双 face 拆分构建，Host 先行生成 Typert 契约）。构建顺序：

```sh
tsc -b tsconfig.host.json && tsdown --env.DSH_BUILD_FACE host
tsc -b tsconfig.client.json && tsdown --env.DSH_BUILD_FACE client
pnpm run build:web   # vite 构建前端 dist
```

---

## 3. 仓库目录结构

```text
deepseek-harness/
├─ vendor/                 Vendored Cordis 源码（cordis/cosmokit/hmr/loader/schemastery/timer…，
│                          清单与同步流程见 vendor/README.md）
├─ packages/               @deepseek-ai/dsh-<pkg> 工作区包，packages/<group>/<pkg>/ 两级分组
│  ├─ core/                产品 API 主干：scope/session/system-prompt/tools/agent/agent-loop…
│  ├─ llm/                 LLM 能力：llm 接口 + token-meter 计量
│  ├─ shell/ fs/ subprocess/ terminal/ sandbox/ lsp/ mcp/ e2b/   执行世界能力缝
│  ├─ web/                 Web 能力：search/fetch provider + tool-web Consumer
│  ├─ subagent/ workflow/ jobs/ skill/ todo/ plan/ goal/ compaction/ spill/
│  │  schedule/ preset/ guard/ hooks/ extensions/ context/       任务协作子系统
│  ├─ session/ storage/ settings/ credentials/ identity/ feedback/ attachment/
│  │                                                            平台服务
│  ├─ interaction/         审批/命令/权限预设/user-questions/tool-ask-user 人机协作平面
│  ├─ api/                 gateway(Typert RPC 双面端点) + remotes(BFF 门面)
│  ├─ typert/              类型图生成器/loader/registry（@Remote RPC 契约）
│  ├─ sdk/                 JSON-RPC 协议 + server(stdio) + TypeScript client
│  ├─ acp/                 自动化专用 Agent Client Protocol 服务器
│  ├─ client/ host/        Web GUI 的浏览器半区(~46 个 ui-* 插件)与宿主半区(webserver/apiproxy)
│  ├─ boot/                app-boot(profile/bundle 组合) + cmdline(启动参数交接)
│  ├─ bundle/              可安装补丁层：base / web-app / headless
│  ├─ util/                零依赖工具库（brand/paths/home-paths/timeout/atomic-write…）
│  └─ examples/ test-support/ support/                          示例与测试基建
├─ apps/
│  ├─ cli/                 dsh CLI 入口（bin.ts/args.ts/profile-boot.ts/plugin.ts/dump-config.ts）
│  └─ web/                 Web 前端 Vite 应用（@deepseek-ai/dsh-web-frontend，产出 dist）
├─ native/landlock-run/    @deepseek-ai/node-addon-landlock-run 原生模块源码（Linux Landlock 沙箱 runner）
├─ python/                 Python SDK 与打包运行时（python/sdk、python/sdk-runtime）
├─ examples/               基于 packages/examples bundle 的可直接运行 cordis.yml 叶子示例
│                          （acp-agent / mcp-memory / web-cordis）
├─ docs/                   架构文档、子系统参考(subsystems/)、cookbook、术语表、事后复盘等
├─ scripts/                仓库门禁与生成器（run-gates.ts、gen-*-catalog.ts、verify-*.ts…）
├─ website/                选编双语 docs 的 VitePress 投影站
├─ .agents/notes/          Agent Notes（非平凡变更必须附带的决策记录）
├─ .github/workflows/      ci.yml / e2e.yml / e2b-e2e.yml / release.yml / sandbox.yml
└─ AGENTS.md (=CLAUDE.md)  贡献者/代理守则；lefthook.yml Git 钩子配置
```

---

## 4. 主要模块职责

### 4.1 core 组 —— 产品 API 主干（`packages/core/`）

| 子包 | ctx 键 | 职责 |
|---|---|---|
| `scope` | （纯库，无键） | 打标签的 Scoped Context 与作用域层机制：注册沿父链 DOWN 继承、事件准入 UP 扩展；子代理隔离、工具限制下放的基座 |
| `session` | `ctx.sessions` | append-only `SessionEvent` 日志 + 内存 store；`deriveMessages()` 投影模型历史；surface 投影层支持压缩 replace；fork/resume/崩溃修复 |
| `system-prompt` | `ctx.systemPrompt` | 四类 provider（section/context/variable/tools）汇成的提示词装配流水线；`system-prompt/assemble` waterfall 允许任意插件改写结果 |
| `tools` | `ctx.tools` | `ToolRuntime`：工具注册、可见性 restrict/单调 guard/呈现模式 presentAs、审批接缝、五段执行事件管线；向 agent-loop 暴露并行调度器 |
| `agent` | `ctx.agents` | `AgentRegistry` 服务、`Agent` 接口（inbox/followup/steer/inject/cancel）、initiator 进程局部边界、每步装配与 `agent/*` 活事件派发（不含循环逻辑） |
| `agent-loop` | `ctx.agentLoop` | 唯一含具体循环逻辑的包：内部驱动包私有的 `ReactLoopAgent`，实现 `AgentFactory` 并经 `ctx.agents.setFactory()` 注册自己；默认并行工具上限 10，exclusive 工具形成 barrier |
| `agent-default-model` | `ctx.agentDefaultModel` | 默认模型选择的默认 Provider（薄包；base bundle 默认 deepseek-official / deepseek-v4-flash） |

### 4.2 LLM 能力组（`packages/llm/`）

- **`llm/llm`**：消息与流式词汇表 + 适配器接缝。`LlmRuntime`（`ctx.llm`）管理多 Provider 路由：`registerAdapter(providers, adapter)` 注册（返回可原子换路由的 handle）；`prepareCall()` 产出预绑定调用 `PreparedLlmCall`；`stream()` 先过 `llm/stream` waterfall 再进入 adapter，**适配器迭代失败会被归一为终态 `finish{error|aborted}` 块**（消费者拿到优雅终止）。
- **`token-meter`**：`ctx.tokenMeter` —— 全服务估计器与每会话隔离折叠加持有回放所有权，输出带 `logRevision` 的请求压力与表面定价快照。

### 4.3 执行世界能力缝

| 能力 | ctx 键 | 要点 | 内置 Provider | Consumer 工具 |
|---|---|---|---|---|
| Shell | `ctx.shell`（+`ctx.shellEnv`） | "请求 vs 规格"分离：`resolve(request): Spec` 补默认值封顶；`run()` 仅基础设施故障才 reject（非零退出/超时/中止都是描述性 resolve）；`start()` 后台句柄 | bash-local、bash-sandbox、pwsh-local(win32) | `bash`、`pwsh` |
| Filesystem | `ctx.fs` | 12 个原语（resolve/stat/readText/writeText/editText/listDir…）；branded 不透明 `FsTarget`/版本 guard；策略经 `fs/write-intent`、`fs/edit-intent`、`fs/observed` 三事件注入 | fs-local（原子写/DACL 保留）、fs-sandbox、fs-e2b；observation-policy 插件（先读后写门禁） | `read`、`read_image`、`write`、`edit`、`glob`、`grep`（glob/grep 刻意走 ripgrep 子进程而非 ctx.fs） |
| Subprocess | `ctx.subprocess` | 进程基座：argv 永不 shell 解释；逐流 stdio 处置；`spawnTerminal()` 唯一 PTY 原语；树级终止（SIGTERM→grace→SIGKILL）；拥有 `DSH_*` 环境词表与凭据清洗 | subprocess-local（node-pty、detached 进程树、有界收集+spill） | 无（bash/LSP/PTY/glob&grep/ACP 全部从它派生进程） |
| Sandbox | `ctx.sandbox` + `ctx.sandboxPolicy` | `confine(argv, policy)` fail-closed 包装（无后端抛 `SANDBOX_UNAVAILABLE`）；`SandboxMode` 只管文件效应（read-only/workspace-write/danger-full-access） | sandbox-local（Linux bwrap/Landlock、macOS Seatbelt、Windows 受限令牌 ACL） | 无自有工具——以 `sandbox_permissions`+`justification` 升级字段浮现于 bash/pwsh/write/edit |
| Terminal | `ctx.terminals` | 持久 PTY 会话：exact-Agent 所有权、每会话单一活动 send、scrollback 分页读 | terminal-bash（经 `spawnTerminal`） | `terminal_open/send/read/signal/close/list` 六工具 |
| LSP | `ctx.lsp` | 仅 `registerProvider` + `query`；闭联合集四操作（goToDefinition/findReferences/goToImplementation/hover）；零基 UTF-16 坐标 | lsp-stdio（通用多语言服务器 JSON-RPC host） | `lsp` 单工具承载四操作 |
| MCP | （无自有键） | 每 server 一个桥接插件实例，连接后 `listTools()` 注册进 `ctx.tools`；断线指数退避重连 | mcp-client（stdio / streamable-http transport） | 外部工具命名 `mcp__<serverName>__<rawName>` |
| Web | （web 能力组） | search/fetch provider + tool-web Consumer | web-search-deepseek（需 DEEPSEEK_API_KEY） | `web`（fetch/search） |
| E2B（实验） | `ctx.e2b` + 复用 `ctx.fs`/`ctx.subprocess` | 把整个执行世界放进 E2B Linux 沙箱的 POC；harness 本体不移入沙箱 | e2b、fs-e2b、subprocess-e2b | 上层工具零改动复用 |

**依赖主线**：`ctx.subprocess` 是进程基座 → shell-local / LSP stdio host / terminal-bash / glob&grep 都从它派生进程；`ctx.sandbox` 在其上加文件效应围栏（bash-sandbox/fs-sandbox 消费）；`ctx.sandboxPolicy` 统一为每次调用解析模式与 workspace root；所有模型可见能力最终汇聚于 `ctx.tools` 管线。

### 4.4 任务协作子系统

| 子系统 | ctx 键 | 职责 | Provider / Consumer | 关键事件 |
|---|---|---|---|---|
| Subagent | `ctx.subagents` | 把工作委派给子 agent：一次性 one-shot 与可继续后台子代理（冷恢复/中断/上报） | 多 Provider 注册表：spawn-in-process、fork-in-process、acp、codex、claude-code、dsh-sdk；Consumer：`subagent` 工具、`send_message`/`interrupt_agent`/`list_agents`、子作用域 `report` | `subagent/start\|end\|provider-added\|provider-removed` |
| Workflow | `ctx.workflowEngine` | 执行模型编写的 JS 编排脚本（top-level await、`return <json>` 结束，脚本内 `agent()` 扇出） | worker-thread Provider（每 run 一个线程）；Consumer：`workflow` 工具、`tool-ralph` 固定 Ralph 循环 | `workflow/start\|phase\|log\|agent-start\|agent-end\|end` |
| Jobs | `ctx.jobs` | 长时后台任务统一注册表：id、属主隔离鉴权、输出读取、取消、有界等待 | jobs-local（进程内 registry）；Consumer：`job_output/job_list/job_kill` | effect-scoped `onJobDone`/`onJobsChanged` |
| Skills | `ctx.skills` | 从本地/内嵌/远程 provider 发现可复用 agent 指令；中立目录快照 + 按需完整加载 | skill-filesystem（rank：`.dsh/skills`→`.agents/skills`→custom→user→bundled）；Consumer：`skill({name})` 工具 + `<available_skills>` 注入 | `skills/change` |
| Compaction | `ctx.compaction`（+可选 `ctx.toolResultPruner`） | token 压力/上下文溢出时把选定区间替换为单条摘要节点，保持日志可重放 | compaction-basic（先调无模型剪枝器）；Consumer：`/compact` 命令 | log-only `compaction/start\|summary\|end\|prune` |
| Goal | `ctx.goals` | 事件溯源的同会话目标域：create/edit/pause/resume/complete/block + goal rounds 预算续轮 | 无独立 Provider（折叠 `goal/change` 日志）；Consumer：`goal` 工具、goal-round-driver、command-goal | durable `goal/change`；emit `goal/changed` |
| Spill | `ctx.spillStore` | 逐字持久化超大工具文本输出，返回不透明 locator；spill-policy 挂 `tools/post-execute` 以 head/tail 预览+引用替换超限结果（默认 maxInlineBytes 50000） | spill-local（session 私有 0700 根目录） | — |
| Schedule | （刻意无公共服务键） | 会话本地持久提醒：到期作为普通后续轮回到原 Session；冷会话重开补做 overdue；绝不外发通知 | 进程内 timer owner（fold 推导最早计时器）；Consumer：`schedule_create/list/delete` | durable `schedule/change` |
| Plan Mode | `ctx.planMode` | 记录于日志的每 agent 软协作状态：激活时注入 `plan:policy` 指导段（order 50） | Consumer：常驻 `exit_plan_mode` 工具（计划走 user-questions 审批）、`/plan` 命令 | log-only `plan/mode` |
| Todo | （直接注册 `ctx.tools`） | 会话级 todo 清单：`todo_write(todos:[{content,status}])` 整列表 last-write-wins 替换 | — | durable `todo/write` |

### 4.5 平台服务

| 包/子系统 | ctx 键 | 职责要点 |
|---|---|---|
| interaction/user-approval | `ctx.approval` | "这个动作是否被允许"：请求/结果词表 + 应答者瀑布 + 审计事件对（`approval/asked`→`approval/decided`）+ 每会话 ask/never 策略；结果 fail-closed（缺失应答者=unavailable） |
| interaction/commands | `ctx.commands` | 人类斜杠命令注册表，直接对目标 agent 执行、不产生模型消息；执行前落 `command/run`、结算落 `command/done` |
| interaction 其余 | `ctx.permissionPresets`、`ctx.userQuestions`、tool-ask-user | 权限预设三档（read-only/workspace-write/danger-full-access）、向人提问、ask-user 工具 |
| settings | `ctx.settings` | 用户设置 seam："schema 默认→组合层 base→用户层"逐层解析；乐观并发 `expectedRevision`；wire 面强制 `describe({redactSecrets:true})`；settings-file 为本地文件 Provider（热重载 `$DSH_HOME/settings.yaml`） |
| credentials | `ctx.credentials` + `ctx.authorization` | 配置只携带"环境变量名引用"、Provider 拥有值（轮换即时生效免重启）；OAuth 类 grant 走 authorization 流程（一键一流程、fail-closed） |
| session/session-persistence | `ctx.sessionPersistence` | 会话日志耐久化 seam：JSONL（Zstd 校验帧，根 `$DSH_HOME/sessions`）与 SQLite（schema 17）双后端共享契约测试套件 |
| storage | `ctx.storage` + `ctx.storageDomain` | 非会话数据持久化 hub：json/sqlite 后端并存挂载，zod `defineDomain(spec)` 单一事实源；打开的 Domain 读同步、写走单链（先耐久→内存→发 `domain/changed`） |
| identity | （纯库） | `$DSH_HOME/.anonymous-user-id` 匿名关联 UUID v4（遥测/反馈/请求头三处共用；删除文件即重置身份） |
| feedback | `ctx.messageFeedback` | assistant 消息级赞踩 sidecar（storage domain 存储），@Remote 契约 list/put/delete，严格 ifVersion 乐观并发 |
| attachment | `ctx.attachments` | 图片附件内容寻址存储（`<DSH_HOME>/attachments/v1`）：事件与模型只见 `sha256:<digest>` 引用，绝无 base64；EXIF 定向、长边限 2048px/4MiB、每消息 20 张/200MiB |
| workspace | `ctx.workspaceRegistry`、`ctx.directoryPicker` | 工作目录登记（realpath 规范化稳定 id + 有序会话账目）；对模型完全不可见 |
| guard / hooks / preset / context / extensions | 各自独立 | loop 卫生与工具超时策略；Claude Code/Codex hook 桥；per-session preset cordis.yml 组装；request-context 插件；自检/挂载自家插件的演示插件 |
| typert | `ctx.typert` | 类型图生成器/loader/runtime registry：业务 Service 方法标 `@Remote('method')` 即生成 Host/Client 双面契约，经 `/api/<namespace>/<method>` 校验调用（仅 unary） |

### 4.6 远程访问与交互面

| 面 | 包 | 说明 |
|---|---|---|
| CLI | `apps/cli` | 三种模式：`profile`（默认，启动 profile 树）、`dump-config`（打印组合树退出）、`plugin`（转发 pnpm 管理插件并 reconcile `dsh.profile.bundles`）；`web` 是 `--profile web` 别名 |
| Web GUI | `apps/web` + `packages/client/*` + `packages/host/*` | Vite 只负责产出 dist；由 dsh-host-webserver 在 dsh 进程内伺服（默认 `127.0.0.1:3080`，拒绝 `--host 0.0.0.0`）；浏览器插件 roster 由 Node 半区组装进 `window.__DSH_BOOT__`；client 组约 46 个浏览器侧插件（connection/ui-renderer/theme/conversation/settings…经槽位系统组合） |
| SDK | `packages/sdk`（protocol/client/server） | JSON-RPC over stdio：`initialize`→`prompt`（入队即返 messageId）→通知 `session.event`/`session.status`→`shutdown`；TS 类 `DeepSeekHarness.start()/session()/run()/close()`；Python 版见 `python/sdk` |
| ACP | `packages/acp` | 自动化专用 Agent Client Protocol 服务器（stdio JSON-RPC）：`initialize/authenticate/session/new/session/prompt/session/cancel/session/update/session/request_permission`；只支持全新会话 |
| API 网关 | `api/gateway` + `api/remotes` | Host `ctx.typertGateway` 校验派发，Client `ctx.remote.$mount()` 安装生成方法；remotes 是 BFF 门面（Agent/Session 身份 resolver + 转发事件白名单） |

### 4.7 vendor 内置框架（`vendor/`）

| 包 | 用途 |
|---|---|
| `cordis` | 插件框架本体：context/events/fiber/registry/service/loader 支撑 |
| `loader` | cordis.yml 加载器（entry/group/isolate/tree） |
| `cosmokit` | 数组/字符串/时间/类型小工具 |
| `hmr` | 模块热重载支持 |
| `logger` / `logger-console` | 日志 |
| `schemastery` | 配置 schema（settings 使用） |
| `timer` | 定时器服务（base bundle 的 `timer` 行） |
| `group` / `include` | 配置分组与 include 支持 |

所有 vendored 包 rescope 为 `@deepseek-ai/*` 且 `private: true`；`@deepseek-ai/cordis` 是每个 harness 包的 peerDependency。修改 vendor 须遵循 `vendor/README.md` 清单同步流程（pre-commit 有 manifest guard）。

---

## 5. 关键类与函数说明

### 5.1 core 服务类

| 类/接口 | 位置 | 说明 |
|---|---|---|
| `SessionStore extends Service` | `packages/core/session/src/index.ts` | `create/flush/fork/get/list` + prepare/enter/announce 三段生命周期；ctx 键 `sessions` |
| `class Session` | 同上 | `append(type, data)` 追加事件并落盘；`deriveMessages()` 从事件流派生 LLM 历史；`deriveEventMessage(event)` 单事件映射；`surface` 有序投影层（支持 replace 式压缩） |
| `SessionEvent<T>` / `SessionEventMap` | `core/session/src/types.ts` | 泛型事件记录（`sourceEventSeqs?`/`surfaceOp?`/`ignorable?` 结构字段）；事件词表可 declaration merging 扩展；`SessionHeader{version,id,createdAt,cwd,parentSession?,seedLength?,delegationDepth?}` |
| `ToolRuntime extends Service` | `packages/core/tools/src/index.ts` | `register(def)` / `restrict(restriction)`（仅当前 scope 的允许/拒绝名单）/ `guard(name, fn)`（单调守卫）/ `presentAs(mode)` / `get/schemas/executionMode/execute`；Code Mode 塌缩：非嵌套+mode==='code' 时拒绝直调非 `run_code` 工具 |
| `ToolDefinition extends ToolSchema` | 同上 | 必填 `output: ToolOutputDefinition{schema, render, presentationMeta?}` 与 `execute(args, exec)`；可选 `finalizeContent/timeoutMs/isConcurrencySafe/presentCall/presentResult`（UI 渲染意图是工具设计的一部分） |
| `ToolRuntimeScheduler` | 同上 | `{prepare, dispatch, finalize, finish}` 分阶段调度器（symbol 内部键），供 agent-loop 做并行工具调度 |
| `AgentRegistry extends Service` | `packages/core/agent/src/index.ts` | `register/enter/announce/get/isOwnedBy/list/roots` + `setFactory/create/resume`（工厂由 agent-loop 注入）；`currentInitiator/withInitiator` 进程局部发起者边界 |
| `Agent` 接口 | `core/agent/src/runtime-types.ts` | `inbox`（next-turn/next-step 定位、append/prepend/splice/claim…）、`followup(text)`（next-turn 唤醒）、`steer(text)`（next-step 插队）、`inject(...)`（不唤醒注入）、`cancel(cause,{keepInbox})`、`whenIdle()` |
| `SystemPrompt` Service | core/system-prompt | `section/context/tools/variable/assemble`；`PromptSection{name,order,text,complete?}`（约定 order -100 身份段、0 persona、100–199 工具指引）；`renderPrompt()` 严格 `{{name}}` 插值 |
| `createScope(ctx,key,options?)` / `ScopedLayers` | `core/scope/src/index.ts`、`store.ts` | 作用域创建与"全局层+链式惰性作用域层"合并视图（`peek`/`chainLayers`） |
| ReactLoopAgent | core/agent-loop（**包私有，不导出**） | 实现 `AgentFactory`；串起 sessions+agents+tools+llm+systemPrompt 五个服务成循环 |

### 5.2 LLM 类型协议（`llm/llm/src/types.ts`）

```ts
// 请求
type GenerateOptions = {
  provider: string; model: string;
  messages: Message[]; system?: string;
  tools?: ToolSchema[];                       // { name, description, parameters }
  temperature?: number; maxTokens?: number; stop?: string[];
  signal?: AbortSignal; sessionId?: string;
  purpose?: 'compaction' | 'session-title';   // 非对话用途标记
}

// 流式分块协议（原始流）
type StreamChunk =
  | { type:'block-start'; index:number; blockType:ContentBlockType }
  | { type:'text-delta' | 'reasoning-delta'; index:number; text:string }
  | { type:'tool-call-delta'; index:number; id:CallId; name?:string; argumentsDelta:string }
  | { type:'block-end'; index:number; block:ContentBlock }
  | { type:'usage'; usage:TokenUsage }
  | { type:'finish'; reason:FinishReason; replayState?:ReplayEnvelope }

// 内容块：TextBlock / ReasoningBlock / ImageBlock / ToolCallBlock{id,name,arguments:string} / ToolResultBlock
// 结束原因：stop / tool-calls / max-tokens / aborted{failure} / error{failure}
// TokenUsage：input/output 不相交计数，另计 cacheRead/cacheWrite/reasoning
```

`abstract class LlmAdapter`：`providerInfo/providerRetryPolicy/listModels/resolveModel/prepareCall` + 唯一必需抽象方法 **`stream(options): AsyncIterable<StreamChunk>`**。新增模型 Provider 即实现它并在 `ctx.llm` 注册。

### 5.3 工具执行管线事件

| 事件 | 模式 | 决策类型 |
|---|---|---|
| `tools/pre-execute` | waterfall | `'allow' \| {kind:'deny',reason} \| 'ask'`（ask 转 `ctx.approval` 审批接缝） |
| `tools/execute` | around | `ToolDispatchExecution` 可替换执行 signal |
| `tools/post-execute` | waterfall | `{kind:'accept',content?\|value?} \| {kind:'block',feedback}`（拦截结果回喂反馈） |
| 定义侧 `finalizeContent` | 钩子 | 工具自定义最终内容整形 |
| `tools/result` | emit | 终态冻结快照广播 |

另有 `tools/change`（emit）与 `tools/code-dispatch-log`（waterfall）。错误码词表：`UNKNOWN_TOOL` / `INVALID_TOOL_OUTPUT`；中止常量 `TOOL_ABORTED*`。

### 5.4 启动链路关键函数

| 函数 | 位置 | 说明 |
|---|---|---|
| `parseDshArgs(argv, version)` | `apps/cli/src/args.ts` | 解析出 `DshInvocation`：`{mode:'profile'\|'dump-config'\|'plugin', ...}`；位置参数透传给被启动 app |
| `readVersion()` | `apps/cli/src/bin.ts` | 从 package.json 读版本号；bin 按 mode 动态 import 分发 |
| `runProfile({environment,profile,patchFiles,args})` | `apps/cli/src/profile-boot.ts` | 主启动路径：`loadLayeredEnv('dsh')` → `prepareProfile(name)`（heal 符号链接兜底 + 重写空根 cordis.yml 防重复）→ 叠加四层 patches → `boot(...)` 挂载整棵树 → `provideCmdline(hostCtx,...)` → 无 hmr 服务则补 watch-only HMR → 对 profile/home 两层各挂 `watchUserPatches` 热重载 |
| `loadLayeredEnv(binName)` | `packages/boot/app-boot/src/index.ts` | 三层环境快照：继承环境 > 调用目录 `.env` > Harness home `.env`；bootstrap-only 名单（PATH/NODE_*/DSH_*/代理/CA…）出现在 .env 即抛错 |
| `loadProfile(name)` / `composeEntries(layers)` | app-boot/src/profile.ts | 按 `dsh.profile.bundles` 顺序解析各 bundle patch（双锚点：安装目录→profile 目录）；对空条目表做与 boot 挂载完全相同的 `applyEntryPatches` |
| `healProfilesModuleFallback(anchor)` | app-boot/src/profile.ts | BFS 依赖闭包在 `$DSH_HOME/profiles/node_modules` 建符号链接（Windows junction），使任何 profile 都能解析到安装自带插件 |
| `runDumpConfig(profile,defaultOnly,patches)` | `apps/cli/src/dump-config.ts` | 不启动进程树，`renderConfigDump` 输出带 `# ==` 来源注释的可加载 YAML |
| `runPlugin(profile,args)` | `apps/cli/src/plugin.ts` | 初始化 profile 目录模板 → spawnSync pnpm → 退出码 0 时 `reconcilePlugins`（增删 `dsh.profile.bundles` 声明） |
| `boot(binName,cfgPath,patches,prepare?)` | app-boot | 以空根为锚挂载整棵插件树的最终入口 |
| 信号处理 | `apps/cli/src/process-shutdown.ts` | SIGTERM→exit 0、SIGINT→exit 130；有界关停 `PROCESS_SHUTDOWN_TIMEOUT_MS = 5000` |

### 5.5 SDK 客户端（`packages/sdk/client/src/api.ts`）

- `class DeepSeekHarness implements AsyncDisposable`：`start()`（记忆化握手，失败自动换新子进程）、`session(id?)`、`run(input, options)`、`close()`、`[Symbol.asyncDispose]`。
- `class HarnessSession.run()`：等 messageId 出现在耐久 `agent/inbox/spliced` 回执后，收集至下一整 agent idle，返回 `RunResult{sessionId, finalResponse, events, notifications}`。
- 错误类型：`JsonRpcResponseError / RequestTimeoutError / SdkProtocolError / TransportClosedError`。
- 已知限制：无中途取消、无 prompt 级结果、双向通知/请求未实现。

---

## 6. 依赖关系

### 6.1 运行时关键依赖

| 依赖 | 用途 |
|---|---|
| `@deepseek-ai/cordis`（vendored） | 插件框架 peerDependency（每个 harness 包必备） |
| `cosmokit` / `schemastery` / `timer`（vendored） | 工具集 / 设置 schema / 定时器 |
| `node-pty` | PTY 终端原语（subprocess-local、terminal-bash） |
| ripgrep（捆绑二进制） | `glob`/`grep` 工具（经 ctx.subprocess 派生，刻意不走 ctx.fs） |
| `zod` | storage domain 规格校验（`defineDomain(spec)` 单一事实源） |
| `js-yaml` | cordis.yml / patch 文件解析 |
| E2B SDK（可选，实验） | `packages/e2b` 远程沙箱 POC |
| OpenTelemetry | 会话遥测（默认 DISABLED，OTLP 端点可配） |
| React / katex / shiki / micromark / mdast | Web 前端渲染栈（vite manualChunks 划分 vendor chunk） |

### 6.2 开发工具链

| 工具 | 用途 |
|---|---|
| `typescript ^6`（strict）+ Project References | Host/Client 双聚合编译 |
| `tsdown` | 运行时打包（按 `DSH_BUILD_FACE`=host/client 两阶段；Host 阶段驱动 Typert 生成 RPC 契约） |
| `tsx` | 源码直跑（`pnpm dsh` 经 `node --import tsx/esm`，要求全链路 ESM） |
| `vitest` + `@vitest/coverage-v8` | 单测/e2e/snapshot/web 快照测试；CI 覆盖率门禁 per-file 100%（`test:coverage`） |
| `oxlint`(tsgolint) | Lint（staged 专用 `.oxlintrc.staged.json` profile） |
| `knip` / `publint` / `jscpd` | 死代码 / 发布入口 / 跨文件克隆检测（hygiene 门禁） |
| `lefthook` | pre-commit（pairing 校验/staged lint/第三方声明/空白/vendor manifest guard）、pre-push（typecheck） |
| `vite` + `vite-tsconfig-paths` / `vitepress` | 前端构建 / 文档站 |
| 大量自研 `scripts/gen-*` / `verify-*` | 目录/工具/配置/持久化 catalog 生成与文档一致性门禁（`doc-sync`） |

### 6.3 包间依赖主线（逻辑视角）

```text
agent-loop ──inject──▶ agents(agent) ◀──setFactory── agent-loop
    │                                           │
    ├──▶ tools(ToolRuntime) ──inject──▶ systemPrompt
    ├──▶ llm(stream)                            ▲ 工具指引 section 注入(order 100–199)
    └──▶ sessions(Session.append)               │

subprocess ◀── shell-local / lsp-stdio / terminal-bash / glob&grep / ACP
sandbox    ──confine──▶ bash-sandbox / pwsh-sandbox / fs-sandbox
approval   ◀── tools/pre-execute('ask') / sandbox 升级字段 / exit_plan_mode
jobs       ◀── bash 后台任务 / terminal 后台 send / subagent 后台运行
storage    ◀── workspace / message-feedback / skills 状态等非会话数据
typert(@Remote) ──生成契约──▶ api-gateway ──▶ client/*
```

---

## 7. 项目运行方式

### 7.1 环境要求

- Node.js `^22.19.0 || >=24`（CI 覆盖 22.19 / 24 / 26）
- Corepack 启用的 pnpm（仓库锁定 `pnpm@11.7.0`；`corepack enable`）
- Git ≥ 2.26
- 可选：DeepSeek API Key（Web/headless/ACP demo 与真实 API e2e 需要）

### 7.2 从 npm 直接运行（最简）

```sh
npx @deepseek-ai/dsh web
# 默认在 http://127.0.0.1:3080 启动 Web UI 并打开浏览器
# SSH 场景只打印 URL；--no-open 不开浏览器
```

### 7.3 从源码运行

```sh
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
corepack enable
pnpm install          # 同时经 postinstall 配置 lefthook 钩子与翻译 pairing merge driver
pnpm run build        # tsc(lib/types) + tsdown(bundle) + vite(web dist)；首次克隆后建议先 pnpm run typecheck
pnpm dsh web          # 用构建产物启动 Web UI（不重新构建）
```

其他常用运行形态：

```sh
pnpm dsh --profile headless "summarize this workspace"   # 一次性 headless 任务（需 DEEPSEEK_API_KEY）
pnpm run demo:cordis                                      # 自指涉 cordis demo：agent 检查/修改自己的运行时
pnpm run demo:acp                                         # ACP 自动化服务器（stdio JSON-RPC）
pnpm run mock:llm                                         # 本地 LLM mock 服务器（无 key 开发）
pnpm run dev:web                                          # vite build --watch，配合 client-hmr 行做前端热更新
```

### 7.4 CLI 参数参考（`dsh`）

| 参数/子命令 | 说明 |
|---|---|
| `--profile <name>` | 启动 `$DSH_HOME/profiles/<name>`；内置 `web` / `headless` 模板 |
| `web` | `--profile web` 的硬编码别名；接受 `--host`/`--port`/`--trusted-host`/`--no-open`（默认 `127.0.0.1:3080`；`--port 0` 让 OS 选空闲端口；拒绝 `0.0.0.0`） |
| `--patch <path>` | 可重复；在 home 层之上按 argv 序叠加 overlay |
| `--dump-config` | 打印组合后的完整 patch 树（标注每行来源）后退出 |
| `--dump-default-config` | 仅打印 bundle 层（跳过用户层与 --patch），与前两者互斥 |
| `-V, --version` | 版本号 |
| `[args...]` | 第一个启动器不认识的 token 之后全部原样交给被启动 app（含其 `-h`） |
| `plugin --profile <name> [args...]` | 在 profile 目录内转发 pnpm 管理 out-of-tree 插件，成功后 reconcile bundles 声明 |

### 7.5 测试与质量检查

```sh
pnpm run test               # vitest 单元测试
pnpm run test:coverage      # CI 覆盖率门禁：packages/*/*/src per-file 100%
pnpm run test:e2e           # 真实 API 测试（无 DEEPSEEK_API_KEY 自动跳过）
pnpm run test:snapshot      # 无 key 的 ACP/headless 回放快照（-t <name> 过滤）
pnpm run test:snapshot:record  # 重录期望输出（需 key）
pnpm run test:web[:perf|:stress]  # 构建 Web 后的浏览器快照/性能/压力测试
pnpm run typecheck          # Host lib 阶段（含 Typert 契约生成）+ Client tsc
pnpm run lint               # oxlint
pnpm run duplication        # jscpd 克隆检测
pnpm run build              # 完整构建（tsc + tsdown + web）
pnpm run hygiene            # knip + publint + workspace constraints + NodeNext consumer 检查
pnpm run doc-sync           # 全部文档门禁（链接/字数/catalog/type-equiv/mermaid…）
pnpm run check:all          # 本地全量门禁（CI 之外的可选总闸）
```

CI（`.github/workflows/ci.yml`）按 lane 分组门禁，真实 API e2e 独立工作流；发布走 `release:dsh` 系列（bump/verify/pack/publish）。

### 7.6 环境变量与 Harness Home

```sh
DEEPSEEK_API_KEY=sk-...        # 真实 API/demo/e2e 必需
DEEPSEEK_BASE_URL=https://...  # 可选，默认公共 API
DSH_HOME=/path/to/home         # 可选，Harness 数据根；默认 ~/.dsh
DSH_TELEMETRY_DISABLED=1       # 任意非空值即强制关闭遥测行
```

`.env` 三层加载优先级：继承环境 > 调用目录 `.env` > `$DSH_HOME/.env`（bootstrap-only 名单如 PATH/NODE_*/DSH_* 出现在 .env 会 fail-loud）。绝不提交凭据。

**Harness Home 目录结构**（`$DSH_HOME` 或 `~/.dsh`）：

| 路径 | 用途 |
|---|---|
| `profiles/<name>/` | profile：package.json + cordis.patch.yml + pnpm-workspace.yaml |
| `profiles/node_modules/` | 安装闭包符号链接平铺兜底（heal 机制） |
| `cordis.patch.yml` | home 级用户补丁层（高于各 profile 层） |
| `.env` / `settings.yaml` / `.credentials.yaml` | 用户环境层 / 用户设置（热重载）/ 托管凭据 |
| `sessions/` | JSONL 会话持久化根（Zstd 校验帧） |
| `storages/` | JSON 存储后端根（web-app bundle） |
| `attachments/v1/` | 内容寻址图片附件 |
| `.agent-presets/` | 用户可写 agent preset 根 |
| `.anonymous-user-id` | 匿名关联 UUID（删除即重置身份） |

---

## 8. 扩展开发指引

新增行为一律挂到文档化的扩展点（改 agent-loop 本体则必须同步更新 docs/architecture.md）：

| 目标 | 机制 |
|---|---|
| 新增模型 Provider | 实现抽象类 `LlmAdapter`（核心是 `stream(): AsyncIterable<StreamChunk>`），注册到 `ctx.llm` |
| 新增模型可见能力 | 实现 `ToolDefinition` 注册到 `ctx.tools`；schema 自动加入 prompt 装配（教程：docs/cookbook/adding-a-tool.md） |
| 给单个会话不同能力集 | 组装 agent preset（preset cordis.yml；service 行需 `isolate` realm） |
| 新增 shell/终端/文件策略 | 注册 `ctx.shell` backend / `ctx.terminals` backend + tool-terminal / `ctx.fs` provider 或监听 `fs/*` |
| 限制 spawned 进程 | `ctx.sandbox` backend；consumer 在 spawn 前包装 argv |
| 拦截请求/工具/回合 | `agent/*` 或 `tools/*` waterfall；`agent/turn-stopping` 停止回合 |
| 注入模型上下文 | `agent.inject()`（落入下一个被接纳的请求，不唤醒） |
| UI/编辑器集成 | 驱动 `ctx.agents` 并从 `session/event` 渲染 |
| 新增持久会话状态 | 扩展 `SessionEventMap`（Model-visible ⟺ logged 不变式），从日志渲染与重放 |
| 人类斜杠命令 | 注册 `ctx.commands`（不经模型回合直接执行） |
| 后台任务 | 注册 `ctx.jobs`；`job_*` 工具收集/停止 |

工程规约速记（详见仓库 `AGENTS.md` 与 `docs/architecture.md`）：

- 全 ESM、strict TS；跨边界 id 必须 branded（`Branded<B>` from dsh-brand）；closed union 以 `assertNever` 收尾；
- 注册都是 effect（`ctx.effect()`/`ctx.on()` 返回 disposer）；waterfall 监听器必须 `next()`；
- 配置可变性走经验证的 Config 字段（cordis.yml），禁止插件内硬编码 tunable；误配置 fail-loud；
- 非平凡变更必须附带 Agent Note（`.agents/notes/`）；模型/用户可见行为变更须同 PR 增加无 key snapshot（真实可运行 example 回放）；
- 源平面与产物平面分离：静态门禁与测试通过 tsconfig `paths` 直达 `src`；消费 built `lib/` 的门禁显式声明该依赖。

---

## 附录 A：ctx 服务键速查表

| ctx 键 | 所属包 | 一句话职责 |
|---|---|---|
| `ctx.sessions` | core/session | append-only 会话事件日志与 store |
| `ctx.sessionPersistence` | session/session-persistence | 会话日志耐久化 seam（JSONL/SQLite） |
| `ctx.systemPrompt` | core/system-prompt | 提示词装配流水线 |
| `ctx.tools` | core/tools | 工具注册表与执行管线总线 |
| `ctx.agents` | core/agent | Agent 注册表与工厂接缝 |
| `ctx.agentLoop` | core/agent-loop | 默认循环驱动 |
| `ctx.agentDefaultModel` | core/agent-default-model | 默认模型选择 |
| `ctx.llm` | llm/llm | 模型适配器路由与流式调用 |
| `ctx.tokenMeter` | llm/token-meter | 令牌计量 |
| `ctx.shell` / `ctx.shellEnv` | shell/shell | Bash/PowerShell 执行与环境快照 |
| `ctx.fs` | fs/fs | 文件系统原语与版本 guard |
| `ctx.subprocess` | subprocess | 进程基座（spawn/PTY/树杀） |
| `ctx.sandbox` / `ctx.sandboxPolicy` | sandbox(+policy) | argv 围栏与每 call 策略解析 |
| `ctx.terminals` | terminal | 持久 PTY 会话服务 |
| `ctx.lsp` | lsp/lsp | 语义代码导航四操作 |
| `ctx.e2b` | e2b | E2B 沙箱生命周期（实验） |
| `ctx.subagents` | subagent | 子代理多 Provider 注册表 |
| `ctx.workflowEngine` | workflow | JS 编排脚本引擎 |
| `ctx.jobs` | jobs/jobs | 后台任务注册表 |
| `ctx.skills` | skill/skill | 技能发现与按需加载 |
| `ctx.compaction` | compaction | 会话压缩引擎 |
| `ctx.spillStore` | spill | 超大工具输出溢出存储 |
| `ctx.goals` | goal/goal | 同会话事件溯源目标域 |
| `ctx.planMode` | plan | 规划协作态控制器 |
| `ctx.approval` | interaction/user-approval | 动作审批应答者瀑布 |
| `ctx.commands` | interaction/commands | 人类斜杠命令注册表 |
| `ctx.permissionPresets` / `ctx.userQuestions` | interaction | 权限预设 / 向人提问 |
| `ctx.settings` | settings/settings | 用户设置分层解析 |
| `ctx.credentials` / `ctx.authorization` | credentials | 凭据引用解析 / OAuth grant |
| `ctx.storage` / `ctx.storageDomain` | storage | 非会话数据 hub / typed domain |
| `ctx.attachments` | attachment | 内容寻址图片附件 |
| `ctx.messageFeedback` | feedback/message-feedback | 消息级赞踩 sidecar |
| `ctx.workspaceRegistry` / `ctx.directoryPicker` | workspace | 工作区登记 / 目录选择 |
| `ctx.typert` / `ctx.typertGateway` / `ctx.remote` | typert + api/gateway | RPC registry / Host 派发 / Client 远程端 |
| `ctx.webServer` / `ctx.apiProxy` | host/* | HTTP 载体 / 共享 API 网关 |
| `ctx.timer` / `cmdlineArgs` / `appExit` | vendor/timer + boot/cmdline | 定时器 / 启动参数交接 |

## 附录 B：模型可见工具清单

| 工具名 | 来源包 | 功能 |
|---|---|---|
| `bash` / `pwsh` | tool-bash / tool-pwsh（平台互斥） | 前台命令 + 后台任务集成（win32 用 PowerShell） |
| `read` / `read_image` / `write` / `edit` | fs/tool-fs、str-replace-editor | 行号窗口读取 / 图片读取 / 创建整替 / 字面量替换 |
| `glob` / `grep` | fs/tool-fs-search | ripgrep 驱动的文件发现 |
| `lsp` | lsp/tool-lsp | goToDefinition/findReferences/goToImplementation/hover 四合一 |
| `terminal_open/send/read/signal/close/list` | terminal/tool-terminal | 持久 PTY 六工具 |
| `job_output` / `job_list` / `job_kill` | jobs/tool-jobs | 后台任务读取/列举/终止 |
| `skill` | skill/tool-skill | 按名称加载技能全文 |
| `todo_write` | todo/tool-todo | 整列表替换式任务清单 |
| `subagent` / `send_message` / `interrupt_agent` / `list_agents` / `report` | subagent/tool-* | 子代理委派/通信/控制/汇报 |
| `workflow` | workflow/tool-workflow | 执行 JS 编排脚本（另 `tool-ralph` 固定 Ralph 循环） |
| `goal` | goal/tool-goal | 目标 create/edit/pause/resume/complete/block |
| `schedule_create` / `schedule_list` / `schedule_delete` | schedule | 会话本地定时提醒 |
| `exit_plan_mode` | plan | 提交 markdown 计划并退出规划态（走审批） |
| `web`（search/fetch） | web/tool-web | DeepSeek 搜索 + 网页抓取 |
| `ask_user` | interaction/tool-ask-user | 向用户提问 |
| `run_code`（保留传输名） | Code Mode | code 呈现模式下工具塌缩的唯一直调入口 |
| `sandbox_permissions` + `justification` | （schema 字段） | bash/pwsh/write/edit 在沙箱化时的升级参数 |
| `mcp__<serverName>__<rawName>` | mcp/mcp-client | 外部 MCP server 工具（冲突加确定性 hash） |

---

*本文档基于仓库源码与 docs/ 体系整理生成；如与最新代码不一致，以仓库内权威文档（docs/architecture.md、docs/subsystems/*、各包 README）为准。*
