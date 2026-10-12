# P10-3/10-4 蓝绿部署与放量检查单（Runbook）

> 依据：`docs/content-factory/02-prompt-pack.md` §13 Prompt 10 条目 10-3/10-4；治理规则全文见 `AGENTS.md` 第十三章（最高级部署红线 Hard Constraint）。
> 适用：Orrix Content Factory P10-1 新首页（含 P10-2 退役 PR）上生产 `os.acadai.cn` 的蓝绿发布与放量。
> 铁律：**先阅读，后行动**；禁止凭记忆/旧脚本/经验直接部署；确认候选色健康后立即 promote，全程保持公网可用，禁止停机替换。

## 1. 部署前检查清单（AGENTS.md §13.5，逐条必核）

- [ ] 已通读 `AGENTS.md` 第十三章与 `docs/blue-green-deploy-design.md`；
- [ ] **不使用 CI/GitHub Actions 构建镜像**（额度不可用），镜像在服务器本地构建（worktree + 停 sidecar）；
- [ ] 已确认当前活跃色（`cat /opt/hermesclaw/active-color`）与 Nginx upstream 一致；
- [ ] 目标色容器 `ports` 只绑对应 loopback 端口（green=3001 / blue=3002），**未绑 `0.0.0.0:3000`**；`router-3000.conf` 监听 `0.0.0.0:3000`；
- [ ] 目标色 `/api/health` = healthy；
- [ ] `127.0.0.1:3000` 与目标色 loopback 端口均返回目标 SHA；
- [ ] 公网 `https://os.acadai.cn/api/version` 返回目标 SHA（经 129 反代全链路验证）；
- [ ] sidecar 已 recreate 并注入 `ACTIVE_APP_HOST`；
- [ ] 旧色容器仅在确认新色公网承接后 stop，且保留回滚安全网（不立即删除）；
- [ ] 数据库迁移 additive only（只加不删），禁止 migrate down；
- [ ] 本地与服务器 `/opt/hermesclaw/repo` 的 compose 配置已同步，无版本漂移。

## 2. 标准升级流程（AGENTS.md §13.3，禁止跳过 promote 前置校验）

1. **构建候选镜像**（服务器内存 8G 硬约束）：
   - 镜像必须在服务器本地构建；**禁止依赖 CI 构建**；
   - 构建前停非核心 sidecar（cron / research / vision-ocr / browser-vnc）释放内存；**先停活跃色再腾内存，构建完恢复**（P10 prompt 要求）；`NODE_OPTIONS=--max-old-space-size=2048` 已内置，严禁活跃实例 + sidecar 全跑时并发构建；
   - `pnpm build --concurrency=1`（服务器 OOM 教训，串行构建）；
   - `git worktree add --detach /opt/hermesclaw/repo-<tag> <SHA>` 独立目录构建，不污染服务器工作区。
2. **准备候选色**（旧服务全程不动）：目标色 = 非活跃色；`docker compose -p docker -f prod.yml -f bluegreen.yml up -d app-<目标色>`；用 stop-then-up 模式（`docker stop -t 5` + rm + up），**禁止 `--force-recreate`**（v0.7 事故：10m 优雅停机等待 → 公网 502）。
3. **健康检查**：轮询目标色 `/api/health` 至 healthy；`docker exec` 冒烟 `/api/version` = 目标 SHA；冒烟目标色 loopback 端口（green=3001 / blue=3002）返回目标 SHA。
4. **promote（切流，router-3000 三切流点全改，§13.8 三个 location 均带 preview 判断）**：
   - `router-3000.conf`：① `upstream app_pool` primary 切目标色端口；② `/api/notification-channels` 硬编码端口；③ `/api/schedules` 硬编码端口——三处一起改，sed 后 `nginx -t` 校验，失败即中止；`nginx -s reload`；
   - `hermesclaw-upstream.conf` 的 HERMESCLAW_ACTIVE_PORT 块同步切（3002 场景直接 sed，switch-upstream.sh 白名单不覆盖）；
   - recreate sidecar（cron / research-service / vision-ocr-service）注入 `ACTIVE_APP_HOST` 指向新活跃色；
   - 写 `/opt/hermesclaw/active-color` + `/opt/hermesclaw/deployed.json`；
   - 公网全链路验证：`/api/version` = 目标 SHA、`/api/schedules/templates` 数量/分组正确、`/api/notification-channels` 渠道状态正常。
5. **保留回滚安全网**：旧色容器不立即停止（双实例并存约 5G ≤ 8G）；确认新色公网承接稳定后再决定停旧色。

**三切流点铁律**（§13.1/13.2）：漏切任一处 = 该 API 仍走旧色（2026-08-26 事故：promote 只切 app_pool，/api/schedules 仍返旧版 8 张模板）。

## 3. 公网候选预览验收（AGENTS.md §13.8）

1. **分流机制**：`router-3000.conf` 三个 location 全带 `X-Hermes-Preview` 判断；`if` 块内禁止直接写 proxy_pass URL，必须先 `set $app_backend` 再 `proxy_pass http://$app_backend;`；改配置后 `nginx -t` → `nginx -s reload` → 双头验证。
2. **前置**：129 宝塔 server 块保留 `underscores_in_headers on;`（配置被重建后需重新放行）。
3. **双头对照（SHA 不同才证明分流生效）**：

   ```bash
   curl -sk https://os.acadai.cn/api/version                                # 活跃色 → 旧 SHA
   curl -sk -H "X-Hermes-Preview: blue" https://os.acadai.cn/api/version    # 候选色 → 新 SHA
   ```

4. **管理员浏览器验收（ModHeader）**：加 `X-Hermes-Preview: <候选色>` 全程走候选色；**验收完直接删除/停用条目，禁止"改回 green/blue"**（2026-09-15 事故：残留预览头把会话钉死在已退役旧色）。

5. **内容工厂特化验收清单（promote 前必过，叠加 §13.7 通用清单）**：
   - [ ] 通用项：登录、`/workspace/chat` 流式回复、动感浏览器(VNC)、`/settings/runtime`、`/settings/channels`、`/settings/schedules`、AuditLog traceId 全链一致；
   - [ ] `/growth` 渲染新首页 Command Bar（意图输入 + 任务 chips + Campaign/Product/比例/locale pills）；
   - [ ] admin 发起一次真实分镜任务：Job 状态推进 → SUCCEEDED → `/growth/generation-jobs` 可见；
   - [ ] `/growth/library` 爆款库、`/growth/insights`、`/growth/projects`、`/growth/monitor`、`/growth/assets` 正常渲染；
   - [ ] 退役 PR 已合入时：确认 `?facade=legacy` 不再分流（恒渲染新首页，属预期）；
   - [ ] 候选色容器日志无异常堆栈。

## 4. promote 批准门禁（AGENTS.md §13.7，违反即 P0 治理事故）

1. **单一候选色原则**：新版本只能部署在唯一候选色（当前非活跃色）；严禁双色同版本；候选色 = 新版本，活跃色 = 上一稳定版本，**两色必须不同 SHA**。
2. **管理员批准门禁**：候选色健康上线后，必须先由管理员在候选色实例完整验收（§3 清单），**通过后显式批准**，才允许 promote；严禁批准前把新版本流量一次性暴露给全部普通用户。
3. **验收前置检查（promote 前必核）**：
   - [ ] 候选色 `/api/version` 返回目标 SHA；
   - [ ] 候选色 `/api/health` = healthy；
   - [ ] 管理员已在候选色完成一次真实功能验收（含 §3 内容工厂特化项）；
   - [ ] 活跃色仍为上一稳定版本且未 stop/未删除（回滚安全网）；
   - [ ] 候选色与活跃色 SHA 不同；
   - [ ] 已获得管理员显式批准记录（写入 p10-report）。
4. **promote 后追加检查**（2026-09-15 事故加固）：确认管理员浏览器无预览头残留（查 `/var/log/nginx/router3000_access.log` 最近 `preview=[green|blue]` 条目）。

## 5. 放量纪律（P10-4）

1. **admin 全量验收通过后才放量普通用户**：promote 前普通用户始终走活跃色（不带头），天然隔离；promote 后即全量，故 promote 门禁 = 放量门禁，§4 六项前置缺一不可。
2. **验收完关闭/改回 preview 头**：ModHeader 条目直接删除/停用（禁止"改回某色"），并核对 router3000_access.log 无 `preview=` 残留。
3. **放量后观察**：关注 `/api/version`、E2E 关键页人工抽查、错误日志；异常即走 §6 回滚。

## 6. 事故红线速查（严禁重演）

| 红线 | 来源 | 后果案例 |
|---|---|---|
| 容器绑 `0.0.0.0:3000` | §13.2 红线 1 | 2026-08-25 公网 502 |
| promote 漏切三切流点任一 | §13.2 红线 2 | 2026-08-26 /api/schedules 走旧色 |
| 未确认目标色 healthy 即 promote | §13.2 红线 3 | — |
| 活跃实例 + sidecar 全跑时并发构建 | §13.3 | 2026-08-26 内存爆 → 502 |
| `--force-recreate` 候选色 | §13.3 | v0.7：10m 停机等待 → 502 |
| 双色同版本部署 | §13.7 | 回滚安全网全失 |
| 管理员未批准即全量切流 | §13.7 | P0 治理事故 |
| 预览头残留（"改回某色"） | §13.8 | 2026-09-15 会话钉死旧色 |

**回滚**：应用层 = 单 PR `git revert`（退役 PR）；部署层 = 旧色容器仍在时把三切流点切回旧色 + nginx reload；"疑似被钉某色"先查 router3000_access.log 的 preview 字段。

## 7. 记录栏（执行时填写，汇入 p10-report）

| 项 | 记录 |
|---|---|
| 目标 SHA / 构建方式 | |
| 候选色 / loopback 端口 | |
| §3 验收完成时间与执行人 | |
| 管理员 promote 批准记录 | |
| promote 完成时间 / 三切流点确认 | |
| 预览头清理确认（log 核对） | |
| 放量观察结论 | |
