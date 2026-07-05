# M2 并发与竞态处理说明

> 版本：v1.0  
> 日期：2026-07-05  
> 阶段：M2 — Runtime Pool Manager MVP  
> 关联：`packages/hermes-runtime-pool/src/runtime-pool-manager.ts`

---

## 1. 概述

`RuntimePoolManager.createLease` 是高并发入口 —— 多个调用方可能同时为同一
`workspace + capability` 申请租约。若不加保护，会导致以下竞态问题：

| 场景 | 竞态后果 | 严重程度 |
|------|----------|----------|
| 两个 exclusive 请求同时到达 | 互斥检查均通过 → 两个独占租约同时存在 | 高 |
| 两个 sticky 请求同时到达 | 都没有找到可复用租约 → 重复 provision 两个实例 | 中 |
| 一个 reclaim 和一个 createLease 并发 | createLease 分配到刚被 reclaim 的 runtime | 高 |

---

## 2. MVP 阶段方案：单进程 AsyncMutex

### 2.1 实现

使用基于 Promise 链的简单互斥锁 `AsyncMutex`，以 `workspaceId:capabilityKey` 为粒度分片加锁：

```ts
const mutexKey = `${workspaceId}:${capabilityKey}`
const mutex = this.getOrCreateMutex(mutexKey)
return mutex.run(async () => {
  // ... 互斥检查 + sticky 复用查找 + provision ...
})
```

### 2.2 为什么用分片锁而非全局锁

- **全局锁**（整个 createLease 串行）：不同 capability 的租约申请相互阻塞，吞吐量差。
- **分片锁**（按 workspace:capability 分片）：只互斥相同 capability 的请求，不同 capability 之间完全并行。

### 2.3 Mutex Map 的管理

每个 `workspace:capability` 组合对应一个 `AsyncMutex` 实例，创建后保持在 Map 中复用，
不主动回收。单进程内存占用可忽略（每个 capability 一个 mutex 对象约 100 字节）。

---

## 3. 为什么本阶段不实现分布式锁

| 原因 | 说明 |
|------|------|
| **单进程部署** | M2 阶段 Hermes Runtime Pool 与 Next.js Web 运行在同一进程，不存在跨进程竞态 |
| **无多副本** | M2–M4 阶段均为单实例部署，不存在多个 RuntimePoolManager 实例同时运行的场景 |
| **MVP 优先** | 投入分布式锁（Redis Sentinel / Redlock）的工程成本远高于当前收益 |
| **测试覆盖** | AsyncMutex 的行为在单元测试中可完全覆盖和验证，分布式锁的行为测试依赖外部队列 |

---

## 4. M9 生产化迁移计划（技术债）

### 4.1 需替换为分布式锁的场景

当 HermesClaw 进入多进程/多副本部署时（M9+），以下操作需要分布式锁保护：

| 操作 | 锁粒度 | 推荐方案 |
|------|--------|----------|
| `createLease` | `workspace:capability` | Redis Redlock 或 PostgreSQL advisory lock |
| `reclaimLease` | `leaseId` | 不需要锁（lease 状态机本身是幂等的） |
| `drainInstance` | `runtimeId` | 不需要锁（只写一次标志位） |

### 4.2 推荐的迁移路径

1. **抽象锁接口**：定义 `DistributedLock` 接口，替换 `AsyncMutex` 的内部实现
2. **Redis 方案**：使用 `ioredis` + Redlock 算法，锁 TTL = 30s，自动续约
3. **PostgreSQL 备选**：`SELECT ... FOR UPDATE` 或 `pg_advisory_lock` 作为无 Redis 时的降级方案
4. **注入方式**：通过 `RuntimePoolManagerOptions` 注入 `LockProvider` 实现，保持核心逻辑不变

### 4.3 不需要分布式锁的操作

- `invoke`：幂等键去重由内存缓存 + 未来 Prisma 唯一约束两层保护
- `reportHeartbeat`：心跳记录是纯写入，不需要互斥
- `listIncidents`：只读操作

---

## 5. 幂等键去重策略

`invoke` 方法使用内存 Map 缓存幂等结果，TTL 5 分钟。这是单进程 MVP 方案。

M6 替换方案：
- `idempotencyKey` 写入 Prisma 唯一约束列
- `invoke` 方法先 `findUnique({ idempotencyKey })` → 命中则直接返回缓存结果
- 未命中则执行 + 在同一个事务中写入结果

---

## 6. 租约状态机并发安全

```
granted ──(reclaimLease)──→ expired
   │                            ↑
   │ (reportHeartbeat dead) ────┘
   │
   └──(drainInstance)──→ draining（runtime 级别，非 lease 级别状态）
```

状态转换是单向的，且 `reclaimLease` 对 `expired`/`rejected` 状态幂等返回，
因此即使并发调用 `reclaimLease` 也不会造成状态错乱。

---

## 7. 风险清单

| # | 风险 | 影响 | 应对 |
|---|------|------|------|
| 1 | AsyncMutex 在进程崩溃时锁不会自动释放 | 该 capability 的 createLease 永久阻塞 | M9 之前使用 `try { ... } finally { mutex.release() }` 确保异常路径释放；M9 使用 Redis TTL 自动过期 |
| 2 | 高并发下 Mutex Map 内存无限增长 | 内存泄漏 | M3 增加 LRU 淘汰（上限 10000 个 mutex） |
| 3 | 幂等缓存满导致内存压力 | OOM | 当前有 1000 条上限触发清理的保护逻辑，M6 切换 Prisma 后移除 |
| 4 | 多进程部署后 AsyncMutex 失效 | 竞态条件重现 | M9 必须在多进程部署前完成分布式锁迁移 |

---

## 8. 验收

- [x] `createLease` 并发调用时同一 capability 串行执行（通过互斥锁保证）
- [x] `invoke` 相同 `idempotencyKey` 只执行一次
- [x] `reclaimLease` 幂等：重复调用不报错
- [ ] M9：分布式锁替换并压测通过（未来验收项）
