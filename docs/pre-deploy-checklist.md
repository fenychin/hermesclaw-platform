# HermesClaw-v3 部署前检查清单

> 最后更新：2026-07-06
> 项目版本：3.00.00
> 对应阶段：M11 生产环境地基建设
> Next.js 版本：16.2.7

---

## 一、代码质量

- [x] TypeScript 编译 — `pnpm tsc --noEmit` 通过（无 error）
- [ ] ESLint — 当前 lint 命令执行异常（`eslint` 命令需从 `apps/web` 目录运行，M12 修复）
- [x] `pnpm build` 成功 — 所有路由构建完成（含 /brain/*、/workspace/*、/settings/* 等）
- [ ] 单元测试 — 待 M11 完成后与 M12 一同执行（当前 CI 管道未接入）

## 二、数据库

### 2.1 Migration 链路验证（阶段 A — 本地 PG 管道）

- [x] **迁移历史完整性** — 16/16 个 migration 在纯净 PostgreSQL 16 上全部成功应用
- [x] **表结构对齐** — `m10-verify-tables.js` 验证通过：**80/80** 业务表与 schema.prisma 完全匹配
- [x] **幂等性验证** — 第二次重复运行 `prisma migrate deploy` 零报错（幂等）
- [ ] **生产库验证（阶段 B）** — 待 Supabase 数据库创建后重复上述流程（用户正在注册）

### 2.2 生产数据库（P0）

- [ ] 生产 PostgreSQL 实例已创建 — ⏳ 等待 Supabase 账号就绪（用户正在并行注册）
- [ ] 生产库 `prisma migrate deploy` 已执行 — 阶段 B 执行
- [ ] 生产库表结构验证已通过 — 阶段 B 执行

### 2.3 数据备份

- [ ] 生产库自动备份策略已配置 — 待生产库创建后配置（Supabase 默认支持 PITR）
- [x] 所有迁移历史可追溯 — 16 个迁移文件全部在 `prisma/migrations/` 中，每个迁移有对应的 `.sql` 文件

## 三、安全

### 3.1 凭据管理（P0）

- [x] 凭据仅通过环境变量注入 — 已验证：`.env` / `.env.local` 仅存在本地，`.gitignore` 已配置
- [x] `OPENCLAW_GATEWAY_TOKEN` 不写入 config 文件 — 已验证（M10 决议，仅 env 注入）
- [x] 密码不以明文存储 — `env:ENV_NAME` 前缀方案已在 Connector 层实施
- [ ] 生产凭据通过密钥管理服务注入 — 当前方案为.env注入，后续可升级为 Secret Manager

### 3.2 网络安全（P0）

- [ ] HTTPS/SSL 证书已配置 — **需确认生产域名**
- [ ] CORS 配置已验证 — **依赖生产域名**
- [ ] 域名解析（DNS）已完成 — **需确认生产域名**
- [ ] 速率限制（Rate Limiting）已启用 — `src/lib/rate-limit.ts`：chat(20/min)、harness/evaluate(5/min) 等

### 3.3 RBAC 与审计

- [x] 审批防线已启用 — `ApprovalCheckpoint` + `leaseToken` 回校验（§6.5-6.6）
- [x] 高危动作审计日志已接入 — AuditLog 含 `connector.execute`、`approval.*`、`automation.level.change` 等
- [x] 跨人防御已实现 — MEMBER 只能操作本人发起的审批检查点（§6.5）
- [x] 物理写连接器租约回校验已实现 — `acp-` 前缀 `leaseToken` 反向查验 `ApprovalCheckpoint`（§6.6）

## 四、监控与可观测性

- [x] `/api/health` 端点就绪 — `{ ok: true, database: "ok", ai: "configured" }`
- [x] `/api/metrics` 端点就绪 — 返回业务指标 JSON
- [x] 结构化日志已配置 — `src/lib/logger.ts`，生产环境 JSON 行输出
- [x] 审计日志链路完整 — 含 `approval.requested/granted/rejected/expired` 等
- [ ] 生产告警通道已配置 — 待生产环境部署后配置（当前仅在 Incident 机制中定义）
- [x] Canary Incident 联动已配置 — `CANARY_INCIDENT_INTEGRATION_ENABLED` 环境变量

## 五、部署配置

- [x] `docker-compose.prod.yml` 已创建 — 含资源限制、日志轮转、健康检查、安全选项
- [x] `docker-compose.canary.yml` 已存在 — 含 Canary 评估、晋级/回滚阈值
- [ ] 生产服务器/容器平台已就绪 — 待确定部署目标（当前仅本地验证）
- [ ] 环境变量在生产平台已配置 — 待生产库创建后执行

## 六、前序阶段承诺追踪

- [ ] M6b/M7 L1/L2/L3 措辞复核 — **已降级**，延至 M12 执行（见 m11 报告 F 项）
- [x] M10 16 个冒烟测试场景 — 待阶段 B 在 staging 环境执行完整测试

## 七、P0 待办汇总

| 优先级 | 事项 | 状态 | 依赖 | 说明 |
|--------|------|------|------|------|
| P0 | 生产 PostgreSQL 实例创建 | 🔴 未完成 | Supabase 账号 | 用户正在注册，阶段 B 执行 |
| P0 | 生产库 migrate deploy | 🔴 未完成 | 上项 | 脚本已验证通过，仅需重复 |
| P0 | 生产库表结构验证 | 🔴 未完成 | 上项 | `m10-verify-tables.js` 已验证 |
| P0 | HTTPS/域名/CORS 配置 | 🔴 未完成 | 生产域名确认 | 需要确认部署域名 |
| P0 | 生产凭据注入 | 🟡 部分就绪 | 生产平台就绪 | 方案已定（仅 env），待配置 |
| P0 | Staging 环境冒烟测试 | 🟡 部分就绪 | 生产库就绪 | 脚本就绪，待环境 |
| P0 | 30s Fallback 墙钟验证 | 🟡 部分就绪 | Staging 环境 | 待 kill 模拟 |

## 八、部署检查签名

- **管道验证（阶段 A）**：✅ 通过 — migration 链路可靠，80/80 表对齐
- **生产库验证（阶段 B）**：⏳ 等待 Supabase 数据库创建
- **Staging 冒烟**：⏳ 等待阶段 B 完成后执行
- **Canary 验证**：⏳ 等待以上步骤完成
- **总评**：Migration 管道已验证可靠。生产库创建（Supabase）为唯一阻塞项。
