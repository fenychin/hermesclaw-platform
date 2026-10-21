# ORRIX OS 安全模型

> 原则：**最小权限、默认拒绝、全程留痕、供应链可验证**。

## 1. 租户与数据隔离

- 所有业务表带 `workspaceId`；行业包表同样强制 `workspaceId`（`check:pack-boundary` + manifest schema 校验）。
- 包数据位于独立 PostgreSQL schema（`pack_<id>`），包独立 Prisma Client，**禁止外键指向 public（底座）表**。
- API 路由统一经 `withRBAC` + `WorkspaceContext`；跨租户访问 fail-closed。
- 包 operation 调用强制注入宿主 `workspaceId`（客户端请求体不可覆盖）。

## 2. 认证与授权

| 层 | 机制 |
|---|---|
| 会话 | Auth.js + `AUTH_SECRET`；middleware 统一会话门禁（系统路由白名单） |
| RBAC | OWNER > ADMIN > MEMBER > VIEWER；写操作至少 MEMBER，包/网关管理 ADMIN |
| 审批 | ApprovalCheckpoint + 自动化等级（L3 需确认、L4 硬拒） |
| 自助注册 | 可配置关闭；邀请/等待名单流程有独立治理 |

## 3. 审计与不可抵赖

- `AuditLog`：治理动作（安装/审批/策略/提案/回滚）必须写入，含 actor/traceId/contextSnapshot；
- `AgentLog` / `ExecutionEvent` / `ActionResult`（Receipt）：执行链路留痕；
- 幂等/outbox：`IdempotencyKey` 防重放，`OperationOutbox` 保证事件与业务原子；
- 日志中禁止输出密钥/凭据；敏感字段通过 Secret 管理引用（`apiKeyRef`）。

## 4. 插件供应链安全

| 控制 | 实现 |
|---|---|
| 清单完整性 | `manifest.yaml` SHA-256 + Ed25519 detached 签名（`manifest.sig.json`） |
| 信任源 | `industry-packs/trusted-keys.json` / `ORRIX_PACK_TRUSTED_KEYS_JSON` / DB `PackSigningKey` |
| 安装模式 | `ORRIX_PACK_SIGNATURE_MODE=off|warn|require`（生产 `require`） |
| 代码边界 | 包 src 禁止 import 底座内部实现；`check:pack-boundary` |
| 运行隔离 | 包通过 `PackRuntimeContext` 访问宿主能力；第三方可执行代码（Phase 2）走子进程沙箱 |
| 安装幂等 | `Idempotency-Key` + `IdempotencyKey` 表，防重复安装/重复审计 |

密钥管理约定：

- 签名私钥绝不入库、不入仓库（`.keys/` gitignore），由部署方 KMS/Secret Manager 持有；
- 公钥轮换：新增 `PackSigningKey` 记录（active），旧 key 置 retired；历史签名仍可验；
- 基线仓库的 `orrix-dev-2026` 为开发/演示密钥，**生产必须替换**。

## 5. 运行环境安全

- 生产关闭 `OPENCLAW_USE_MOCK`；Provider 密钥仅经环境变量/Secret 注入；
- 数据库账号最小权限（DDL 仅迁移机/安装期账号）；
- 反向代理启用 TLS、限流；SSE 端点关闭缓冲；
- 依赖升级与漏洞扫描纳入 CI（`pnpm audit` / 镜像扫描）。

## 6. 安全事件响应

1. **隔离**：吊销会话/API Key、暂停包（deactivate）或停用 Provider；
2. **取证**：导出相关 AuditLog/AgentLog/ExecutionEvent（保留原始 traceId）；
3. **回滚**：包回滚或应用版本回滚（迁移不做 down，向前兼容）；
4. **复盘**：更新治理规则/自动化等级/门禁，必要时轮换签名公钥与 Provider 密钥。
