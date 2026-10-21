# ORRIX OS 运行手册（Operations Runbook）

## 1. 健康检查

| 端点 | 用途 | 期望 |
|---|---|---|
| `GET /api/health` | 进程/DB 基础健康 | 200 |
| `POST /api/llm-gateway/health` | Provider 探测并回写 | 各 Provider `healthy/down` |
| `GET /api/llm-gateway/providers` | 端点列表 + 环境可用性 | 至少一个 `envAvailable=true` |
| `GET /api/industry-packs` | 已安装包列表 | 与部署清单一致 |

建议外部监控：`/api/health` 30s、Gateway 健康 5min、包运行时 e2e 每日一次。

## 2. 关键监控指标

- **执行**：WorkflowRun/StepRun 失败率、ExecutionEvent 延迟、ActionReceipt 缺失率。
- **治理**：审批积压数、AuditLog 写入失败、自动化等级越权拒绝数。
- **包运行时**：operation 调用量/错误率（审计 `pack.runtime.invoke`）、包 DB 连接数、provisioner 失败。
- **LLM**：Gateway 回退率（`fallbackUsed=true`）、各 Provider 健康、token 用量（`ModelUsageRecord`）。
- **可靠性**：`OperationOutbox` 积压、`DeadLetterJob.status=open` 数量、`IdempotencyKey` 过期清理。

## 3. 常见故障处置

### 3.1 包安装失败

1. 查看安装记录 `IndustryPackInstallation.errorMessage` 与 AuditLog `pack.install.*`；
2. 验签失败（`ORRIX_PACK_SIGNATURE_MODE=require`）→ 检查 `manifest.sig.json` 与信任公钥（keyId 是否登记、算法 ed25519）；
3. 建表失败 → 检查 `ORRIX_PACK_SCHEMA_PROVISION=1`、DDL 幂等性、PG 权限；
4. 依赖/版本不兼容 → 核对 manifest `compatibleOsVersion` 与当前 `OS_API_VERSION`。

### 3.2 包 operation 报错

- `pack.not.installed`：workspace 未安装或状态非 installed/paused；
- `pack.operation.unknown`：manifest `operations[]` 未声明或 runtime 未导出；
- `pack.not.installed` 且 runtime 加载失败：检查 `dist/runtime.mjs` 是否存在（生产应预先 `packs:build`）。

### 3.3 LLM 全部失败

1. `POST /api/llm-gateway/health` 查看 Provider 状态；
2. 检查对应 `*_API_KEY`、`ModelProviderConfig` 端点/baseUrl；
3. Gateway 自动回退后仍失败 → 查 `llm.gateway.complete` 审计与 provider 错误日志。

### 3.4 死信与幂等

- `DeadLetterJob`（open）：按 `kind` 重放或标记 `resolvedAt/resolvedBy`；
- `IdempotencyKey`：异常中断会留下 `in_progress`，TTL 24h 后可由维护任务清理；
  客户端重试同一 key 若报 `in_progress` 应等待或查询首次结果。

### 3.5 迁移状态

```bash
pnpm -F @hermesclaw/web exec prisma migrate status   # 必须 up to date
```

基线 `0001_orrix_os_init` 之外新增迁移必须走 `0002+`；禁止修改已应用迁移的 checksum。

## 4. 回滚

| 对象 | 方式 |
|---|---|
| 行业包 | `POST /api/industry-packs/<packId>/rollback`（保留 previousVersion 快照） |
| 应用版本 | 容器/PM2 回滚到上一构建（迁移向前兼容，不做 down migration） |
| 配置 | `AutomationGate` / 审批策略支持回退；审计全程留痕 |
| LLM 路由 | 调整 `ModelProviderConfig.priority/enabled` 即热切换（无需重启） |

## 5. 审计与合规

- AuditLog 为治理真相源，保留策略见 SPEC §8（默认永久；按合规要求归档）。
- 运行日志（AgentLog/ExecutionEvent/Receipt）默认保留 180 天（SPEC 假设 A7，可调）。
- 所有高危操作（包安装/卸载、自动化等级变更、审批裁决）必须可追溯到 actor + traceId。

## 6. 日常检查清单

- [ ] `/api/health` 正常、DB 连接池无耗尽
- [ ] `prisma migrate status` up to date
- [ ] 已安装包签名状态与版本符合部署清单
- [ ] Gateway 至少一个 Provider healthy；回退率无异常升高
- [ ] `DeadLetterJob` open 数为 0 或有处置记录
- [ ] 备份任务成功（数据库 + 部署包 + trusted keys 公钥）
