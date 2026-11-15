# WhatsApp 个人号接入 / OpenClaw 2026.11.2 候选色部署手册

> 版本：2026-11-10
> 关联：AGENTS.md §12.9.4（血统表）、§13.2/§13.3/§13.5/§13.7.2/§13.12、
> [docs/upstream-decisions.md #043](../upstream-decisions.md)
> 脚本：
> - `scripts/deploy/oc2026.11.2-candidate-blue.sh`
> - `scripts/deploy/oc2026.11.2-promote-blue.sh`

## 一、本轮变更

| 项 | 旧 | 新 |
|---|---|---|
| Node | `22.20` | `24.22.1`（OpenClaw 2026.11.2 准入 + 安全补丁下限） |
| OpenClaw | `2026.6.11` | `2026.11.2` |
| WhatsApp 个人号 | 无运行组件，IM 渠道页为假表单 | 官方 `@openclaw/whatsapp@2026.11.2` + 手机扫码 |
| 网关启动 | — | 容器启动时按需安装插件（marker + `timeout 300`） |

行为变化：
- `/settings/im-channels` 的 WhatsApp 改为「打开即出二维码 → 手机扫码 → 已连接」，
  不再要求 `sessionName` / 手机号 / Token。
- WhatsApp 私聊兼容 OpenClaw 默认 `session.dmScope=main`（`agent:<id>:main`），
  以 `[WhatsApp ...]` 信封认领，不再静默丢消息。
- `channels list --json` 新形状已兼容；健康态由 `channels.status` 补齐。

## 二、候选色部署（不切流）

### 2.1 前置

1. 新镜像已由 **§13.12.4 的 `build_<sha7>_<色>.sh` 在服务器本地构建完成**
   （2026-11-11 §13.12.1 修订：ACR/GHCR 通道停用，服务器本地构建为默认通道）。
2. 当前活跃色 = **green**，候选色 = **blue**；两色 SHA 必须不同（§13.7.1）。
3. 生产密钥已注入：`OPENCLAW_GATEWAY_TOKEN`（active/standby 两个 env 文件都要有）。
4. 网关出站代理已配置：`HTTPS_PROXY` / `HTTP_PROXY`，且 `NO_PROXY` **不得**命中
   `mmg.whatsapp.net`（否则扫码在 "Request Time-out" 前拿不到可用二维码）。

### 2.2 执行

```bash
cd /opt/hermesclaw/repo
# ACR 来源（默认）
ACR_USERNAME=... ACR_PASSWORD=... \
  bash scripts/deploy/oc2026.11.2-candidate-blue.sh <sha7>

# 或 GHCR 来源（§13.12.3 逐层下载）
IMAGE_SOURCE=ghcr bash scripts/deploy/oc2026.11.2-candidate-blue.sh <sha7>
```

脚本会依次：

1. 磁盘 ≥10G、无事故恢复循环、`active-color=green`、双色 SHA 不同；
2. 镜像到位（由本地四件套构建脚本产出），缺失即中止；
3. 镜像内冒烟：`node -v = v24.22.x`、`openclaw --version = 2026.11.2`；
4. 网关归属闸门：blue=`false`、green=`true`（单 Baileys 写者）；
5. stop-then-up 部署 blue（禁止 `--force-recreate`）；
6. health / 版本四点 / 端口 loopback / 新代码证据（扫码面板 chunk、API 路由非 404）；
7. 停在候选色，打印 promote 命令，**绝不切流**。

### 2.3 候选验收清单

| 检查 | 命令 / 方法 | 期望 |
|---|---|---|
| 候选 health | `curl 127.0.0.1:3002/api/health` | 200 |
| 候选版本 | `curl 127.0.0.1:3002/api/version` | 前缀 = `<sha7>` |
| 活跃不变 | `curl 127.0.0.1:3001/api/version` | 旧 SHA |
| 公网无头 | `curl https://os.acadai.cn/api/version` | 旧 SHA |
| 公网预览 | `curl -H 'X-Hermes-Preview: blue' ...` | 新 SHA |
| 端口 | `docker ps` | blue 只绑 `127.0.0.1:3002` |
| 网关归属 | `docker exec ... printenv START_OPENCLAW_GATEWAY` | blue=false / green=true |
| 核心链路 | 预览头登录、chat 流式、通知渠道、定时任务 | 正常 |

> **候选色不跑网关**：单 Baileys 写者约束下，候选色 `START_OPENCLAW_GATEWAY=false`。
> 因此候选色打开 WhatsApp 会显示「网关未连接」——这是预期。二维码真机验证在
> **promote 之后的新活跃色**上完成；本轮 WhatsApp 属新增能力（旧版从未工作），
> 不构成对既有用户的回归。

## 三、管理员批准门禁（§13.7.2）

- 批准必须针对**具体 SHA** 逐次给出；会话内「执行部署/按流程上线」不构成批准。
- 未批准禁止：promote 切流、双色同版本部署、替换回滚色镜像。

## 四、Promote（切流）

```bash
CONFIRM_PROMOTE=yes \
  bash scripts/deploy/oc2026.11.2-promote-blue.sh '<approvedBy>' <approvedSha7>
```

脚本顺序（不可交换）：

1. 校验批准 SHA = 候选 SHA，双色健康且 SHA 不同；
2. **状态备份**：在新镜像 blue 容器内用 `node:sqlite` 执行
   `VACUUM INTO` 一致性备份，复制到 `/opt/hermesclaw/backups/`
   （另存 `openclaw.json`）。这是 2026.11.2 前向迁移 SQLite schema 的唯一回滚依据；
3. 网关归属切换：blue=`true`、green=`false`；
4. 停旧 green 网关 → 用**旧镜像**重建 green（回滚网，网关关闭）；
5. 用**新镜像**重建 blue（网关开启）→ 等 health + 网关进程 + 插件 marker；
   - 网关 180s 未起来：**切流前**自动恢复状态备份 + 回滚 green 网关，脚本退出；
   - 插件 marker 300s 未出现：只告警（应用可服务），打印手动安装命令；
6. router-3000 三切流点 → blue(3002)：
   - `app_pool` primary/backup 互换；
   - 两个 `/api/*` 默认 `set $api_backend` 改为 3002（仅块内第一条，预览 if 不变）；
   - `nginx -t` 失败自动回滚配置且不 reload；
7. sidecar `ACTIVE_APP_HOST=app-blue`；
8. `active-color` / `deployed.json` 写入 `approvedBy` + SHA；
9. 公网全链路 + 预览头残留检查；
10. 打印 WhatsApp 扫码验收步骤。

## 四·五、生产投诉快速诊断（只读）

```bash
bash scripts/deploy/whatsapp-prod-diagnose.sh
```

一次性输出：活跃/候选 SHA、Node/OpenClaw/网关进程、插件 marker、
`ImChannelAccount` / `ImInboundMessage` / `ImUserBinding` / 自动化通知 JSON、
近 2 小时 WhatsApp 相关日志。脚本全程只读，不重启、不切流。

判读要点：
- 扫码成功但 `ImInboundMessage` 无 whatsapp 行 → 先查 `/bind` 绑定、会话订阅、账号多义；
- 自动化有目标但收不到 → 旧版本走不存在的 `openclaw channels send`，需部署 2026-11-12 修复；
- 项目开关为关 / 无 WhatsApp 绑定 → 先生成绑定码并 `/bind`。

## 五、Promote 后的 WhatsApp 扫码验收

1. 打开 `https://os.acadai.cn/settings/im-channels`。
2. 点 WhatsApp 卡片 → 出现二维码。
3. 手机 WhatsApp → **设置 → 已链接的设备 → 链接设备** → 扫码。
4. 页面显示「WhatsApp 已连接（+86…）」；卡片状态变为「已启用」。
5. 用另一台手机给该号发私聊 → 应收到助手回复；群里 @ 也应回复。
6. 点「断开连接」再重新扫码一次，验证解绑/重连闭环。

若扫码报 `runtime_missing`：
```bash
docker exec hermesclaw-app-blue sh -c \
  'NPM_CONFIG_REGISTRY=https://registry.npmmirror.com timeout 300 openclaw plugins install @openclaw/whatsapp@2026.11.2 && \
   touch /home/hermes/.openclaw/.whatsapp-plugin-ready'
# 然后重启容器让网关加载插件
docker restart hermesclaw-app-blue
```

## 六、回滚

### 6.1 切流前（promote 脚本已自动处理）

网关未起来 → 恢复状态备份 → green 旧镜像 + 网关开启 → 公网未切流。

### 6.2 切流后（人工）

```bash
# 1) 停新活跃 blue
docker stop -t 8 hermesclaw-app-blue
# 2) 恢复迁移前状态（用旧镜像的一次性容器写回共享卷）
docker run --rm -v docker_openclaw_state:/data \
  -v /opt/hermesclaw/backups:/backup:ro \
  --entrypoint sh ghcr.io/fenychin/hermesclaw-app:<oldSha7> \
  -c 'cp /backup/openclaw-pre-2026.11.2-<ts>.sqlite /data/state/openclaw.sqlite'
# 3) 网关归属切回 green
printf 'START_OPENCLAW_GATEWAY=true\n'  > /opt/hermesclaw/env/gateway-active.env
printf 'START_OPENCLAW_GATEWAY=false\n' > /opt/hermesclaw/env/gateway-standby.env
# 4) 重建 green(旧镜像，网关开) + blue(新镜像，网关关)
#    见脚本第 3/4 步的 compose 命令；IMAGE_TAG_GREEN=<oldSha7> IMAGE_TAG_BLUE=<newSha7>
# 5) 三切流点切回 green(3001)
cp /etc/nginx/conf.d/router-3000.conf.bak-<newSha7> /etc/nginx/conf.d/router-3000.conf
nginx -t && nginx -s reload
# 6) sidecar ACTIVE_APP_HOST=app-green；active-color 切回 green
```

## 七、已知风险与边界

1. **状态 schema 前向迁移**：2026.11.2 的 `schemaVersions={state:22, agent:27}` 会迁移
   `openclaw_state` SQLite；降级不保证兼容。**promote 前必须有备份**（脚本已强制）。
2. **插件安装依赖网络**：启动时从 npmmirror 安装 `@openclaw/whatsapp@2026.11.2`；
   失败不阻塞应用，但扫码会显示 `runtime_missing`，按 §五 手动补装。
3. **WhatsApp 个人号 ToS/封号风险**：违反 Meta 服务条款，建议专号专用；对外客服
   走 Cloud API 连接器（`/brain/connectors`）。
4. **单写者约束**：两色共享 `openclaw_state` 卷，任一时刻只能有一个网关进程；
   `START_OPENCLAW_GATEWAY` 门禁必须严格保持（候选 false / 活跃 true）。
5. **代理约束**：网关出站需 `HTTPS_PROXY`，且 `NO_PROXY` 不得命中
   `mmg.whatsapp.net`；否则扫码拿不到可用二维码。
6. **单部署一个个人号**：跨工作区重复绑定由服务端 409 硬拦截。

## 八、§13.5 检查清单映射

| §13.5 条目 | 本手册落实 |
|---|---|
| 已阅读第十三章 | 本手册按 §13.2/13.3/13.5/13.7.2/13.12 编写 |
| 不使用 CI/GitHub Actions 生产构建 | 服务器本地四件套构建（§13.12.4）；候选脚本只部署已构建镜像 |
| 磁盘 ≥10G | 候选脚本前置硬检查 |
| 无事故恢复循环 | 候选脚本告警 + 人工清点 |
| 构建前台可观测 | 本轮零编译（ACR/GHCR），无构建窗口 |
| 活跃色与 upstream 一致 | 脚本读取 `active-color` 并断言 green |
| 候选只绑 loopback | 脚本端口审计 |
| 候选 health / version | 脚本轮询 + 四点校验 |
| 公网预览头 | 脚本双头校验 |
| 管理员逐 SHA 批准 | promote 脚本强制 `CONFIRM_PROMOTE=yes` + `approvedBy` + SHA 一致 |
| sidecar 注入 ACTIVE_APP_HOST | promote 脚本重建三个 sidecar |
| 旧色保留回滚网 | green 用旧镜像重建，SHA 不同 |
| 数据库迁移 additive only | 应用 Prisma migrate 不变；网关 state 迁移需备份（脚本强制） |
| compose 配置同步 | 生产生效路径 `/opt/hermesclaw/repo/docker/*.yml`（§13.6） |
