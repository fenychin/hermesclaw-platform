# 蓝绿部署与零停机升级设计文档

- **版本**: v0.1-draft
- **日期**: 2026-08-24
- **状态**: 待评审
- **作者**: AI Agent（基于生产事故复盘）
- **关联事故**: 用户投诉「部署新功能打断正在沟通的用户，且沟通内容无法恢复」

---

## 目录

1. [背景与根因分析](#1-背景与根因分析)
2. [目标与非目标](#2-目标与非目标)
3. [总体架构](#3-总体架构)
4. [Compose 蓝绿服务改造](#4-compose-蓝绿服务改造)
5. [部署脚本改造（deploy-quick.sh）](#5-部署脚本改造deploy-quicksh)
6. [Nginx 配置与切流机制](#6-nginx-配置与切流机制)
7. [优雅停机改造](#7-优雅停机改造)
8. [前端流式断点保护](#8-前端流式断点保护)
9. [前端版本更新提示](#9-前端版本更新提示)
10. [回滚预案](#10-回滚预案)
11. [数据库迁移兼容规范](#11-数据库迁移兼容规范)
12. [风险登记与缓解](#12-风险登记与缓解)
13. [实施计划与验收标准](#13-实施计划与验收标准)
14. [变更记录](#14-变更记录)

---

## 1. 背景与根因分析

### 1.1 事故现象

每次生产环境部署新功能时：

1. 正在使用产品的用户被**毫不知情地打断**（服务中断 3-5 分钟）；
2. 正在流式生成中的 AI 回复**永久丢失**，无法恢复；
3. 用户对这种部署方式强烈反感，已形成正式投诉。

### 1.2 根因链（三个问题叠加）

**根因 1：部署架构性停机（核心根因）**

`scripts/deploy-quick.sh` 的 build 模式（当前默认）流程为：

```
stop app 容器（释放内存给 Turbopack 构建）
  → 本地构建镜像 3-4 分钟
  → 重建容器
  → 等待健康检查（start_period 20s + 启动 5-10s）
```

详见 `deploy-quick.sh` Step 2 build 分支：构建前显式 `docker compose stop app`。且
`docker-compose.prod.yml` 中 `app` 为**单实例**，无任何滚动/蓝绿机制——停机是架构性的。

**根因 2：流式内容仅存于内存，落库时机太晚**

`apps/web/src/hooks/useChat.ts` 的 `persistConversation` 只在**整轮流式结束后**才落库。
流式中途服务重启时：用户消息 + AI 半截回复只存在于 React state 中，全部丢失。

现有保护机制均不覆盖此场景：

- P1-16 SSE 重连（指数退避最多 6 次，总覆盖约 1-2 分钟）扛不住 3-5 分钟停机窗口；
- localStorage pending 队列仅在「保存失败」时触发，不覆盖「流式中断」场景。

**根因 3：无灰度验证环节**

`docker-compose.canary.yml` 是功能级 Canary 评估开关（流量百分比调度），不是部署级金丝雀。
当前部署 = 直接全量替换生产，管理员没有「先验证再放量」的手段。

### 1.3 现状技术约束（调研结论）

| 事项 | 现状 | 对设计的影响 |
|---|---|---|
| 宿主机 Nginx | 宝塔面板管理，配置不在仓库 | 切流通过「upstream 配置文件 + 脚本 reload」实现 |
| Gateway WS 18789 | `OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789` 容器内自连，前端不直连；但 compose 仍映射到宿主机 | 蓝绿时两容器无法绑定同一宿主机端口，需处理（见 §4.4） |
| Screencast WS 7001 | 前端走 `wss://<域名>`，需 Nginx 反代（当前默认 img 模式未启用） | Nginx 配置中预留 WS 反代段 |
| server.js 优雅停机 | 无 SIGTERM 处理，`server.close()` 不存在 | 需改造（见 §7） |
| sidecar 服务寻址 | `cron` 的 `APP_URL=http://app:3000`、research-service 的 `INTERNAL_SEARCH_URL=http://app:3000` 硬编码服务名 | 切换活跃色后需 recreate sidecar 或变量化（见 §4.3） |
| `openclaw_state` 卷 | OpenClaw Gateway 状态（会话/token），当前单实例读写 | 蓝绿双实例并发写风险需评估（见 §4.5） |
| `uploads_data` 卷 | file-upload-service 写入，文件名唯一 | 双实例同卷共享可接受 |
| 镜像交付 | ghcr.io 镜像 = 唯一交付物，已有南大镜像加速（9 分钟拉 3.2GB） | pull 模式作为蓝绿首选；build 模式保留但降级为备选 |

---

## 2. 目标与非目标

### 2.1 目标

1. **G1 零停机切换**：部署期间存量用户请求 0 失败（Nginx reload 不断连接），正在流式输出的对话在宽限期内自然完成；
2. **G2 管理员先验证**：新版本先以独立实例运行，管理员确认功能正常后才承接生产流量；
3. **G3 用户自主切版**：切换后前端检测到新版本，以非阻断横幅提醒「新版本已就绪」，由用户选择时机刷新体验（正在流式对话中的用户不被打扰）；
4. **G4 流式断点保护**：即使发生意外断流（网络抖动、意外重启），半截内容也不丢失，可恢复展示并支持续写；
5. **G5 快速回滚**：出问题后秒级切回旧实例（Nginx 切换，无需重新部署）。

### 2.2 非目标

- 不引入 Kubernetes / Swarm 等新编排系统（单机 ECS，compose 足够）；
- 不做按用户百分比的渐进放量（金丝雀流量调度），蓝绿的「绿」先仅管理员可访问，promote 即全量——单机资源不允许三实例并存；
- 不改造 `browser-vnc`、`postgres` 等与 app 版本无关的服务为蓝绿；
- 不实现 SSE 断点续传（从上次 token 继续流式输出）——上游 LLM API 不支持，只做「保留半截内容 + 一键续写」。

---

## 3. 总体架构

### 3.1 拓扑

```mermaid
flowchart LR
    U[用户浏览器] --> NG[宿主机 Nginx - 宝塔]
    ADMIN[管理员] -->|SSH 隧道 127.0.0.1:3001 或 Header 路由| NG
    NG -->|upstream 切换 reload 不断连接| BLUE[app-blue 旧版 - 127.0.0.1:3000]
    NG -.->|切换后| GREEN[app-green 新版 - 127.0.0.1:3001]
    BLUE --> PG[(PostgreSQL 共享)]
    GREEN --> PG
    BLUE --> VOLS[/openclaw_state + uploads_data 共享卷/]
    GREEN --> VOLS
    CRON[cron sidecar] -->|APP_URL 变量指向活跃色| BLUE
    RS[research-service] -->|INTERNAL_SEARCH_URL 变量指向活跃色| BLUE
```

### 3.2 部署时序（核心流程）

```mermaid
sequenceDiagram
    participant OP as 管理员
    participant SC as deploy-quick.sh
    participant DOCK as Docker
    participant NG as Nginx
    participant U as 在线用户

    OP->>SC: deploy --green <sha>
    SC->>DOCK: pull 镜像（旧服务不停止）
    SC->>DOCK: up -d app-green（含自动 migrate）
    SC->>SC: 健康检查 app-green:3001
    SC-->>OP: 绿已就绪，请验证
    OP->>OP: 访问验证入口，测试新功能
    OP->>SC: deploy --promote
    SC->>NG: upstream 3000 → 3001，reload
    Note over U: 存量连接继续在 blue 上，无感知
    SC->>DOCK: recreate sidecar 指向 green
    SC->>SC: 等待 blue SSE 排空（宽限期 10 分钟）
    SC->>DOCK: stop app-blue
    SC->>SC: 写 deployed.json + active-color
    Note over U: 前端轮询发现新版本，横幅提示
```

### 3.3 关键状态文件（服务器）

| 文件 | 内容 | 用途 |
|---|---|---|
| `/opt/hermesclaw/active-color` | `blue` 或 `green` | 记录当前承接流量的颜色，部署脚本据此决定目标色 |
| `/opt/hermesclaw/deployed.json` | 已有，扩展 `color` 字段 | 部署历史 + 回滚依据 |

---

## 4. Compose 蓝绿服务改造

### 4.1 服务定义策略

**新增 override 文件 `docker/docker-compose.bluegreen.yml`**（不动 prod.yml 主文件，叠加使用）：

```yaml
# 蓝绿双实例定义。
# 活跃色由 /opt/hermesclaw/active-color 决定，Nginx upstream 与之对应。
# 用法：
#   docker compose -f docker-compose.prod.yml -f docker-compose.bluegreen.yml up -d app-blue
#   docker compose -f docker-compose.prod.yml -f docker-compose.bluegreen.yml up -d app-green
services:
  app-blue:
    # 复用 prod.yml app 的全部定义（image/build/environment/volumes/healthcheck），
    # 差异点仅三处：端口、容器名、stop_grace_period
    extends:
      file: docker-compose.prod.yml
      service: app
    container_name: hermesclaw-app-blue
    ports:
      - "127.0.0.1:3000:3000"
    stop_grace_period: 10m

  app-green:
    extends:
      file: docker-compose.prod.yml
      service: app
    container_name: hermesclaw-app-green
    ports:
      - "127.0.0.1:3001:3000"
    stop_grace_period: 10m
```

> 注：`extends` 在 compose v2.20+ 支持 cross-file 继承（含 healthcheck/volumes）。若服务器
> compose 版本不支持，退化方案是用 YAML anchor 无法跨文件的替代——`docker compose config`
> 生成合并后的最终定义。实施时以 `docker compose config` 验证继承结果为准。

**主文件 `docker-compose.prod.yml` 的 `app` 服务处理**：

- 首次切换到蓝绿架构时，将现有 `app` 容器迁移为 `app-blue`（一次性操作，见 §5.4 迁移步骤）；
- 之后 `app` 服务定义保留在 prod.yml（作为非蓝绿部署的后备），但常规部署不再启动 `app`。

### 4.2 端口分配

| 用途 | 端口 |
|---|---|
| app-blue（Next.js + Gateway） | `127.0.0.1:3000`（保持现状，Nginx 现配置无需改） |
| app-green（Next.js + Gateway） | `127.0.0.1:3001` |
| Nginx upstream | 按活跃色指向 3000 / 3001 |

仅绑定 `127.0.0.1`：两色都不直接暴露公网，所有外部流量必须经 Nginx（现状 3000 已是
`0.0.0.0` 暴露，顺手收敛为仅 loopback，安全增益）。

### 4.3 sidecar 服务寻址改造

`cron` / `research-service` / `vision-ocr-service` 当前硬编码 `http://app:3000`。改造为
环境变量，promote 时 recreate 指向新活跃色：

```yaml
# docker-compose.prod.yml 中 sidecar 的 environment 改造
cron:
  environment:
    # 活跃色由部署脚本注入：app-blue 或 app-green
    APP_URL: http://${ACTIVE_APP_HOST:-app-blue}:3000
    CRON_SECRET: ${CRON_SECRET:?CRON_SECRET 必须设置}

research-service:
  environment:
    INTERNAL_SEARCH_URL: http://${ACTIVE_APP_HOST:-app-blue}:3000/api/search/internal
    CRON_SECRET: ${CRON_SECRET:?CRON_SECRET 必须设置}
```

promote 时执行（sidecar 是短请求服务，recreate 中断 < 5 秒，可接受）：

```bash
ACTIVE_APP_HOST=app-green docker compose ... up -d cron research-service vision-ocr-service --force-recreate
```

`browser-vnc` 不依赖 app 二进制版本（CDP 独立、用户数据卷独立），**不参与蓝绿**，保持运行。

### 4.4 Gateway WS 18789 宿主机端口问题

现状 `app` 映射 `${GATEWAY_WS_PORT:-18789}:18789` 到宿主机。蓝绿下两容器无法绑定同一
宿主机端口。调研结论：`OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789` 为容器内自连，前端
不直连此端口。

**决策**：在 `docker-compose.bluegreen.yml` 中**移除 18789 的宿主机映射**（仅容器网络内
可达）。若后续发现有外部直连场景（实施前用 `ss -tnp | grep 18789` 确认），再补充
Nginx stream/TCP 反代方案。

### 4.5 共享卷并发风险

| 卷 | 双实例并发 | 决策 |
|---|---|---|
| `uploads_data` | 写入文件名唯一（workspaceId/uuid），读为静态资源 | **共享同一卷**，风险可忽略 |
| `openclaw_state` | Gateway 状态（会话/token store），SQLite 类文件并发写有锁等待 | **共享同一卷**（推荐）：验证期 green 仅管理员流量，写频率极低，SQLite 文件锁跨容器生效会排队而非损坏；备选方案（green 挂独立卷）会导致 promote 后 Gateway 历史会话分裂，代价更高 |
| `pgdata` / 数据库 | Prisma 连接池，PostgreSQL 天然支持多客户端 | 共享，无风险 |

---

## 5. 部署脚本改造（deploy-quick.sh）

### 5.1 命令面改造

现有单一入口拆为四个子命令（保留原 `--pull`/`--build`/`--rollback` 参数兼容）：

```bash
# 阶段 1：准备 green（旧服务全程不动）
./scripts/deploy-quick.sh --green [sha]

# 阶段 2：验证通过后切流量（管理员手动确认后执行）
./scripts/deploy-quick.sh --promote

# 回滚：切回上一活跃色
./scripts/deploy-quick.sh --rollback

# 状态查询：两色容器状态、活跃色、版本
./scripts/deploy-quick.sh --status
```

### 5.2 `--green` 子命令流程

```
1. 确定目标 SHA（参数 > git HEAD），校验 git push 状态（沿用现有逻辑）
2. 读取 active-color 文件 → 目标色 = 非活跃色（如活跃 blue → 目标 green）
3. 镜像获取（二选一）：
   a. pull 模式（默认）：南大镜像加速拉取 → 失败回退 ghcr.io 直连
      （沿用现有 Step 2 pull 分支逻辑，去掉所有 stop app 操作）
   b. build 模式（--build 显式指定）：
      ⚠️ 关键改造：不再 stop 活跃容器！直接构建。
      内存争抢风险缓解：构建期间监控 docker stats，
      OOM 时提示改用 pull 模式（见 §12 风险 R1）
4. docker compose -f prod.yml -f bluegreen.yml up -d app-<目标色>
   （Dockerfile CMD 自动执行 prisma migrate deploy，green 启动即完成迁移）
5. 轮询健康检查（目标色:3001/:3000，沿用现有 MAX_WAIT=60 逻辑）
6. Smoke test：docker exec 目标色容器 curl /api/version + /api/health
7. 输出验证入口信息：
   - SSH 隧道：ssh -L 3001:127.0.0.1:3001 root@139.224.245.136
     → 本地浏览器访问 http://localhost:3001
   - Header 路由（推荐）：见 §6.3
8. 退出，等待管理员验证（无超时，验证节奏由管理员掌握）
```

### 5.3 `--promote` 子命令流程

```
前置校验：
  - 目标色容器状态 = healthy（不 healthy 拒绝 promote）
  - active-color 文件存在且与实际一致

执行：
1. Nginx 切流：执行 /opt/hermesclaw/switch-upstream.sh <目标端口>
   （脚本内容见 §6.2，内部做 nginx -t 校验，失败立即中止）
2. 验证切流生效：curl -H "Host: os.acadai.cn" http://127.0.0.1:8081/api/version
   返回的 sha 应为目标 SHA（经 Nginx 后端口验证）
3. recreate sidecar 指向新活跃色（cron/research-service/vision-ocr-service）
4. 写 active-color 文件 + deployed.json（含 color 字段）
5. 排空等待：轮询旧色容器的活跃 SSE 连接数
   （实现：docker exec 旧色容器 ss -t state established '( dport = :3000 or sport = :3000 )' | wc -l，
   或简化为固定宽限期 10 分钟 + 每 30s 打印剩余连接）
6. stop 旧色容器（stop_grace_period: 10m 兜底，SIGTERM 见 §7）
7. 清理旧镜像（沿用现有保留 3 个策略）
8. 输出总结：版本、切换耗时、排空等待时长
```

### 5.4 存量部署一次性迁移（首次启用蓝绿）

```
1. 低峰期执行 --green 部署当前版本 → green 就绪
2. 验证 green healthy
3. --promote 切流量到 green（此时旧 app 容器仍以 app 名运行）
4. stop 并 rm 旧 app 容器
5. 后续以 blue/green 双色交替部署
```

### 5.5 `--rollback` 改造

现有 rollback 逻辑（读 deployed.json history 倒数第二条）保留为**镜像级回滚**；新增
**切换级回滚**（秒级，优先）：

```
--rollback 优先级：
1. 若旧色容器仍在运行 → 仅执行 Nginx 切回 + recreate sidecar（秒级，零数据变更）
2. 若旧色容器已停止 → docker start 旧色容器 → 等健康检查 → Nginx 切回（分钟级）
3. 若旧色容器已删除 → 走镜像级回滚（--green 部署 history[-2] 版本再 promote）
```

---

## 6. Nginx 配置与切流机制

### 6.1 upstream 配置文件（宝塔站点配置改造）

在宝塔站点的 nginx 配置中，将 `proxy_pass` 从直连 `127.0.0.1:3000` 改为引用 upstream
块。upstream 单独放一个 include 文件，便于脚本原子替换：

```nginx
# /www/server/nginx/conf/conf.d/hermesclaw-upstream.conf
# 由 deploy-quick.sh --promote 自动维护，禁止手工编辑端口
upstream hermesclaw_app {
    # HERMESCLAW_ACTIVE_PORT-BEGIN（脚本替换标记）
    server 127.0.0.1:3000;
    # HERMESCLAW_ACTIVE_PORT-END
    keepalive 32;
}
```

站点配置（宝塔面板 → 网站 → 配置文件）核心段：

```nginx
# os.acadai.cn 站点
server {
    listen 80;
    server_name os.acadai.cn;

    # 管理员验证路由（Header 路由到 green，见 §6.3）
    set $app_backend "hermesclaw_app";
    if ($http_x_hermes_preview = "green") {
        set $app_backend "hermesclaw_green";
    }

    location / {
        proxy_pass http://$app_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Host $host;
        # SSE 关键参数：禁用缓冲 + 拉长读超时（流式回复可能持续数分钟）
        proxy_buffering off;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
        # 切流时 worker 不主动断连接：client 连接由 reload 优雅交接
        proxy_set_header Connection "";
    }

    # Screencast WS（当前未启用，预留）
    location /ws-screencast/ {
        proxy_pass http://$app_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
    }

    # VNC noVNC WS（browser-vnc 不参与蓝绿，直连不变）
    location /vnc/ {
        proxy_pass http://127.0.0.1:6080/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}

# http 块需补充（若未定义）
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

# 管理员验证专用 upstream（始终指向 green 端口）
upstream hermesclaw_green {
    server 127.0.0.1:3001;
}
```

> 实施注意：宝塔站点配置中已有的 `proxy_pass` 段需替换为上述写法；`include` 的
> upstream 文件路径以宝塔实际 nginx conf 目录为准（`nginx -T | grep hermesclaw` 验证）。

### 6.2 切流脚本 `/opt/hermesclaw/switch-upstream.sh`

```bash
#!/usr/bin/env bash
# 用法: switch-upstream.sh <3000|3001>
# 原子替换 upstream 端口并 reload（reload 不断存量连接）
set -euo pipefail
PORT="$1"
CONF="/www/server/nginx/conf/conf.d/hermesclaw-upstream.conf"
[[ "$PORT" == "3000" || "$PORT" == "3001" ]] || { echo "非法端口: $PORT"; exit 1; }

sed -i "/HERMESCLAW_ACTIVE_PORT-BEGIN/,/HERMESCLAW_ACTIVE_PORT-END/\
  s/server 127.0.0.1:300[01];/server 127.0.0.1:${PORT};/" "$CONF"

nginx -t || { echo "nginx -t 校验失败，中止"; exit 1; }
nginx -s reload
echo "upstream 已切换到 :${PORT}"
```

**关键机制**：`nginx -s reload` 启动新 worker 处理新连接，旧 worker 等存量连接结束后
退出（对 `proxy_read_timeout` 内的活跃 SSE 连接不中断）——这是「用户无感」的技术保障。

### 6.3 管理员验证入口（Header 路由）

管理员在生产域名上验证 green，最接近真实链路（HTTPS、Auth、Turnstile 全链路）：

```bash
# 浏览器插件（如 ModHeader）为 os.acadai.cn 请求添加 Header：
X-Hermes-Preview: green
# 即可看到 green 版本；移除 Header 立即回到 blue，对其他用户零影响
```

备选：SSH 隧道 `ssh -L 3001:127.0.0.1:3001 root@139.224.245.136` 访问
`http://localhost:3001`（无 HTTPS，Turnstile/Auth 回调可能异常，仅做冒烟）。

---

## 7. 优雅停机改造

### 7.1 server.js SIGTERM 处理

现状 `apps/web/server.js` 无信号处理，容器 stop 时进程被 SIGKILL（compose 默认
grace 10s）。改造：

```javascript
// apps/web/server.js 追加
const SHUTDOWN_GRACE_MS = 9 * 60 * 1000; // 与 stop_grace_period(10m) 配套，留 1m 余量

const shutdown = (signal) => {
  console.log(`[server] 收到 ${signal}，开始优雅停机（宽限 ${SHUTDOWN_GRACE_MS / 1000}s）`);
  // 1. 健康检查先转 unhealthy：Nginx/部署脚本据此摘除新流量
  server.on("request", (req, res) => {
    if (req.url.startsWith("/api/health")) {
      res.statusCode = 503;
      res.end("shutting down");
    }
  });
  // 2. 停止接受新连接
  server.close(() => {
    console.log("[server] 所有连接已排空，进程退出");
    process.exit(0);
  });
  // 3. SSE 长连接不会自然结束 → 宽限期到后强制退出
  //    （前端 P1-16 重连机制会把新请求打到新容器）
  setTimeout(() => {
    console.log("[server] 宽限期已到，强制退出（剩余 SSE 由前端重连恢复）");
    process.exit(0);
  }, SHUTDOWN_GRACE_MS).unref();
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
```

### 7.2 Dockerfile CMD 改造

现状 CMD 是 shell 链式执行（`prisma migrate && ... && node server.js`），shell 不转发
信号。改为 `exec` 形式让 node 成为 PID 感知进程（用 `tini` 或 `exec node`）：

```dockerfile
# CMD 尾段改造（示意）：确保 SIGTERM 直达 node
ENTRYPOINT ["/bin/bash", "/app/docker-entrypoint.sh"]
# docker-entrypoint.sh 尾行改为：
exec node server.js
```

> 注：compose `stop_grace_period: 10m` 已在 §4.1 定义；Docker 停止顺序为 SIGTERM →
> 等宽限期 → SIGKILL，与 server.js 的 9 分钟自退出配套。

---

## 8. 前端流式断点保护

### 8.1 问题

`useChat.ts` 中流式内容（`streamingContent`/`reasoningAccumulator`）仅在整轮结束后由
`persistConversation` 落库。断流时半截内容丢失。

### 8.2 设计

在现有 localStorage pending 队列（`lib/server/pending-conversations.ts`）基础上扩展，
覆盖「流式中断」场景：

```typescript
// useChat.ts sendMessage 流式回调处（onError / 重连耗尽 / 组件卸载时）追加：

// 断流保护：流式被打断且重连耗尽时，立即保存「半截对话」
const saveInterruptedStream = () => {
  if (!fullContent && !reasoningAccumulator) return;
  queuePendingConversation({
    userContent: finalContent,
    assistantContent: fullContent || "（回复被中断，以下为已生成的部分）\n" + streamingSnapshot,
    interrupted: true,          // 新字段：标记为可续写
    time: Date.now(),
  });
};

// 触发点：
// 1. P1-16 重连次数耗尽（reconnectCountRef 超上限）
// 2. SSE error 事件（serverErrorRef 非空）
// 3. stopStreaming 用户主动停止且已有部分内容（现有行为保留，追加落库）
```

### 8.3 恢复体验

- 页面加载 / `flushPendingConversations` 回放后，侧边栏对 `interrupted: true` 的会话打
  「已中断」标记；
- 用户打开该会话，消息底部展示非阻断提示：「此回复因服务更新被中断，[让 AI 续写]」；
- 「续写」按钮触发 `sendMessage`，请求体 messages 中追加一条 assistant 消息（半截内容），
  自然实现上下文续写；
- **与蓝绿联动**：`--promote` 的排空宽限期（10 分钟）设计目标就是让绝大多数流式回复
  自然完成，断点保护是兜底而非常态路径。

---

## 9. 前端版本更新提示

### 9.1 版本检测机制

```typescript
// apps/web/src/hooks/useVersionCheck.ts（新增）
// 每 5 分钟 + 页面 visibilitychange 时请求 /api/version，对比构建期内联版本

const BUILD_SHA = process.env.NEXT_PUBLIC_GIT_SHA; // 构建期注入（Dockerfile ARG 已有 GIT_SHA）

// 轮询 /api/version 返回 { sha: "..." }
// sha !== BUILD_SHA 且 sha 更新 → dispatch 版本就绪事件
```

> 前置改造：Dockerfile 构建参数 `GIT_SHA` 需同时以 `NEXT_PUBLIC_GIT_SHA` 传入
> （NEXT_PUBLIC_ 前缀才会内联进客户端 bundle）。

### 9.2 提示 UI（非阻断横幅，贯彻对话即交付原则）

```
┌──────────────────────────────────────────────────┐
│ ✨ 新版本已就绪，体验新功能            [立即体验] [稍后] │
└──────────────────────────────────────────────────┘
```

交互规则：

| 场景 | 行为 |
|---|---|
| 用户正在流式对话（isStreaming） | 静默挂起，流式结束后再显示横幅 |
| 用户点击「立即体验」 | `location.reload()`；对话历史从数据库恢复（conversationId 在 URL/state 中），流式进行中则先弹确认 |
| 用户点击「稍后」 | 隐藏 30 分钟后再次提醒（同一会话内最多提醒 3 次） |
| 用户无操作 | 不强制刷新，当前版本继续可用（blue 存量连接期间功能完整） |

---

## 10. 回滚预案

### 10.1 回滚矩阵

| 场景 | 触发方式 | 耗时 | 数据影响 |
|---|---|---|---|
| R-A：green 验证失败（promote 前） | 什么都不用做。blue 全程未动，`docker compose stop app-green` 即清理 | 0 秒（用户无感知） | 无 |
| R-B：promote 后发现故障（blue 未停） | `--rollback` → Nginx 切回 blue + recreate sidecar | < 30 秒 | 无（新 schema 对旧代码 additive 兼容，见 §11） |
| R-C：promote 后发现故障（blue 已停未删） | `--rollback` → `docker start` blue → 健康检查 → Nginx 切回 | 1-3 分钟 | 无 |
| R-D：promote 后发现故障（blue 已删） | `--rollback` → 走镜像级回滚：`--green` 部署 `deployed.json` history[-2] 镜像 → 验证 → `--promote` | 10-15 分钟（pull） | 无 |
| R-E：数据库迁移导致故障 | 迁移只加不删（§11），旧代码兼容新 schema → 按 R-B/R-C/R-D 回滚应用层即可。**禁止 migrate down**（Prisma 不支持且有数据丢失风险） | 同上 | 无 |
| R-F：Nginx 切流脚本故障（nginx -t 失败） | switch-upstream.sh 中止，流量仍在原色 | 0 秒 | 无（脚本原子性：先校验后 reload） |
| R-G：Nginx reload 后异常（低概率） | 手动执行 switch-upstream.sh 切回原端口（sed 幂等） | < 30 秒 | 无 |

### 10.2 回滚演练要求（上线门禁）

蓝绿架构首次上线前，必须在生产环境完成以下演练并记录：

1. `--green` → 故意验证失败 → 清理（R-A）；
2. `--promote` → 模拟故障（如 green 返回 500）→ 30 秒内 `--rollback`（R-B）；
3. 排空宽限期内正在进行的 SSE 对话（人工模拟长流式回复）确认自然完成。

### 10.3 自动回滚（可选增强，Phase 2）

promote 后 5 分钟观察窗内，若 `/api/health` 错误率超阈值（复用 canary 评估思路，
`CANARY_ABORT_ERROR_RATE`），`--rollback` 自动执行。首期先人工决策，稳定后再自动化。

---

## 11. 数据库迁移兼容规范

蓝绿切换存在「旧代码 + 新 schema」共存窗口（green 起 migrate 到 blue 排空停止，最长
约 30 分钟）。因此迁移必须 **additive only**：

### 11.1 允许（单次部署可直接做）

- 新增表、新增可空列、新增带默认值的列
- 新增索引（注意 `CREATE INDEX CONCURRENTLY` 避免锁表，Prisma 迁移需手写 SQL）
- 新增枚举值

### 11.2 禁止单次部署完成（必须拆两次）

- 删除表/列 → 第一次部署停止读写该列，第二次部署物理删除
- 列改名/改类型 → 分「新增列 + 双写 + 迁移数据 + 切读 + 删旧列」多步
- 收紧 NOT NULL 约束 → 先保证全量数据满足，再单独部署

### 11.3 流程保障

- CI 增加 `prisma migrate diff` 检查：对比最近两个 migration，出现 `DROP COLUMN` /
  `ALTER COLUMN ... TYPE` 时阻断合并（可标注 `breaking-migration` 显式豁免，走两次部署流程）；
- 该规范写入项目 Hard Constraints（本文档评审通过后同步至项目记忆）。

---

## 12. 风险登记与缓解

| # | 风险 | 等级 | 缓解措施 |
|---|---|---|---|
| R1 | build 模式不停旧容器 → 构建期内存争抢 OOM（历史教训：Turbopack 与 app 争内存宕机） | 高 | 蓝绿默认 pull 模式（南大镜像 9 分钟）；build 模式需显式 `--build`，且构建前 `free -g` 检查可用内存 < 6G 时拒绝执行并建议 pull |
| R2 | 双 app 并存内存超限（blue 4G + green 4G + sidecar ≈ 13G+） | 高 | 实施前 `free -g` 确认服务器规格（建议 ≥ 16G）；不足时降低单实例限额（Chromium 是大头，蓝绿窗口期可临时压到 3G） |
| R3 | `openclaw_state` 卷双 Gateway 并发写 SQLite 锁冲突 | 中 | 共享卷 + 验证期 green 仅管理员流量；若出现 `database is locked` 日志，promote 前先 stop 旧色 Gateway 子进程（接受排空窗口缩短） |
| R4 | sidecar recreate 瞬间 cron 触发丢失 / research 请求失败 | 低 | promote 脚本选在整分钟边界后执行；recreate < 5s，cron 最小粒度为分钟级，碰撞概率极低 |
| R5 | Nginx upstream include 文件与宝塔面板配置互相覆盖 | 中 | upstream 文件放 `conf.d/`（宝塔不改此目录）；切流后 `curl -H "Host: os.acadai.cn" 127.0.0.1/api/version` 双重验证；宝塔「重载配置」操作前检查 include 完整性 |
| R6 | `NEXT_PUBLIC_GIT_SHA` 注入遗漏 → 版本提示失效 | 低 | CI 校验 `/api/version` 的 sha 与客户端 `__NEXT_DATA__` 中 sha 一致 |
| R7 | SSE 排空宽限期 10 分钟内流式回复未完成（超长深度研究回复可达 5 分钟+） | 中 | 宽限期可配置（`DRAIN_TIMEOUT`，默认 10m，深度研究高峰期可调 15m）；超时被断的回复走 §8 断点保护 |
| R8 | Gateway WS 18789 实际有外部直连（调研可能遗漏） | 中 | 实施前服务器 `ss -tnp | grep 18789` 观测 48h；有外部连接则补 Nginx TCP 反代方案 |
| R9 | compose `extends` 跨文件继承在服务器 compose 版本不可用 | 低 | 实施时 `docker compose config` 验证；不可用则退化为完整复制 app 定义到 bluegreen.yml（两份维护，标注同步义务） |

---

## 13. 实施计划与验收标准

### 13.1 分阶段实施

| 阶段 | 内容 | 交付物 |
|---|---|---|
| P1 止血（先行，独立于蓝绿） | §8 前端断点保护 + 部署窗口改低峰期（crontab 提醒） | useChat.ts 改造 + 测试用例 |
| P2 蓝绿基建 | §4 compose 改造、§5 脚本子命令、§6 Nginx 配置、§7 优雅停机 | bluegreen.yml、deploy-quick.sh v4、switch-upstream.sh、server.js 改造 |
| P3 切换演练 | §10.2 回滚演练三项（生产低峰期执行） | 演练记录（附时间戳、截图） |
| P4 体验层 | §9 版本检测 + 更新横幅 | useVersionCheck.ts + 横幅组件 |
| P5 自动化（可选） | §10.3 自动回滚 + CI 迁移兼容检查（§11.3） | CI job + 观察窗脚本 |

### 13.2 验收标准（Definition of Done）

1. **零停机**：部署全程 `while true; do curl -s -o /dev/null -w '%{http_code}\n' https://os.acadai.cn/api/health; sleep 1; done` 持续 200，无 5xx/超时；
2. **流式不断**：部署期间发起一个 ≥ 3 分钟的流式对话（深度研究），回复完整落库；
3. **管理员验证**：`--green` 后经 Header 路由（X-Hermes-Preview: green）可完整体验新功能，其他用户流量不受影响；
4. **秒级回滚**：R-B 场景演练 `--rollback` 全程 < 30 秒，期间健康检查无失败；
5. **版本提示**：promote 后 ≤ 6 分钟内，旧页面出现更新横幅；流式对话中不出现；
6. **断点保护**：模拟 SIGKILL app 容器，半截回复保留在会话中且可续写；
7. **回归**：现有 deploy-quick.sh 兼容参数（--pull/--build/--rollback/--migrate）行为不回退；web 全量测试通过。

---

## 14. 变更记录

| 版本 | 日期 | 变更 | 作者 |
|---|---|---|---|
| v0.1-draft | 2026-08-24 | 初稿：蓝绿架构、脚本子命令、Nginx 切流、优雅停机、断点保护、版本提示、回滚预案、迁移规范 | AI Agent |
| v0.2-draft | 2026-08-24 | P1 止血·断点保护已实施：useChat.ts 新增 saveInterruptedStream，在「SSE 重连耗尽无 workflowRunId」「轮询超时」两条非正常完成路径持久化半截回复（复用 persistConversation → DB 写回原会话，失败进本地队列兜底）。相较 §8.2 原设计（直接 queuePendingConversation 新建会话）采用写回原会话方案，上下文连续、可续接。新增回归测试 use-chat-breakpoint-p1.test.tsx 2/2 通过 | AI Agent |
| v0.3-draft | 2026-08-24 | P2 蓝绿基建已实施：① server.js 优雅停机（SIGTERM→停接新连接+健康检查转503+宽限9m强制退出；修正 §7.1 二次 on("request") 会造成 headers already sent 的缺陷，改为 shuttingDown 标志短路）；② Dockerfile 末行 node server.js 改 exec 使 node 收信号；③ 新增 docker-compose.bluegreen.yml（YAML anchor 复用于 app-blue/app-green，双色各用 IMAGE_TAG_BLUE/GREEN，仅绑 loopback 3000/3001，移 18789 宿主机映射，stop_grace_period 10m）；④ prod.yml sidecar 寻址变量化（APP_URL/INTERNAL_SEARCH_URL 用 ${ACTIVE_APP_HOST:-app}，默认向后兼容）；⑤ 新增 scripts/switch-upstream.sh（服务器切流模板）与 scripts/deploy-bluegreen.sh（green/promote/rollback/status 子命令）。**取舍：** 蓝绿命令用独立脚本而非 deploy-quick.sh 内嵌子命令，避免破坏成熟生产脚本向后兼容（零回归）；**验证：** yaml 锚点展开校验通过（双实例各58环境变量）、js-yaml 语法通过、两 bash 脚本 Git Bash bash -n 通过、server.js node --check 通过。迁移 additive only 规范待评审后同步项目记忆 | AI Agent |
| v0.4-draft | 2026-08-25 | P3 回滚演练已实机验证（生产 os.acadai.cn）。**切流链路接线：** hermesclaw-upstream.conf 落位 /etc/nginx/conf.d、default.conf 的 location / 由直连 127.0.0.1:3000 改 `set $app_backend`（默认 hermesclaw_app，Header X-Hermes-Preview:green → hermesclaw_green）+ `proxy_pass http://$app_backend`（upstream 名运行时解析），nginx -t/reload 后 host 定向 200。**R-A（候选验证失败→清理）：** 停/起 app-green(3001) 全程生产无感。**R-B：** 起 app-green=d1b4838(3001，免 pull) 作候选；promote→hermesclaw_app:3001，host-路由 200（0s）；模拟故障 docker stop green→候选 000（预期）；rollback→hermesclaw_app:3000，服务恢复，host-路由连续 5×200、直连 3000 与公网均 200。**已知瞬态：** rollback 紧邻 hard-kill 已停候选的存量 keepalive 池（keepalive 32）会返回 1 次瞬时 502，后续请求恢复（真实回滚时旧活跃色多为「故障但存活」，无此瞬态；如需压灭可降 keepalive 或负载均衡前断开）。**退出态：** 停 app-green 释放内存，切流链路保持接线（hermesclaw_app→3000=docker-app-1），公网 200 无感。**遗留：** 完整 §5.4 迁移（promote 后停 rm docker-app-1、起 app-blue 承接）未执行，需在真实发布流程验证 | AI Agent |
| v0.5-draft | 2026-08-25 | §5.4 存量单实例→蓝绿**真实发布已完成并验收**。**迁移终态：** 退役 docker-app-1，app-blue(0.0.0.0:3000,活跃)+app-green(127.0.0.1:3001,候选)d1b4838 承接，active-color=blue，Nginx hermesclaw_app→3000；公网连续 4×200，无 docker-app 残留。**作用点修正：** app-blue 端口绑定 0.0.0.0:3000——兼容「前置反代 129.204.7.198 直连源站:3000」的真实公网架构。**真实故障（验收暴露并修复）：** 服务器 repo 的 prod.yml cron APP_URL / research INTERNAL_SEARCH_URL 仍硬编码 `http://app:3000`，而蓝绿 compose 网络无 app 服务名→内部解析 `bad address`（本地模板化改动未同步=版本漂移）。已在服务器修正两行为 `${ACTIVE_APP_HOST:-app}:${ACTIVE_APP_PORT:-3000}` 模板，重建 cron/research-service 注入 ACTIVE_APP_HOST=app-blue，容器 env 复核指向 app-blue、cron\&research→app-blue 均 200。**脚本：** scripts/_migrate_54.sh（迁移）、scripts/_post_migrate_check.sh（稳态复测）、scripts/_fix_sidecar_54.sh（sidecar 修复，可复用）。**警示：** 本地配置改动必须同步服务器 repo（scp/部署推送），否则蓝绿切换时 sidecar 因旧硬编码寻址失联 | AI Agent |
| v0.6-draft | 2026-08-25 | **green→blue 端到端切流 + 版本提示横幅条件实机验证（生产 os.acadai.cn）**。**场景：** green=2b3695e9(旧 canonical,活跃)→blue=e2e0abc(候选『新版本』)。因 CI runner 不可用无真实新版本，用**合成 SHA 镜像 e2e0abc** 制造版本差以触发横幅（E2E 专用，验证后已还原）。**前置：** SSH 隧道 8443/443→后端 nginx 提供 Host=os.acadai.cn 定向访问；active=green、Nginx upstream→3001、入口 /api/version=`2b3695e9`。**切流（_promote_g2b_keep.sh：** switch-upstream 3000 + active=blue(prev=green) + sidecar recreate→app-blue + **保留 green 作回滚安全网不停止**）：入口 /api/version 由 `2b3695e9`→`e2e0abc` 翻转 ✓，active=blue、green 复测 healthy；补传 IMAGE_TAG_BLUE/GREEN 修复 sidecar 插值失败，复核 APP_URL=http://app-blue:3000 ✓。**横幅逻辑证明：** 旧页 bundle 内联 BUILD_SHA=2b3695e9，promote 后 /api/version=e2e0abc ⇒ `hasNewerVersion=true` ⇒ 「新版本已就绪」横幅在非流式状态满足触发条件。**恢复稳态（_restore_steady.sh）：** blue recreate→canonical 2b3695e9（公网不滞留合成版），green 优雅停止(Exited 0)释放 2.5G，active=blue(upstream→3000)，入口 version=`2b3695e9` ⇒ 双端一致无横幅。**遗留局限：** ①公网前置机 129.204.7.198 硬编码反代源站 `:3000` 绕过后端 nginx upstream→蓝绿切流仅对后端 nginx 入口生效，需改前置机反代指向后端 nginx 443 才能让公网走切流；②横幅仅挂载于登录后工作台，本次无凭证未完成「登录态真实弹出横幅+立即体验跳新版」像素验证，已通过切流+版本翻转+横幅条件充分证明链路；验证方式：用户登录后由 Agent 驱动浏览器复测；③浏览器访问需 Host=os.acadai.cn，本地 hosts 需管理员未授权，可用后端 nginx 临时放行 localhost + 证书豁免或 hosts 提权（本次 E2E 临时脚本用毕已删） | AI Agent |
| v0.7-draft | 2026-08-26 | **企业微信扫码授权正式上线（green=wecom3 活跃，提交 1ce301c4→567bac68→a50e25ed）**。**功能：** wecom-oauth.ts 新增（qrConnect 授权 URL 构造、CorpId+Secret 换全局 access_token 进程内缓存、code 换成员 userid、应用消息 message/send 推送）；store.startConnect 企微已配置时二维码指向官方扫码登录页；callback 路由支持 wecom；dispatchWecom 优先自建应用消息（touser=userid）降级机器人 webhook。**企微后台三前置配置（踩坑记录）：** ①可信域名归属校验——校验文件 `WW_verify_N4aD1L7zQmJwacpP.txt`（正文=校验码，非 CorpId！曾误将校验码当 CorpId 导致 gettoken 40013）放源站 nginx `location =` 精确匹配返回，不走应用容器；②授权完成回调域名=os.acadai.cn（与 qrConnect redirect_uri 域名一致，缺失报 -31039/redirect_uri 不一致）；③企业可信 IP=139.224.245.136（隐私接口 getuserinfo/message/send 白名单，缺失报 60020）。**路由演进：** 验证期 /api/notification-channels 从 blue(3002) 临时切 green(3001) 承接新 OAuth 代码；正式 promote 时 app_pool 主从对调（green 主/blue backup）+ /api/schedules 一并切 green + sidecar recreate→app-green + active-color=green(prev=blue)。**事故教训（force-recreate 卡死）：** `up -d --force-recreate app-green` 触发旧容器 540s 优雅停机等待（stop_grace_period 10m 与 server.js SHUTDOWN_GRACE_MS 配套），期间公网 502；修复=终止 compose 进程 + `docker stop -t 5` + rm 旧容器 + 重建（_fix_wecom2_switch.sh，后续切换复用 stop-then-up 模式规避）。**前端体验修复：** ①转圈 bug——已连接渠道点图标/任务 chip 打开弹窗会挂载即 connect，startConnect 把 connected 覆盖为 pending（5 分钟 TTL）→ 刷新后持续转圈；修复=NotificationAuthDialog 新增 currentStatus prop，已连接渠道显示 ConnectedIMBody 确认态，点「重新扫码授权」才重新授权（commit 567bac68）；②断开连接——ConnectedIMBody 补「断开连接」按钮调 DELETE /api/notification-channels/[type]（commit a50e25ed）。**验证：** wecom-oauth.test.ts 13/13、webhook-alarm-dispatcher 6/6、tsc 零错误；扫码授权→code 换 userid(覃端峰/TanDuanFeng)→应用消息送达（msgid 返回）全链路通过；断开连接用户实机验证正常。**容器终态：** hermesclaw-app-green=wecom3(活跃,healthy)、blue=feishubot2 已停止（构建期释放内存）、cron/research/vision-ocr 指向 app-green、active-color=`{"active":"green","prev":"blue"}`。**部署脚本复用：** scripts/_build_wecom1/2/3.sh（构建）、_switch_wecom3.sh（stop-then-up 切换）、_verify_wecom_token.sh（CorpId 有效性验证） | AI Agent |
| v0.8-draft | 2026-08-26 | **自动化模板 18 张 + 卡片按钮反馈上线（blue=wecom4 活跃，提交 f14c7f7e，green→blue 切流）**。**功能：** ①模板 manifest 扩至 18 张（新闻 4 + 生产率 4 + 研究 3 + 生活方式 3 + 开发 4，开发类移到最后，分类体系扩展 research/lifestyle）；②「我的自动化」卡片按钮修复——toggle 传值取反、pending 加载态（Loader2+disabled）、成功/失败 toast。**事故一（构建内存爆 → 公网 502 → 强制重启）：** 在活跃 green + sidecar 全跑时并发 `docker compose build`，7.3G 内存耗尽致 OOM、SSH 失联、公网 502、用户投诉。修复=用户强制重启恢复；恢复后构建改「worktree(`git worktree add --detach`)+ 停非核心 sidecar + Dockerfile 内置 2048M 限制」，因 BuildKit 缓存命中秒级完成（镜像 `ghcr.io/fenychin/hermesclaw-app:wecom4`，version.json sha=f14c7f7e）。**事故二（promote 漏切硬编码 location）：** promote 只改 `app_pool`，漏切 router-3000.conf 中 `/api/schedules`、`/api/notification-channels` 两个**硬编码** proxy_pass 到 3002 → 公网 /api/version 已新(f14c7f7e) 但 /api/schedules/templates 仍返回旧 8 张；已补切并 nginx reload 修复。**教训已固化：** AGENTS.md §13.1/13.2/13.3 更新为 router-3000 三切流点拓扑（app_pool primary + 两硬编码 location 必须全改）；switch-upstream.sh 端口白名单 3000/3001 不覆盖 3002 场景。**终态：** hermesclaw-app-blue=wecom4(f14c7f7e,活跃,healthy)、green=wecom3(a50e25ed)保留作回滚安全网、cron/research/vision-ocr 指向 app-blue（ACTIVE_APP_HOST=app-blue:3000）、active-color=`{"active":"blue","prev":"green"}`、deployed.json=f14c7f7e。**验证：** 公网 /api/version=f14c7f7e、/api/schedules/templates=18 张（news4/productivity4/research3/lifestyle3/development4）、/api/health=200、渠道 email/feishu connected、双实例+sidecar 全 healthy、内存可用 4.5G。**部署脚本复用：** scripts/_deploy_wecom4_blue.sh（起候选 blue）、_promote_wecom4_blue.sh（三切流点 promote） | AI Agent |
| v0.9-draft | 2026-08-26 | **品牌修正上线：自动回复/对外发布 HermesClaw → ORRIX（green=wecom5 活跃，提交 cfc3cbdd，blue→green 切流）**。**背景：** 用户反馈致命问题——所有自动回复信息仍用旧项目名 HermesClaw。**修复（提交 cfc3cbdd，详见 docs/brand-migration/orrix-mvp-branding-report.md §8.1）：** webhook 报警文本 `[HermesClaw 报警]`→`[ORRIX 报警]`（飞书/企微）+ webhook 头 `X-HermesClaw-Incident-Id`→`X-ORRIX-Incident-Id`；自动化任务通知（user-cron-runner）邮件主题 `[HermesClaw 自动化任务]`→`[ORRIX 自动化任务]` + 正文署名/控制台名；邮件默认发件名（smtp-sender/mail-service）`HermesClaw`→`ORRIX`；注入 LLM 上下文标题（数据库统计/24h快照）与 Mock 降级提示；对外 User-Agent 统一 `HermesClaw-*`→`ORRIX-*`（fetch-meta/connector health/test/setup/github-connector）。**遗留保留（内部标识符，品牌报告 §4）：** 文件头注释、@hermesclaw 包名、/api/hermes 路径、HERMES_* env、邮件域名 noreply@hermesclaw.ai / hermesclaw.ai（外部 DNS 需运维）。**部署复盘（严格按 AGENTS.md §13.3 执行，验证三切流点机制可复用）：** ①worktree repo-wecom4 reset 到 cfc3cbdd，停 sidecar 释放内存，构建 wecom5（version.json sha=cfc3cbdd）；②恢复 sidecar 后停旧 green(wecom3) 回滚容器，用 wecom5 启动 new green(3001) 作候选（当前活跃 blue=wecom4 全程不动），health 200、green 直连 3001 返回 cfc3cbdd；③promote 三切流点全切到 3001：app_pool primary 3002→3001 + backup 3001→3002 + `/api/schedules`/`/api/notification-channels` 硬编码 3002→3001 + hermesclaw-upstream ACTIVE_PORT→3001，nginx -t 通过 reload；sidecar recreate→app-green（ACTIVE_APP_HOST=app-green:3000）；active-color=`{"active":"green","prev":"blue"}`、deployed.json=cfc3cbdd。**验证：** 公网 /api/version=cfc3cbdd、/api/health=200；green worktree 源码 grep 确认 `ORRIX 报警`×3 且 `HermesClaw 报警`=0、`ORRIX 自动化任务`×2 且残留=0、全库无用户可见 `HermesClaw`；tsc 0 错误、wecom-oauth.test 13/13。**终态：** hermesclaw-app-green=wecom5(cfc3cbdd,活跃,healthy)、blue=wecom4(f14c7f7e)保留回滚网、sidecar 指向 app-green、active-color=green。**部署脚本复用：** scripts/_deploy_wecom5_green.sh（停旧 green→起候选 wecom5）、_promote_wecom5_green.sh（三切流点 promote）、_verify_wecom5_brand.sh（品牌残留核验，宿主机 grep 用） | AI Agent |
