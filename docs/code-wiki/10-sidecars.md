# 10 周边服务：research / vision-ocr / hermes-bridge / browser-vnc（Code Wiki）

> 信息核对时间 2026-09-07，分支 `V3.00.23.00-Beta`。四个周边服务全部**不在 pnpm workspace 内**（无 package.json，见 02 章）；除 browser-vnc 外均为 Python 子服务，各自独立 Dockerfile，由 web 侧通过环境变量注入 baseURL 的 HTTP 代理调用。本章聚焦服务组成、端口与 web 侧调用点；详细部署（compose/蓝绿/环境变量清单）见 11 章。

## 1. apps/research-service（深度研究子服务）

### 1.1 技术栈与角色

- **FastAPI + LangChain** 实现的「GPT Researcher 风格」深度研究服务（main.py 头注释：planner + execution agents + aggregator 三阶段）。
- LLM：**DeepSeek（deepseek-chat）**，经 OpenAI-compatible LangChain Adapter（`LLM_BASE_URL` 默认 `https://api.deepseek.com/v1`）。
- 搜索引擎降级链：**Tavily → Bing HTML → DuckDuckGo** 三层容错（.env.example 与代码注释一致）；另在 2026-08-08 起优先走 web 侧统一搜索接口 `multiSearch`（10 引擎 + Exa）。
- 代理策略：未设 `OUTBOUND_PROXY` 时清除全部代理环境变量直连；设置后注入 `HTTP_PROXY/HTTPS_PROXY`，`NO_PROXY` 排除 docker 内部网段（app、localhost、RFC1918、.internal）。

### 1.2 文件结构（已核实）

| 文件 | 说明 |
| --- | --- |
| [config.py](../../apps/research-service/config.py) | `ResearchServiceConfig` dataclass（frozen 单例 `CONFIG`）；启动时自动加载同目录 `.env`（dotenv，失败降级手动解析） |
| [main.py](../../apps/research-service/main.py) | FastAPI app（title "HermesClaw Research Service"，version 0.2.0）；`_setup_proxy_env`；planner/execution/aggregator 各段函数；SSE 流式（`research_stream` L1368，断线续传：Last-Event-ID + 运行注册表 `_stream_runs` 回放缓冲，`_gc_stream_runs` 清理）；`_resolve_research_llm` 模型透传 |
| [.env.example](../../apps/research-service/.env.example) | 变量模板（见 1.4） |
| [run.sh](../../apps/research-service/run.sh) / [run.ps1](../../apps/research-service/run.ps1) | 本地/服务器直装运行：建 `.venv` → pip install requirements → 加载 .env → `uvicorn main:app --host ${RESEARCH_SERVICE_HOST:-0.0.0.0} --port ${RESEARCH_SERVICE_PORT:-8100} --reload` |
| [Dockerfile](../../apps/research-service/Dockerfile) | python:3.11-slim 多阶段（builder 装 gcc/libxml2-dev 等编译 lxml → runtime 只留 libxml2/libxslt1.1）；阿里云镜像加速；非 root（researcher UID 1000）；`EXPOSE 8100`；HEALTHCHECK `/health`；`CMD uvicorn ... --workers 1` |

### 1.3 对外接口（实测端点）

- `GET /health`：健康检查（含 `search_engines_available` 引擎连通性、langchain 可用性、当前模型）。
- `POST /research`：同步深度研究（ResearchRequest → ResearchResponse）。
- `GET /research/stream`：**SSE 流式**端点（app 就绪后挂载：`app.get("/research/stream", name="research_stream")`），事件序 `plan_ready → source_found(×N) → sub_query_done → aggregator_done → done/error`，20s 心跳帧，支持 Last-Event-ID 续传。

### 1.4 web 侧调用点与环境变量

- baseURL env：**`RESEARCH_SERVICE_URL`**，默认 `http://localhost:8100`（[lib/env.ts](../../apps/web/src/lib/env.ts) L140）；生产 compose 注入 `http://research-service:8100`。
- 代理路由：`/api/search/research/stream`（GET，SSE 代理：RBAC + workspace 隔离 + 空闲 90s 回收 + 建连 30s 超时 + 透传 Last-Event-ID + undici noProxyDispatcher，maxDuration 330s）、`/api/search/deep-research`（POST → `{url}/research`，进程级信号量 T-R4 限并发）、另有 `/api/search/research/plan|clarify|render-html` 系列。
- **反向调用**：Python 服务经 `INTERNAL_SEARCH_URL`（默认 `http://app:3000/api/search/internal`）调用 TS `multiSearch`，鉴权 Bearer `CRON_SECRET`（与 app 共享）。
- 调度侧：`lib/server/scheduler/user-cron-runner.ts` 自动化「深度研究」任务同链路调用（research-service 不可达降级 multiSearch + LLM 摘要）。

### 1.5 环境变量（config.py 默认值）

`RESEARCH_SERVICE_HOST`(0.0.0.0)、`RESEARCH_SERVICE_PORT`(8100)、`LLM_PROVIDER`(openai)、`LLM_MODEL`(deepseek-chat)、`LLM_BASE_URL`(api.deepseek.com/v1)、`DEEPSEEK_API_KEY`(回退 OPENAI_API_KEY)、`SEARCH_PROVIDER`(duckduckgo，env.example 推荐 tavily)、`TAVILY_API_KEY`、`INTERNAL_SEARCH_URL`、`CRON_SECRET`、`REPORT_TYPE`(research_report)、`REPORT_SOURCE`(web)、`REPORT_LANGUAGE`(空=跟随查询)、`MAX_RESULTS`(20)、`RESEARCH_TIMEOUT_SECONDS`(300)、`UPSTREAM_CALLER`(hermesclaw)、`OUTBOUND_PROXY`。

## 2. apps/vision-ocr-service（图像识别子服务）

### 2.1 技术栈与角色

- **FastAPI + RapidOCR（ONNX Runtime CPU 本地推理）**，完全离线、数据不出服务器。
- 定位：LLM 前置的图像识别插件层（OpenClaw 执行域 sidecar）——对话中上传图片先进本服务提取文字，再注入 LLM 上下文。
- 端点（main.py 头注释）：`GET /health`（含引擎就绪状态）、`POST /recognize`（JSON base64 或 multipart 二选一）。
- 安全：单图上限默认 10MB（413）、可选 Bearer Token（`VISION_OCR_TOKEN`）、仅白名单 MIME（png/jpeg/webp/bmp → 415）、大图长边 >4096px 等比缩放防 CPU 拖垮。

### 2.2 文件结构

| 文件 | 说明 |
| --- | --- |
| [config.py](../../apps/vision-ocr-service/config.py) | `VisionOcrConfig`（frozen 单例）；与 research-service 同款 .env 自动加载 |
| [main.py](../../apps/vision-ocr-service/main.py) | app version 0.1.0；lifespan 预加载 RapidOCR（规避 omegaconf PosixPath 上游 bug，显式 str 路径）；模型档位 `VISION_OCR_MODEL_TYPE`（tiny 最快 ~0.7s/图，small CPU ~3.3s） |
| [.env.example](../../apps/vision-ocr-service/.env.example)、[run.sh](../../apps/vision-ocr-service/run.sh)、[Dockerfile](../../apps/vision-ocr-service/Dockerfile) | run.sh 默认 host 127.0.0.1（区别于 config 的 0.0.0.0）；Dockerfile python:3.11-slim 多阶段，`EXPOSE 8101`，`RAPIDOCR_HOME=/app/.models` 可挂卷，非 root（ocrsvc UID 1000），`CMD uvicorn ... --port 8101` |

### 2.3 web 侧调用点与环境变量

- HTTP 客户端在 **`packages/agent-os/src/adapter/vision-recognizer.ts`**：env **`VISION_OCR_URL`**（未配置视为功能关闭 `isOcrAvailable` → disabled）+ 可选 **`VISION_OCR_TOKEN`**（Bearer）；错误按 HTTP 状态归一化（400 bad-request/401 auth/413 too-large/415 unsupported/5xx engine-error）；超时 30s。
- 编排入口：**apps/web/src/lib/server/vision-recognition-service.ts**——主路 RapidOCR sidecar 识别文字；兜底 MiniMax-M3 多模态语义描述（OCR 不可用或文字 <8 字符时）；清洗 `<think>` 推理段；任何失败不阻塞上传（审计+日志）。
- 触发点：`lib/server/file-upload-service.ts` 对可识别图片调 `recognizeUploadedImage`；`extract-file-text.ts` 注释明确图片统一由本插件层处理。

### 2.4 环境变量

`VISION_OCR_HOST`(0.0.0.0)、`VISION_OCR_PORT`(8101)、`VISION_OCR_TOKEN`(空=内网不鉴权)、`VISION_OCR_MAX_IMAGE_MB`(10)、`VISION_OCR_LANGS`(空=引擎默认)、`VISION_OCR_MAX_SIDE_PX`(4096)、`VISION_OCR_MODEL_TYPE`(tiny)；生产 compose 注入 `VISION_OCR_URL=http://vision-ocr-service:8101`。

## 3. apps/hermes-bridge（Hermes 记忆桥 sidecar）

### 3.1 角色

HermesClaw 与上游 **hermes-agent（nousresearch，v0.21.0 官方冻结版）** 之间的**零记忆逻辑纯协议翻译 sidecar**：把 web 侧 HermesClient 所讲的 key-value HTTP 面翻译为上游文件式 MemoryStore（target/action 面），根治生产 `HERMES_API_URL` 指向无进程监听的断链。设计依据见 [docs/m11-phase3-hermes-bridge-design.md](../../docs/m11-phase3-hermes-bridge-design.md)。

### 3.2 目录结构（实测，非外层假设的 main.py 布局）

| 路径 | 说明 |
| --- | --- |
| [hermes_bridge/app.py](../../apps/hermes-bridge/hermes_bridge/app.py) | FastAPI（title "HermesClaw Memory Bridge"，`BRIDGE_VERSION = "0.21.0"`）；`require_version` 校验 `X-Hermes-Version` 头，不匹配 400；启动校验 `/etc/hermes/image-provenance.json` revision 前缀 `29112be`（缺失仅本地/测试放行） |
| [hermes_bridge/store.py](../../apps/hermes-bridge/hermes_bridge/store.py) | 桥接存储：import 上游公开接口面 `tools.memory_tool.load_on_disk_store()`；`write_entry`（`store.add/replace(BRIDGE_TARGET="memory", entry)`）、`read_value`（按 key 查 `store.memory_entries`） |
| [hermes_bridge/encoding.py](../../apps/hermes-bridge/hermes_bridge/encoding.py) | 条目编码：前缀 `[[hermesclaw]]` + JSON（`{"k":key,"v":value}`，紧凑分隔、禁 NaN），`decode_payload`/`split_entry` |
| [tests/conftest.py](../../apps/hermes-bridge/tests/conftest.py) | 测试夹具：**`HERMES_AGENT_ROOT`** 指向 `hermes-agent-sandbox` 目录（默认 BRIDGE_ROOT 上一级），把 sandbox 根 + bridge 根插入 sys.path；fixture monkeypatch `memory_tool.get_memory_dir` |
| [tests/test_app.py / test_store.py / test_encoding.py](../../apps/hermes-bridge/tests/) | pytest 测试集 |
| [Dockerfile](../../apps/hermes-bridge/Dockerfile) | **基座 = `nousresearch/hermes-agent:v2026.8.31`（tag pin，revision 29112be）**，零 pip 安装、零拷贝上游代码（D4 血统纪律）；`PYTHONPATH=/opt/bridge:/opt/hermes`；绕过官方 s6 entrypoint，用上游 venv 的 uvicorn 启动；`EXPOSE 8000`；HERMESCLAW 卷属主 UID 10000 预置 `/opt/data/memories` |

### 3.3 对外接口（版本锁定路径）

- `POST /v0.21.0/memory/write`：body `{level: short|mid|long, key, value, projectId?, ttl?}`，200 `{success}`；上游不可用 503。
- `POST /v0.21.0/memory/read`：body `{level, key}`，200 `{key, value, level}`。
- `GET /v0.21.0/health`、`GET /healthz`：健康检查（探测上游 store 可达性，返回 version/upstream/latencyMs）。

### 3.4 web 侧调用点与环境变量

- env：**`HERMES_API_URL`**，默认 `http://localhost:8000`（[apps/web/src/lib/server/config/adapter-config.ts](../../apps/web/src/lib/server/config/adapter-config.ts) L26）；生产 compose 注入 `http://hermes:8000`。Mock 开关 `HERMES_USE_MOCK`（生产强制 false）。
- HTTP 客户端：`apps/web/src/lib/server/adapters/hermes/client.ts`——请求路径 `/v${version}${path}`（version=0.21.0），注入 `X-Hermes-Version` 头，`AbortSignal.timeout`；失败走 degradation-audit。
- 消费面：`adapters/hermes/memory-adapter.ts`（`queryMemory/writeMemory` 经 hermesClient 走 `/memory/read`、`/memory/write`，remote-call 翻转 B2，失败降级 `partial_capability` 不抛异常）；同目录 `session-adapter.ts`（sticky 租约）、`mcp-client.ts`、`skill-invoke.ts`、`prompt-assembler.ts`、`mock.ts`、`index.ts`、`types.ts`。
- 运行时容器名：docker-compose.prod.yml 中该服务名是 **`hermes`**（不是 hermes-bridge），volumes `hermes_memory_data`。

## 4. docker/browser-vnc 与根 docker compose 家族

### 4.1 docker/browser-vnc（可交互 Chromium 容器）

- 组成（Dockerfile + supervisord.conf，7 个进程）：Xvfb（虚拟显示 :99）→ fluxbox（窗口管理）→ x11vnc（VNC，rfbport 5900）→ websockify（`0.0.0.0:6080 → localhost:5900`，noVNC over WebSocket）→ nginx（CDP 反代 9222）→ chromium（非 headless，`--remote-debugging-port=9223`）→ clear-cookies（HTTP 8081）。
- 端口：**6080** websockify（前端 noVNC；生产仅绑 127.0.0.1 由 Nginx /vnc 反代）、**9222** nginx→`127.0.0.1:9223` Chromium CDP（重写 Host=localhost 绕过 Chromium DNS-rebinding 检查，并把 `ws://localhost/` sub_filter 成 `ws://browser-vnc:9222/` 供 Playwright 回连；仅 Docker 内部网络）、5900 为容器内 VNC（不对外）、**8081 隔离服务**（仅 Docker 内网可达，不发布到宿主机）。
- 8081 隔离服务端点（[clear-cookies.py](../../docker/browser-vnc/clear-cookies.py)，2026-09-10 起）：
  - `POST /session/acquire {sessionId, profileId, ttlMs}` —— **独占共享容器**：已被其他活跃会话持有 → 409 `container_busy`；否则删除 Chromium 持久化登录态文件（`Cookies`/`Login Data`/`Web Data`）+ `pkill chromium` 由 supervisor 重启，并登记锁（TTL 默认 40min）。
  - `POST /session/refresh` / `POST /session/release` —— 续期 / 释放锁（持有者匹配时生效）。
  - `POST /clear` —— 旧版兼容端点：只做"删文件 + 重启"，**刻意不校验令牌**。
  - `GET /health` —— `{ok, locked, holder, expires_in}`。
  - 鉴权：配置 `BROWSER_VNC_CLEAR_TOKEN` 后 `/session/*` 强制 `X-Clear-Token`；`/clear` 放开的原因见下方"使用方"——若在 `/clear` 上校验令牌，任何"构建自不含 vnc-session 新契约分支"的应用镜像（回滚色 / 旧分支候选色）都会被 403，共享容器不再按会话清空 → **跨账号 cookie 残留**，且会伪装成"登录态被记住了"（2026-09-10 生产事故根因之一）。
  - 为什么需要独占锁：容器内 Chromium 是全局共享实例 + 共享 user-data-dir。并发时会互相清 cookie、互相把对方登录态回写到自己的 BrowserProfile。加锁后"清理 → 注入本 profile cookie → 会话结束导出"三段严格串行，账户级隔离才成立；代价是同一时刻只允许一个账号使用动态浏览器（第二人收到业务语言提示，前端 BUSY 错误码）。
- 关键文件：[Dockerfile](../../docker/browser-vnc/Dockerfile)（debian bookworm-slim + xvfb/x11vnc/websockify/chromium/fluxbox/supervisor/nginx/fonts-noto-cjk；stealth-extension 反检测扩展；`ENV VNC_PASSWORD=hermesclaw` 默认）、[docker-compose.yml](../../docker/browser-vnc/docker-compose.yml)（独立启动：6080 绑本机、9222 仅 expose、接入外部 `hermesclaw_prod` 网络）、[start.sh](../../docker/browser-vnc/start.sh)（清 SingletonLock/Cookies → sed 注入 `__VNC_PASSWORD__` → 可选 `--proxy-server=$BROWSER_PROXY` → supervisord）、[supervisord.conf](../../docker/browser-vnc/supervisord.conf)、[nginx-cdp.conf](../../docker/browser-vnc/nginx-cdp.conf)、[clear-cookies.py](../../docker/browser-vnc/clear-cookies.py)。
- 环境变量：`DISPLAY`、`SCREEN_WIDTH/HEIGHT/DEPTH`（prod 1024x576 带宽优化，独立 compose 默认 1920x1080）、`VNC_PASSWORD`、`CHROMIUM_ARGS`、`BROWSER_PROXY`、`BROWSER_VNC_CLEAR_TOKEN`（必须与 app 容器同名变量一致）。
- 使用方：`LIVE_BROWSER_MODE=vnc` 时 app 以 `BROWSER_VNC_CDP_ENDPOINT`（默认 `http://browser-vnc:9222`）+ `BROWSER_VNC_WS_URL`（默认 `ws://browser-vnc:6080`）接入（prod.yml 注入）；会话建立前 vnc-session adapter 调 `BROWSER_VNC_CLEAR_URL`（默认 `http://browser-vnc:8081`）的 `/session/acquire` 完成账户级隔离，旧容器无该端点时自动回退 `/clear`。
- 部署顺序注意：`BROWSER_VNC_CLEAR_TOKEN` 必须**两侧同源注入**（compose 已统一从同一个 env 变量插值）。若容器要求令牌而应用镜像不会带令牌（旧分支构建），`/session/*` 会被 403 而**不会**回退清理；`/clear` 的免鉴权设计正是为了让这种镜像至少保住"每会话清理"。

### 4.2 根 docker/ compose 家族职责（服务组成与端口，部署细节见 11 章）

| 文件 | 服务 | 端口要点 |
| --- | --- | --- |
| [docker-compose.yml](../../docker/docker-compose.yml) | 本地沙盒：postgres(15) + app + cron(supercronic) + research-service + vision-ocr-service | postgres `5432`；app `3000` + OpenClaw Gateway WS `18789`（同容器双进程）；research `8100`；cron 调 `http://app:3000`；volumes pgdata/openclaw_state/vision_ocr_models |
| [docker-compose.prod.yml](../../docker/docker-compose.prod.yml) | postgres（可禁用，托管 PG 优先）+ app + cron(alpine crond) + **browser-vnc** + **research-service** + **vision-ocr-service** + **hermes**（记忆桥） | app 端口/环境 `:?` 强制（IMAGE_TAG 必填）；browser-vnc 6080 绑 127.0.0.1、9222 expose；sidecar 注入 `RESEARCH_SERVICE_URL=http://research-service:8100`、`VISION_OCR_URL=http://vision-ocr-service:8101`、`HERMES_API_URL=http://hermes:8000`、`BROWSER_VNC_*`；volumes 含 hermes_memory_data/browser_vnc_data |
| [docker-compose.bluegreen.yml](../../docker/docker-compose.bluegreen.yml) | 双实例 override：**app-blue/app-green**（container_name hermesclaw-app-blue/green） | 候选蓝 127.0.0.1:3002、活跃绿 127.0.0.1:3001（`IMAGE_TAG_BLUE/GREEN` 双 tag） |
| [docker-compose.canary.yml](../../docker/docker-compose.canary.yml) | Canary 叠加 override（app） | 用法见 prod.yml 文件头注释 |
| [docker/test/docker-compose.test.yml](../../docker/test/docker-compose.test.yml) | CI/测试用 postgres-test | container hermesclaw_pg_test |
| [Dockerfile](../../docker/Dockerfile) | 应用镜像（monorepo 根 context）：Node 22.20 多阶段；pnpm 11.5.2；openclaw@2026.6.11 全局安装（符号链接防 COPY 解引用，`--version` 校验非 0.0.0）；Playwright chromium(+headless-shell)；非 root（hermes UID 1001）；内置 prisma migrate deploy → m10-verify-tables → seed-auto-workflow → `openclaw gateway run --port 18789 --force --allow-unconfigured --auth token`（同容器）→ `node server.js` | `EXPOSE 3000`；`OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789` |
| [crontab](../../docker/crontab) | cron sidecar 调度的 **19 个 `/api/cron/*` 端点**（Bearer `CRON_SECRET`，wget），与 vercel.json 一致 | APP_URL/CRON_SECRET 由 compose 注入 |
| [production.env.example](../../docker/production.env.example) | 生产变量模板（[必填]/[推荐]/[可选] 分级） | 含 FEISHU_*/WECOM_*/RESEARCH_SERVICE_URL/VISION_OCR_URL/HERMES_API_URL/VNC_PASSWORD 等 |

## 5. 外部服务依赖速查（service → env → 默认端口，与 11 章衔接）

| 服务 | web 侧 env | 默认地址 | 说明 |
| --- | --- | --- | --- |
| research-service | `RESEARCH_SERVICE_URL` | `http://localhost:8100`（生产 `http://research-service:8100`） | /research、/research/stream(SSE)、/health |
| vision-ocr-service | `VISION_OCR_URL` + `VISION_OCR_TOKEN` | `http://127.0.0.1:8101`（生产 `http://vision-ocr-service:8101`） | /recognize、/health；未配 URL=功能关闭 |
| hermes（记忆桥） | `HERMES_API_URL`（+`HERMES_USE_MOCK=false`） | `http://localhost:8000`（生产 `http://hermes:8000`） | /v0.21.0/memory/{write,read}、/healthz；头 X-Hermes-Version |
| browser-vnc | `BROWSER_VNC_CDP_ENDPOINT` / `BROWSER_VNC_WS_URL` | `http://browser-vnc:9222` / `ws://browser-vnc:6080` | LIVE_BROWSER_MODE=vnc；clear-cookies 8081 |
| app 内部 OpenClaw Gateway | `OPENCLAW_GATEWAY_URL`+`OPENCLAW_GATEWAY_TOKEN` | `ws://127.0.0.1:18789`（同容器） | CLI 桥经 `OPENCLAW_CLI_PATH` |
| Python→TS 反向搜索 | `INTERNAL_SEARCH_URL` + `CRON_SECRET` | `http://app:3000/api/search/internal` | research-service 内调用 |

> 端口的部署绑定规则（蓝绿只绑 loopback、sidecar APP_URL 指向活跃色等）属部署红线，本章不展开，见 11 章 §4。

## 6. 相关章节（Code Wiki 导航）

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览
- [01-architecture](./01-architecture.md) - 整体架构与三域
- [02-monorepo](./02-monorepo.md) - 代码组织与依赖
- [03-database](./03-database.md) - 数据模型总览
- [04-frontend](./04-frontend.md) - 前端与渲染
- [05-api-server](./05-api-server.md) - API 服务层
- [06-agents-governance](./06-agents-governance.md) - Agent 与治理
- [07-chat-search-memory](./07-chat-search-memory.md) - 对话/搜索/记忆
- [08-connectors-channels](./08-connectors-channels.md) - 连接器与渠道
- [09-growth-packs-plugins](./09-growth-packs-plugins.md) - 增长/行业包/外部技能
- [10-sidecars](./10-sidecars.md) - 周边服务（本篇）
- [11-run-deploy](./11-run-deploy.md) - 运行与部署
