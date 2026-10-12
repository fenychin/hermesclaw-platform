# 平台级技术债登记（Platform Tech Debt Log）

> 本文件登记**需未来偿还**的平台级技术债（区别于 `EXEMPTIONS.md` 的门禁临时豁免）。
> 每条必须含：影响范围、现状证据、偿还方向、owner、复审期限。
> 登记即承诺追踪，不得静默放任。

---

## N1-F1 | 既有审计设施为 fail-open，威胁治理可信度地基

- **登记日期**：2026-08-13
- **发现来源**：N1-0 门禁核查（ORRIX Capability Registry 写路径开工前）
- **严重级**：平台级（影响 N1/N2/N3 多里程碑的治理闭环）
- **Owner**：@fenychin
- **复审期限**：**N3（Harness 编译器）开工前必须偿还**；最迟 2026-09-13 复审

### 现状证据

既有审计写入路径全部为 **fail-open**（审计失败不阻断主流程）：

| 位置 | 函数 | fail-open 表现 |
|---|---|---|
| `apps/web/src/lib/server/audit.ts:145` | `writeAuditLog` | 内部 `try/catch` 静默吞错，仅 `logger.error`，不抛出、不返回失败信号 |
| `apps/web/src/lib/server/audit.ts:235` | `createAuditEntry` | 失败返回 `{ auditId: 'lost-*', ok: false }`，不抛错 |
| `apps/web/src/lib/server/audit.ts:301` | `updateAuditEntry` | 静默吞错 |
| `apps/web/src/lib/server/audited-write.ts:66` | `auditedWrite` | 不检查 `createAuditEntry` 的 `ok` 标志即执行写操作 thunk |

注释自述：「审计写入失败不阻断主流程，故全程 try/catch 静默吞错」（`audit.ts:11`）。

### 影响

1. **与 N1 硬约束冲突**：N1 第 0 部分规则 7 要求「审计写入失败时 fail-closed，禁止继续执行注册/转换」，但既有设施语义相反。N1 被迫**自研 fail-closed 审计双写**（写 `OrrixCapabilityAuditEvent` + 既有 `AuditLog`，任一失败即整体回滚 + `AUDIT_WRITE_FAILED`），不能复用 fail-open 封装。
2. **N3 Harness 闭环地基不可信**：Harness 编译器的治理链（审批、策略、审计）若建立在 fail-open 审计上，「无日志即无执行」的治理承诺无法兑现。必须在 N3 前把审计失败语义统一为 fail-closed。

### 偿还方向

1. 在 `apps/web/src/lib/server/audit.ts` 增加 fail-closed 变体（如 `createAuditEntryStrict`，失败抛 `AuditWriteFailedError`），或统一 `createAuditEntry` 的失败语义为可感知失败。
2. 决策：哪些审计动作**必须** fail-closed（治理留痕、写操作前置审计、审批决策），哪些可保留 fail-open（观测性、best-effort 日志）。
3. N1 落地的自研 fail-closed 封装应作为偿还方向的参考实现，待 N3 前统一回迁到 `audit.ts`。

### 状态

- **OPEN**（编号 **N1-F1**；**不在 N1 范围**——N1 仅以局部 `fail-closed-audit.ts` 规避且仅限 Registry 域调用，平台级审计语义统一评估 N3 开工前复审）

---

## N1 Code Review Follow-up（N2 开工前处理）

> 来源：PR #29 code review（2026-08-13）。四项为治理/性能 follow-up，不阻塞 N1 合并，
> 但应在 N2（Selector 评分排序）开工前关闭。

| # | 问题 | 位置 | 处置 |
|---|---|---|---|
| N1-R1 | `revokeCapability` 无 HTTP 路由（紧急 kill switch 不可达） | `registry-service.ts` / 路由族 | N2 前补 `/api/v2/capabilities/[id]/revoke` 路由 |
| N1-R2 | 幂等检查在事务外，并发重复注册触发唯一约束 → 500 而非幂等成功 | `registry-service.ts:250` | 幂等检查移入事务，捕获 P2002 转幂等返回 |
| N1-R3 | `resolveCapabilities` 逐实现 `findFirst` 状态（N+1） | `registry-query.ts:213` | 改单次 `findMany` + `implementationId IN [...]` |
| N1-R4 | resolve 接受 `caseType` 但忽略（静默返回未过滤） | `registry-query.ts:178` | N2 实现 caseType 过滤，或在响应中显式标注「未过滤」 |

> **处置状态（2026-08-13，N1 收尾 PR `feature/n1-review-cleanup`）**：
> - N1-R1 ✅ **CLOSED** — `feat(api)` 新增 `/api/v2/capabilities/[id]/revoke` 路由 + 2 路由测试（ADMIN 角色，reason 必填，复用 `revokeCapability`）
> - N1-R2 ✅ **CLOSED** — `fix(registry)` 捕获唯一约束 P2002 转幂等成功（零重复写/审计），+ 2 单测
> - N1-R3 ⏳ **归入 N2** — N2-3 升级 resolve 时改单次 `findMany`（消除 N+1）
> - N1-R4 ⏳ **归入 N2** — N2-3 升级 resolve 时实现 `caseType` 过滤

---

## CF-M0-1 | apps/web typecheck V8 OOM，门禁依赖手工内存参数

- **登记日期**：2026-09-15
- **发现来源**：M0（Prompt 0）质量门禁 `pnpm typecheck`（[M0-foundation.md](M0-foundation.md) §2 #2 / §5 #4）
- **严重级**：工程级（质量门禁可重复性）
- **Owner**：@fenychin
- **复审期限**：~~M1 开工前~~ → ~~M2 开工前~~ → **M3 开工前**（M1 复审顺延一次，M2 收尾复审再次顺延，见下方复审记录）

### 现状证据

- `pnpm typecheck`（turbo → apps/web `tsc --noEmit`）触发 V8 堆内存耗尽，进程 **exit 134**
- 临时缓解：`NODE_OPTIONS=--max-old-space-size=8192` 后 turbo 5/5 successful
- typecheck 脚本本身（`tsc --noEmit`）无内存 flag 可传，内存参数只能靠环境变量注入

### 影响

1. CI / 新环境直接跑 `pnpm typecheck` 会随机 OOM 失败，四门禁不可重复
2. 「必须设 NODE_OPTIONS」是隐性知识，未固化即跑偏风险

### 偿还方向

1. 将内存参数固化进 typecheck 脚本（如 `node --max-old-space-size=8192 <tsc> --noEmit`）或 turbo 配置，消除环境变量依赖
2. 评估 apps/web tsconfig 拆分 / 增量编译（composite）降低单进程内存峰值

### 复审记录（2026-09-15，M1 收尾）

- M1 全程以 `NODE_OPTIONS=--max-old-space-size=8192` 跑通 `pnpm typecheck`（turbo 5/5）与 `pnpm build --concurrency=1`（turbo 3/3）——门禁可重复但**仍依赖环境变量**，脚本固化未完成
- 证据：[M1-brand-product.md](M1-brand-product.md) §2 #2/#4、§5 风险 4

### 复审记录（2026-09-16，M2 收尾）

- M2 全程继续以 `NODE_OPTIONS=--max-old-space-size=8192` 跑通 `pnpm typecheck`（多轮回归绿）——脚本固化**仍未完成**，复审期限顺延至 **M3 开工前**
- 证据：[M2A-template-pack.md](M2A-template-pack.md) §2 #2、§5 风险 4

### 状态

- **OPEN**（编号 **CF-M0-1**；复审期限顺延至 **M3 开工前**）

---

## CF-M0-2 | Prisma 双数据库迁移漂移（dev / test 各自独立部署）

- **登记日期**：2026-09-15
- **发现来源**：M0（Prompt 0）全量测试 rollback.test.ts 41 连失败诊断（[M0-foundation.md](M0-foundation.md) §2 补记 / §5 #5）
- **严重级**：工程级（测试可信度）
- **Owner**：@fenychin
- **复审期限**：~~M1 开工前~~ → ~~M2 开工前~~ → **M3 开工前**（M1 复审顺延一次，M2 收尾复审再次顺延，见下方复审记录）

### 现状证据

- `apps/web/vitest.config.ts`：`process.env.DATABASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL`，`.env.test.local` 将测试路由到独立库 **`hermesclaw_test`**（dev 为 `hermesclaw`）
- `prisma migrate deploy` 只作用于当前 `DATABASE_URL` 指向库。M0 实测：dev 库欠 2 条迁移、test 库欠 1 条（`20260915000000_auditlog_input_hash`），各自补齐后 rollback.test.ts 恢复 1/1、全量 5005 全绿
- Prisma 7.x Client INSERT 引用 schema 全列，**可空列缺失同样抛错**，且报错为 `column not available` 而非「缺迁移」——错误信息不指向真实根因

### 影响

1. 只迁移一个库 → 测试套件大面积假失败（M0 实测 41 failed），排障成本高
2. CI 与本地库拓扑不一致时需重复踩坑

### 偿还方向

1. 提供统一脚本（如 `pnpm db:deploy-all`）对 dev/test 两库依次 `migrate deploy`，纳入 schema 变更 SOP（[docs/content-factory/README.md](../content-factory/README.md) §9 已写纪律）
2. 评估 CI 中以一次性 migrate deploy + seed 初始化独立库

### 复审记录（2026-09-15，M1 收尾）

- M1 全程遵守双库纪律：4 条新迁移（brandkit_context_extension / brandkit_id_default_cuid / product_card_model / asset_model）对 dev（`hermesclaw`）与 test（`hermesclaw_test`）分别 `migrate deploy` 成功，全量测试无缺列假失败（5119 passed / 1 failed，失败项与库无关）
- 统一脚本 `db:deploy-all` 仍未落地，纪律仍靠人工执行
- 证据：[M1-brand-product.md](M1-brand-product.md) §2 #5、§5 风险 5

### 复审记录（2026-09-16，M2 收尾）

- M2 全程遵守双库纪律：1 条新迁移（`20260916220000_template_contract_models`）对 dev（`hermesclaw`）与 test（`hermesclaw_test`）分别 `migrate deploy` 成功，CF 范围测试（203/203）无缺列假失败
- 统一脚本 `db:deploy-all` 仍未落地，纪律仍靠人工执行，复审期限顺延至 **M3 开工前**
- 证据：[M2A-template-pack.md](M2A-template-pack.md) §2 #4、§5 风险 4

### 状态

- **OPEN**（编号 **CF-M0-2**；复审期限顺延至 **M3 开工前**）

---

## CF-M1-1 | CF E2E fixtures 连接串 fallback 语义依赖配置链重赋值，dev server 库指向与直觉不符

- **登记日期**：2026-09-15
- **发现来源**：M1 审计样例三段排查（[M1-brand-product.md](M1-brand-product.md) §2 补记 / §5 风险 2、3）
- **严重级**：工程级（E2E 数据去向可静默漂移）
- **Owner**：@fenychin
- **复审期限**：~~M2 开工前~~ → **M3 开工前**（M2 收尾复审顺延，见下方复审记录）

### 现状证据

1. `apps/web/e2e/content-factory/fixtures.ts:21-23`：连接串为 `process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/hermesclaw"`——fallback 指向 **dev 库**；而文件头注释声称「测试 DB 由 playwright.config.ts 加载 .env.test.local → DATABASE_URL_TEST」
2. 实际命中测试库依赖 `apps/web/playwright.config.ts:32` 的重赋值：`process.env.DATABASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL`——fixtures 从不直读 `DATABASE_URL_TEST`，两者靠这条链路间接耦合
3. M1 实测：真实审计写入重放后，行落在 `hermesclaw_test`（sourceDb=test）；同时 3000 端口长跑 dev server 也连接 `hermesclaw_test`（成因未定位，疑为启动时环境注入）——「dev server ↔ dev 库」直觉不成立

### 影响

1. 配置链断裂（直接运行 fixtures、playwright.config.ts 重构丢失 L32 重赋值、或 env 加载顺序变化）时，E2E 会**静默写 dev 库**——cleanup 随之误删 dev 库该 workspace 数据，测试结果不可信
2. 本地联调时无法从「server 起在 3000」推断数据去向，排障成本高

### 偿还方向

1. fixtures.ts 直读 `DATABASE_URL_TEST`（与 vitest.config.ts / playwright.config.ts 统一语义），缺失时显式报错而非静默连 dev 库
2. 查明 3000 dev server 连测试库的确切成因，固化 CF E2E 启动 SOP（server 由谁起、注入什么 env、连哪个库）
3. 决策 E2E cleanup 是否保留 AuditLog 行（服务「审计可查」类验收，需按 workspace 精确过滤且不破坏 FK 清理顺序）

### 复审记录（2026-09-16，M2 收尾）

- **偿还方向 2 获得关键进展（3000 server 成因）**：M2 E2E 前置故障实证「Next 16 同一项目单 dev server 锁」——3000 端口陈旧进程（PID 5552）持迁移前旧 Prisma client 导致 API 500，kill 后重启（Ready 782ms）E2E 3 passed（1.5m）。启动 SOP（server 由谁起 / 注入什么 env / 连哪个库）仍未成文，顺延 M3 开工前
- 偿还方向 1（fixtures 直读 `DATABASE_URL_TEST`）未实施；偿还方向 3（E2E cleanup 保留 AuditLog）未决策
- 证据：[M2A-template-pack.md](M2A-template-pack.md) §2 补记、§5 风险 3

### 状态

- **OPEN**（编号 **CF-M1-1**；复审期限顺延至 **M3 开工前**）


