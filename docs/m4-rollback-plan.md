# M4 Session 三表回滚方案

> 阶段：M4  
> 关联：docs/m0-session-migration-plan.md、docs/m4-current-usage-audit.md  
> 状态：已冻结（待 M4 完成后验证）

---

## 1. 回滚场景

以下场景将触发回滚决策：

| # | 场景 | 严重程度 | 触发条件 | 回滚策略 |
|---|------|---------|---------|---------|
| A | 双写期间发现新表字段设计有致命缺陷（如缺少必填字段、索引遗漏导致全表扫描） | 🔴 P0 | 任意一条生产数据因新表字段缺失导致无法写入或读取 | **全量回滚**（§3） |
| B | 回填脚本执行后发现字段映射语义偏差超过 5% | 🟡 P1 | 一致性校验脚本报告抽样不匹配率 > 5% | **读路径回退**（§4） + 修复后重新回填 |
| C | 双写期间新表写入性能显著低于旧表（P99 > 500ms） | 🟡 P1 | APM 告警或日志中检测到新表写入超时 | **写路径暂挂**（§5） |
| D | 新读路径查询返回错误数据（如 workspaceId 为空、status 字段值不合法） | 🔴 P0 | API 返回错误或前端渲染异常 | **读路径立即回退**（§4） |
| E | 新三表关系导致关联查询性能断崖式下跌（如 WorkflowSession JOIN 慢 10x） | 🟠 P2 | 前端页面加载时间明显增加 | **诊断后修复**（不紧急回滚，先加索引/优化查询） |

---

## 2. 回滚前置条件

在执行任何回滚操作前，必须完成以下检查：

- [ ] **确认问题范围**：仅影响新表？还是旧表数据已被破坏？
- [ ] **回填日志核查**：读取 `scripts/m4-verify-consistency.ts` 最新一次校验报告，确认偏差量
- [ ] **备份当前状态**：对三表执行 `pg_dump --table` 导出快照（或执行 `SELECT * INTO ..._backup FROM ...`）
- [ ] **通知相关方**：产品负责人、后端开发、DBA（如果有）
- [ ] **回滚脚本 dry-run**：先在不写库模式验证回滚 SQL 的正确性

---

## 3. 策略 A：全量回滚（P0 致命缺陷）

当新表设计存在致命缺陷时，完全回退到纯旧表模式。

### 3.1 步骤

```
1. 部署代码变更：移除所有新表读/写路径
   ├── 注释 session-migration-adapter.ts 中所有对三表的新调用
   ├── 恢复 orchestrator.ts → 纯 OrchestrationSession CRUD
   ├── 恢复 liveBrowserSession → 纯 LiveBrowserSession CRUD
   └── 移除 WorkflowRun.sessionId 的新写入路径

2. 验证旧路径功能正常
   ├── curl /api/orchestration/{sessionId} 返回正确数据
   ├── curl /api/browser/profiles/{id}/session 创建/停止正常
   └── 前端 runtime 页面无报错

3. 数据库操作（慎重）
   ├── DROP TABLE IF EXISTS "WorkflowSession" CASCADE;
   ├── DROP TABLE IF EXISTS "OpenClawDeliverySession" CASCADE;
   ├── DROP TABLE IF EXISTS "HermesCognitiveSession" CASCADE;
   └── ALTER TABLE "RuntimeLease" DROP COLUMN IF EXISTS "sessionId";

4. 清理迁移记录
   ├── DELETE FROM _prisma_migrations WHERE migration_name = '20260705..._add_session_triad';
   └── 或手动记录该 migration 已回滚

5. 验证
   ├── tsx scripts/m4-verify-consistency.ts    (应返回"无新表")
   ├── prisma validate                           (三表已移除)
   └── pnpm dev → 全站功能正常
```

### 3.2 回滚 SQL（执行前必须确认所有关联对象已清理）

```sql
-- ⚠️  以下 SQL 会删除 M4 阶段全部新表数据。执行前必须先 pg_dump 备份！
-- ⚠️  按此顺序删除（子表先删，父表后删）以避免外键冲突

-- Step 1: 删除 WorkflowSession（关联 HermesCognitiveSession 和 OpenClawDeliverySession）
DROP TABLE IF EXISTS "WorkflowSession" CASCADE;

-- Step 2: 删除 OpenClawDeliverySession
DROP TABLE IF EXISTS "OpenClawDeliverySession" CASCADE;

-- Step 3: 删除 HermesCognitiveSession
DROP TABLE IF EXISTS "HermesCognitiveSession" CASCADE;

-- Step 4: 移除 RuntimeLease 新增的可空字段
ALTER TABLE "RuntimeLease" DROP COLUMN IF EXISTS "sessionId";
DROP INDEX IF EXISTS "RuntimeLease_sessionId_idx";
```

### 3.3 回滚验证清单

- [ ] 旧表 OrchestrationSession 数据完整、无丢失
- [ ] 旧表 LiveBrowserSession 数据完整、无丢失
- [ ] 前端 Sidebar 创建会话后 `sessionId` 正确落库
- [ ] Orchestration API 正常响应
- [ ] 浏览器会话 API 正常响应
- [ ] `pnpm dev` 启动无错误

---

## 4. 策略 B：读路径回退（P1 字段映射偏差）

当新表数据存在但内容有偏差时，不改写表结构，仅恢复到旧表读路径。

### 4.1 步骤

```
1. 切换 readSessionWithFallback 默认路径
   ├── 修改 session-migration-adapter.ts：
   │   const USE_NEW_TABLE = false  // 从 true 改为 false
   └── 所有读路径直接使用旧表查询，跳过新表

2. 保持写路径不变（继续双写，不丢失新写入的数据）
   ├── writeCognitiveSessionDual() 继续执行
   ├── writeDeliverySessionDual() 继续执行
   └── writeWorkflowSessionDual() 继续执行

3. 修复字段映射偏差
   ├── 运行 scripts/m4-verify-consistency.ts 获取完整不匹配列表
   ├── 编写靶向修复脚本修复偏差（按 sessionId 逐条修复）
   └── 重新运行校验 → 通过后切回 USE_NEW_TABLE = true

4. 验证
   ├── 抽样验证 100 条记录的 workspaceId、status、goal 等关键字段
   └── 确认无新偏差后，恢复新表读路径
```

### 4.2 代码变更

```ts
// session-migration-adapter.ts — 添加全局开关
export const USE_NEW_TABLE_READ_PATH = true // P0 回滚时改为 false

// 所有读函数开头添加：
if (!USE_NEW_TABLE_READ_PATH) {
  // 直接走旧表查询
  const legacy = await prisma.orchestrationSession.findFirst({ ... })
  return { source: "old_store_fallback", legacyOrchestration: legacy }
}
```

---

## 5. 策略 C：写路径暂挂（P1 性能问题）

当新表写入性能不达预期时，暂缓新表写入但不影响正常业务。

### 5.1 步骤

```
1. 暂停新表写入（保留读路径不变）
   ├── 修改双写入口：writeCognitiveSessionDual / writeDeliverySessionDual / writeWorkflowSessionDual
   └── 新表写入 catch 中静默吞掉错误（不抛异常、不重试）

2. 诊断性能问题
   ├── 检查索引是否生效（EXPLAIN ANALYZE）
   ├── 检查是否有不必要的 upsert（改为 create 降低死锁风险）
   └── 检查 Prisma 连接池设置

3. 修复后验证
   ├── 对每个写入操作用 curl 测试 P99 延迟
   └── 确认低于 500ms 后恢复正常双写
```

### 5.2 代码变更

```ts
// 在双写入口处添加可配置开关
const ENABLE_NEW_TABLE_WRITE = false // 性能问题诊断期间改为 false

async function writeCognitiveSessionDual(input: CognitiveSessionInput) {
  // ...
  if (!ENABLE_NEW_TABLE_WRITE) {
    // 跳过新表写入，仅写入旧表
    return { cognitiveSession: null }
  }
  // ... 原有双写逻辑
}
```

---

## 6. 策略 D：零风险回退（Prisma Migration Rollback）

当 migration 已执行但尚未部署代码时，通过 Prisma 的 migrate dev --create-only 创建回滚 migration。

### 6.1 步骤

```bash
# 1. 查看 migration 状态
prisma migrate status

# 2. 回退到 migration 之前的状态（注意：会删除数据库中已有的表）
prisma migrate resolve --rolled-back add_session_triad

# 3. 或者手动创建回滚 migration：
prisma migrate dev --name rollback_session_triad --create-only
```

### 6.2 手动回滚 migration SQL

```sql
-- Migration: 20260705XXXXXX_rollback_session_triad

-- 删除外键约束（如果有动态创建的）
ALTER TABLE "WorkflowSession" DROP CONSTRAINT IF EXISTS "WorkflowSession_cognitiveSessionId_fkey";

-- 删除表（按依赖顺序）
DROP TABLE IF EXISTS "WorkflowSession" CASCADE;
DROP TABLE IF EXISTS "OpenClawDeliverySession" CASCADE;
DROP TABLE IF EXISTS "HermesCognitiveSession" CASCADE;

-- 移除 RuntimeLease.sessionId
ALTER TABLE "RuntimeLease" DROP COLUMN IF EXISTS "sessionId";
DROP INDEX IF EXISTS "RuntimeLease_sessionId_idx";

-- 更新 Workspace 模型的反向关系（Prisma 层面，SQL 中无需操作）
```

---

## 7. 回滚测试验证

在执行任何回滚操作后，必须运行以下测试：

| # | 测试 | 命令 | 预期结果 |
|---|------|------|---------|
| 1 | Schema 验证 | `prisma validate` | 无错误 |
| 2 | 旧路径功能 | `curl /api/orchestration/{sessionId}` | 返回 200 |
| 3 | 浏览器会话 | `curl /api/browser/profiles/{id}/session` | 返回 200 |
| 4 | 前端启动 | `pnpm dev` | 无编译错误 |
| 5 | 类型检查 | `pnpm typecheck` | 无新类型错误 |
| 6 | 一致性脚本 | `tsx scripts/m4-verify-consistency.ts` | 确认新表已不存在或为空 |

---

## 8. 回滚后恢复计划

当回滚后问题修复完毕，需要重新执行 M4 迁移：

```
1. 修复 schema 设计缺陷 → 重新定义三表字段
2. 更新 prisma/schema.prisma → 新的 add_session_triad migration
3. 执行 prisma migrate dev → 重新建表
4. 运行回填脚本 → tsx scripts/m4-backfill-sessions.ts
5. 运行一致性校验 → tsx scripts/m4-verify-consistency.ts
6. 确认校验通过 → 恢复双写（ENABLE_NEW_TABLE_WRITE = true）
7. 观察 48 小时 → 恢复新表读路径（USE_NEW_TABLE_READ_PATH = true）
```

---

## 9. 回滚决策矩阵

```
问题被发现在哪个阶段？
│
├─ Schema 设计阶段（未 migration）
│   → 直接修改 schema.prisma，无需回滚
│
├─ migration 已执行但未部署代码
│   → 策略 D：Prisma migrate rollback
│
├─ 代码已部署但仅影响新表读路径
│   → 策略 B：读路径回退
│
├─ 代码已部署且影响写路径性能
│   → 策略 C：写路径暂挂
│
├─ 新表设计致命缺陷（P0）
│   → 策略 A：全量回滚
│
└─ 旧表数据被破坏（P0 紧急）
    → 策略 A：全量回滚 + 旧表数据从备份恢复
```

---

## 10. 附录：回滚相关文件清单

| 文件 | 作用 | 回滚时操作 |
|------|------|-----------|
| `prisma/schema.prisma` (新三表) | 新增 model 定义 | 删除或注释 |
| `prisma/schema.prisma` (RuntimeLease.sessionId) | 新增可空字段 | 删除 |
| `prisma/schema.prisma` (Workspace 反向关系) | 新增 3 行反向引用 | 删除 |
| `apps/web/src/lib/server/session-migration-adapter.ts` | 双写适配层 | 添加全局开关或注释调用 |
| `scripts/m4-backfill-sessions.ts` | 回填脚本 | 无需操作（回填是一次性的） |
| `scripts/m4-verify-consistency.ts` | 校验脚本 | 无需操作（校验是只读的） |
| `docs/m0-session-migration-plan.md` | 迁移方案 | 记录回滚原因和时间 |
| `docs/m4-current-usage-audit.md` | 现状盘点 | 无需修改 |
| `docs/m4-rollback-plan.md` | 本文件 | 记录实际回滚操作日志 |
