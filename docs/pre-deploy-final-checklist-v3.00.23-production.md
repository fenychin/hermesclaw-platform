# HermesClaw-v3 生产部署最终检查清单

> 版本：v1.0（2026-09-05）
> 发布对象：`v3.00.23-production` @ `464e0393`（V3.00.23.00-Beta，548 文件变更）
> 上一稳定基线（活跃色，回滚安全网）：V3.00.22.02-Beta @ `c0f74202`
> 执行规则：**本清单与 AGENTS.md 第十三章配套使用**。任何部署意图必须先完整阅读 AGENTS.md §13 并逐条核对 §13.5；违反视为 P0 治理事故。
> 关联文档：AGENTS.md §13 | [docs/blue-green-deploy-design.md](blue-green-deploy-design.md) | [docs/pre-deploy-healthcheck-2026-09-04.md](pre-deploy-healthcheck-2026-09-04.md) | [docs/sms-wechat-auth-deployment-guide.md](sms-wechat-auth-deployment-guide.md)

***

## 一、发布物核对（版本与范围）

- [ ] GitHub tag `v3.00.23-production` 指向 `464e0393`（`git rev-parse v3.00.23-production^{commit}` 核对）

- [ ] 分支 `V3.00.23.00-Beta` 与 origin 同步（`git log origin/V3.00.23.00-Beta..HEAD` 为空）

- [ ] 本地工作区干净：无未提交改动、无 stash（`git status --short` / `git stash list`）

- [ ] 服务器 `/opt/hermesclaw/repo` 工作区已同步到 `464e0393`（若有本地热修复须先评估是否纳入）

- [ ] 候选色（非活跃色）与活跃色 **SHA 不同**（禁止双色同版本，§13.7）

## 二、代码质量门禁（本地已验证，部署前复核）

> 完整证据见 pre-deploy-healthcheck-2026-09-04.md，本次提交包含全部修复。

- [ ] `pnpm typecheck`（turbo 5 任务）0 error

- [ ] `next build` 生产构建 exit 0

- [ ] 品牌泄漏扫描通过（`node scripts/pre-commit-check.mjs` 内置 brand-leak-check）

- [ ] `pnpm audit --prod`：**0 high**（uuid moderate / body-parser low 为不可达遗留，见体检报告 §四-C）

- [ ] feishu/wecom/telegram 适配器严格验签单测通过（P0-1 fail-closed 已修）

## 三、数据库 / 迁移（§13.5：additive only，禁止 migrate down）

本版本新增 **4 个 migration**，全部 additive only：

| Migration                                              | 内容                                                        | 性质    |
| ------------------------------------------------------ | --------------------------------------------------------- | ----- |
| `20260904000000_sms_wechat_login`                      | VerificationCode / WechatLoginState 表 + User 微信绑定列 + 唯一索引 | 建表/加列 |
| `20260904000000_retire_default_workspace`              | 47 张表 workspaceId 列 **DROP DEFAULT**（DB 层 fail-closed）    | 改默认值  |
| `20260905000000_workflow_run_agent_status_started_idx` | WorkflowRun 复合索引                                          | 建索引   |
| `20260905120000_model_usage_record_governance_refs`    | ModelUsageRecord + campaignId/bindingId（可空）               | 加列+索引 |

- [ ] 服务器 `/opt/hermesclaw/repo/prisma/migrations` 与本地一致（4 个新迁移已同步，无缺失）

- [ ] 服务器 repo migrations 目录与生产 DB `_prisma_migrations` **记录一致**（无 checksum 漂移/缺失已应用迁移；若有先修复再 deploy）

- [ ] 生产库执行 `prisma migrate deploy`（先于候选色启动/切流）

- [ ] 迁移后核对：`VerificationCode` / `WechatLoginState` 表存在；`User.wechatUnionId` / `wechatOpenId` 列存在；47 表 workspaceId 无默认值；两个新索引存在

- [ ] **不执行** `migrate down` / reset / 任何删除性操作

- [ ] 数据备份可用（pg\_dump 或平台 PITR）作为迁移前兜底

## 四、服务器镜像构建（内存 8G 硬红线，2026-08-26 事故）

- [ ] **不使用 CI/GitHub Actions 构建镜像**（额度不可用），必须在服务器本地构建

- [ ] 构建前停非核心 sidecar（cron / research / vision-ocr / browser-vnc）释放内存

- [ ] 使用独立目录构建：`git worktree add --detach /opt/hermesclaw/repo-<tag> 464e0393`（避免污染带热修复的服务器工作区）

- [ ] 构建期间活跃实例正常运行（stop-then-up，严禁并发 build 导致 OOM）

- [ ] 构建完成后**恢复被停 sidecar**

## 五、候选色部署（§13.2 / §13.3，旧色全程不动）

- [ ] 当前活跃色已确认：`cat /opt/hermesclaw/active-color`，与 Nginx upstream primary 一致

- [ ] 目标色 = 非活跃色（blue=3002 / green=3001）

- [ ] 候选色容器 `ports` 只绑对应 loopback（blue=`127.0.0.1:3002:3000` / green=`127.0.0.1:3001:3000`），**未绑 0.0.0.0:3000**

- [ ] 用 stop-then-up 模式（`docker stop -t 5` + rm + up）启动候选色，**不用** `--force-recreate`

- [ ] 候选色 `/api/health` = healthy

- [ ] 候选色 loopback 冒烟：`curl http://127.0.0.1:<目标端口>/api/version` 返回 `464e0393`

## 六、管理员验收门禁（§13.7，候选色 → 普通用户前必核）

- [ ] 管理员账号在候选色完成一次真实功能验收：
  - 登录（账号密码 / 既有会话延续正常，微信绑定卡页面入口关闭态符合预期）

  - 核心操作抽查（对话、搜索/深度研究、自动化、邀约治理账户列表）

  - 无异常错误日志（容器日志扫 5xx / prisma error / unhandled rejection）

- [ ] 验收通过后取得管理员**显式批准记录**（候选色入口验证 + 确认），再执行 promote

- [ ] 活跃色仍为 `c0f74202` 且作为回滚安全网运行（未 stop、未删除）

## 七、promote（切流，router-3000 三切流点 + sidecar，§13.3）

- [ ] **`router-3000.conf`** **三切流点全部切到候选色端口**（漏切任一处 = 该 API 走旧色，2026-08-26 事故）：
  - ① `upstream app_pool` primary → 候选色端口

  - ② `/api/notification-channels` 硬编码 proxy\_pass → 候选色端口

  - ③ `/api/schedules` 硬编码 proxy\_pass → 候选色端口

- [ ] `nginx -t` 校验通过后才 reload（失败即中止）

- [ ] `hermesclaw-upstream.conf` 的 `HERMESCLAW_ACTIVE_PORT` 块同步切到候选色端口（3002 场景直接 sed，switch-upstream.sh 白名单不覆盖）

- [ ] sidecar（cron / research-service / vision-ocr-service）`--force-recreate` 注入 `ACTIVE_APP_HOST` 指向新活跃色

- [ ] 写 `/opt/hermesclaw/active-color` 与 `/opt/hermesclaw/deployed.json`（记录版本/SHA/时间）

## 八、公网全链路验证（经 129 反代）

- [ ] `https://os.acadai.cn/api/version` 返回 `464e0393`

- [ ] `https://os.acadai.cn/api/health` healthy

- [ ] `/api/schedules/templates` 数量/分组正确（验证硬编码切流点 ②生效）

- [ ] `/api/notification-channels` 渠道状态正常（验证切流点 ③生效）

- [ ] 登录页正常渲染（新短信/微信 Tab 显示「邀请测试中」关闭态文案）

- [ ] Google OAuth 登录全链路正常（含邀约制：新邮箱未邀约被拒 / 已邀约账户可入，见体检报告 §二待人工确认 #1）

- [ ] 首页/对话/自动化等核心路由 200，无白屏/console 错误

- [ ] 生产限流已生效（Upstash 或确认单实例可接受，见体检报告 §二 #2）

## 九、新增认证功能生产安全核验（部署专项）

> 本版本短信/微信**登录入口默认关闭**（前端 Tab 显示邀请测试中）。核验以下项确保生产 fail-closed 门禁生效：

- [ ] 生产 env **无** `WECHAT_PROVIDER=mock`、无 `SMS_PROVIDER=mock`（缺省即 mock 关闭态，代码级 fail-closed 双保险）

- [ ] 微信 mock-confirm 接口在生产不可用（`NODE_ENV=production` 一律非 mock，代码已门禁）

- [ ] 阿里云短信真实通道 `sendViaAliyun` **未实现为占位 fail-closed**（当前预期：配置 aliyun 会显式报错而非静默放行）——确认本次不启用短信真实通道

- [ ] 登录页不暴露个人注册路径（仅邀约制 + 邀请测试文案）

- [ ] `TURNSTILE_SECRET_KEY` / `AUTH_SECRET`（≥32 字符）等既有安全 env 未因重构丢失

## 十、回滚安全网与回滚预案

- [ ] 旧色容器保留运行（不立即 stop/删除），作为回滚安全网

- [ ] 回滚预案已就绪：若新色公网承接异常 → router-3000 三切流点切回旧色端口 + `hermesclaw-upstream.conf` 回切 + sidecar recreate + 恢复 active-color/deployed.json（与 §13.4 事故教训一致，**不**重绑 0.0.0.0:3000）

- [ ] 确认新色稳定承接 **24h 观察期后**再决定停旧色（观察窗口内双实例内存 ≈5G ≤ 8G）

## 十一、部署收尾

- [ ] 服务器 repo compose/迁移/配置与本地无漂移（§13.6：`docker compose config` 验证合并结果）

- [ ] 部署结果（SHA、切流时间、验证人）回写本清单与 deployed.json

- [ ] 验证 24h 稳定后，更新 [docs/pre-deploy-checklist.md](pre-deploy-checklist.md) 与体检报告状态（如有历史遗留项）

- [ ] 新问题按根因诊断 → 修复 → 回归测试流程记录，不留 stash、不带半提交收工

***

## 部署签名区

| 阶段           | 结果 | 执行人    | 时间     |
| ------------ | -- | ------ | ------ |
| 发布物核对        | ☐  | <br /> | <br /> |
| 代码质量门禁       | ☐  | <br /> | <br /> |
| 数据库迁移        | ☐  | <br /> | <br /> |
| 候选色构建/部署     | ☐  | <br /> | <br /> |
| 管理员验收（§13.7） | ☐  | <br /> | <br /> |
| promote 切流   | ☐  | <br /> | <br /> |
| 公网全链路验证      | ☐  | <br /> | <br /> |
| 回滚安全网确认      | ☐  | <br /> | <br /> |
| 部署收尾         | ☐  | <br /> | <br /> |

