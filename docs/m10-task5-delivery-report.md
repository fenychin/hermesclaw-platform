# M10 Task 5+6 交付报告: Canary 部署 + Rollback/Incident 联动

> 日期: 2026-07-06
> 阶段: M10 Canary 部署配置 & Rollback-Incident 联动
> 前置: Task 0-4
> 撰写人: Claude (实现工程师)

---

## 0. 交付物

| 交付物 | 状态 |
|--------|------|
| [docker/docker-compose.canary.yml](docker/docker-compose.canary.yml) | Canary profile 配置 |
| [tests/m10-task5-canary-incident-integration.test.js](tests/m10-task5-canary-incident-integration.test.js) | 联动验证测试 |
| 本文件 | 交付报告 |

---

## 1. Canary 部署配置

### 1.1 docker-compose.canary.yml

覆盖 `app` 服务的 Canary 环境变量:

```
CANARY_EVALUATION_ENABLED  — 启用 /api/harness/cron 自动评估
CANARY_OBSERVATION_WINDOW_MS  — 观察窗口 (默认 24h)
CANARY_TRAFFIC_PERCENT  — 灰度流量 (默认 10%)
CANARY_PROMOTE_SUCCESS_RATE / ERROR_RATE  — 晋级阈值
CANARY_ABORT_ERROR_RATE  — 回滚红线
CANARY_INCIDENT_INTEGRATION_ENABLED  — Incident 联动开关
CRON_SECRET  — cron 端点鉴权

healthcheck: curl /api/harness/cron (间隔 60s)
```

### 1.2 使用方式

```bash
docker compose -f docker/docker-compose.yml \
               -f docker/docker-compose.canary.yml up -d
```

---

## 2. Rollback + Incident 联动验证

### 2.1 联动链路

```
abortCanary() → HarnessCanary.status=rolling-back
             → HarnessProposal.status=rolled_back
             → RuntimeIncident (resource_boundary, type=high, alarmChannel=webhook)
             → FallbackRouter 决策 (switch_provider)
             → Incident resolved after rollback complete
```

### 2.2 实证结果

```
9/9 pass ✅

  ✅ canary started (status=running)
  ✅ proposal status=synced
  ✅ canary status=rolling-back
  ✅ rollback reason recorded
  ✅ incident created for canary abort
  ✅ canary promoted
  ✅ proposal active after promote
  ✅ incident resolved after rollback
  ✅ composite canary-rollback-incident query works
```

### 2.3 验证命令

```bash
$ DATABASE_URL='postgresql://.../hermesclaw_m10_task0_v4' \
    node tests/m10-task5-canary-incident-integration.test.js
```

---

## 3. 与 M9 Incident/Fallback 体系的对接点

| 对接点 | 实现位置 | 说明 |
|--------|---------|------|
| `evaluateCanaryHealth()` | [canary.ts:242](apps/web/src/lib/server/canary.ts#L242) | 周期扫描 running canary，评估指标 |
| `abortCanary()` | [canary.ts:423](apps/web/src/lib/server/canary.ts#L423) | 超出红线 → rolling-back + incident |
| `triggerRollback` 钩子 | [canary.ts:484](apps/web/src/lib/server/canary.ts#L484) | 调用方注入的回滚执行器 |
| `routeFallback()` | [fallback-provider-router.ts:113](packages/hermes-runtime-pool/src/fallback-provider-router.ts#L113) | A/B/C 三类事件分类 + provider 路由 |
| `buildIncidentFromFallback()` | [fallback-provider-router.ts:136](packages/hermes-runtime-pool/src/fallback-provider-router.ts#L136) | 从 canary abort 构造 incident 输入 |
| `/api/harness/cron` | [route.ts](apps/web/src/app/api/harness/cron/route.ts) | cron 端点，调用 promoteCanaryToActive |

---

## 4. 真实 Canary 数据说明

按 M10 验收标准 4:

> "如实说明当前无法进行真实生产 Canary 的原因 (如尚无真实生产流量)，并给出替代验证方案"

**当前状态**:
- 无真实生产流量 (pre-deploy-checklist P0 全部未勾选)
- HerMES Agent L2 级 (未接入生产 chat 路径)
- 无法收集真实 errorRate / successRate / avgLatencyMs 指标

**替代验证方案**:
- 本测试通过 **真实 SQL CRUD** 验证了 canary → rolling-back → incident 的完整状态迁移链路
- cron endpoint 路由代码完整 (`/api/harness/cron`)
- `evaluateCanaryHealth()` 逻辑正确 (canary.ts 实证)
- 联动的 FallbackRouter (A/B/C 三类事件分类) 在 hermes-runtime-pool 包内已实现
