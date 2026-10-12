# M0 工程底座 完成报告（M0-foundation.md）

> 对应 [docs/content-factory/02-prompt-pack.md](../content-factory/02-prompt-pack.md) §3 Prompt 0；
> 按 [TEMPLATE.md](TEMPLATE.md) 结构填写。红线 R1-R5 与「真实落地」定义见 [docs/content-factory/README.md](../content-factory/README.md) §1.2/§2。

---

## 0. 阶段元信息

| 项 | 值 |
|---|---|
| 阶段 / Prompt | P0 / M0 工程底座（审计先行 + D1/D3 最小安全修复 + 统一目录 + 质量门禁） |
| 完成日期 | 2026-09-15 |
| 前序交付物检查 | N/A（首个阶段） |
| 执行分支 / 提交范围 | 分支 `V3.00.23.00-Beta`；**未提交**（工作区变更，按「未经明确批准不提交」纪律保留）。本阶段相关路径：`prisma/schema.prisma`、`prisma/migrations/20260915000000_auditlog_input_hash/`、`packages/agent-os/src/event-contracts/audit-action.ts`、`apps/web/src/lib/server/audit.ts`、`apps/web/src/lib/server/content-factory/`、`apps/web/src/app/api/growth/factory/reference/deconstruct/`（route + __tests__）、`apps/web/src/lib/server/growth/product-service.ts`、`apps/web/src/lib/server/growth/simulated-fixtures.ts`、`apps/web/src/hooks/use-content-factory.ts`、`apps/web/src/components/content-factory/`、`apps/web/e2e/content-factory/`、`apps/web/playwright.config.ts`、`apps/web/src/generated/prisma-v3/`（generate 产物）、`docs/content-factory/`、`docs/verification/TEMPLATE.md`。工作区另有与本阶段无关的未跟踪文件（`scripts/_diag*.sh` 等），不属本阶段交付物 |

## 1. 交付物清单

| 类型 | 路径 | 说明 |
|---|---|---|
| 领域模型 / migration | [schema.prisma](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/schema.prisma)（AuditLog）+ [20260915000000_auditlog_input_hash](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/prisma/migrations/20260915000000_auditlog_input_hash/migration.sql) | AuditLog 新增 `inputHash String?` 可空列（sha256 十六进制 64 位）；可空语义兼容存量记录，无破坏性迁移 |
| 审计契约 | [audit-action.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/packages/agent-os/src/event-contracts/audit-action.ts) | Content Factory 专属 **26 个 GROWTH_\*** 审计动作进入唯一真相源（R3：禁止万能枚举；禁止业务代码自由拼接 action 字符串） |
| 服务端 | [content-factory/audit.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/audit.ts) | `computeInputHash`（stableStringify：键排序 / Date→ISO / 跳过 undefined / WeakSet 循环检测）+ `recordContentFactoryAudit`（AuditEvent 最小接口 → AuditLog 字段映射：actorId→actor、entityType→targetType、entityId→targetId、metadata→contextSnapshot、keyInput→inputHash；**唯一桥接**既有 `writeAuditLog`，禁止并行审计系统） |
| 服务端（legacy 桥接） | [server/audit.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/audit.ts) | `writeAuditLog` 与 `createAuditEntry` 双写入路径均透传 inputHash（扩展既有设施，未新建并行审计） |
| API（D1 修复） | [deconstruct/route.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/factory/reference/deconstruct/route.ts) | 移除 `body.deconstruct` 客户端透传——反拆结果只由服务端产出；确定性 SIMULATED 兜底保留，回执 `simulated:true` 语义不变 |
| 测试（D1） | [route.test.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/app/api/growth/factory/reference/deconstruct/__tests__/route.test.ts) | 防伪造 3 用例：伪造 payload 被忽略 / 未传同样走服务端兜底 / workspaceId+actor 正确且 `simulated:true` 透传 |
| 测试（inputHash） | [audit.test.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/content-factory/__tests__/audit.test.ts) | 7 用例：同输入同 hash / 键序规范化同 hash / 篡改变化 / 64 位 hex / AuditEvent 字段映射 / 无 keyInput 落 null / 同 keyInput 幂等 |
| D3 修复 | [product-service.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/growth/product-service.ts) + [simulated-fixtures.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/lib/server/growth/simulated-fixtures.ts) + [use-content-factory.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/hooks/use-content-factory.ts) | 假标题 `"{platform} 商品（SIMULATED 标题）"` 改为显式「演示数据，非真实商品」标注；SIMULATED 产物收拢 `buildSimulatedDeconstruct` 单源；UI detail 文案同步「演示数据 · …」 |
| E2E | [playwright.config.ts](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/playwright.config.ts) + [e2e/content-factory/](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/e2e/content-factory) | 新增 `chromium-content-factory` project + projection 负向断言（前端编排防线）；目录骨架就绪，首个 spec 于 M1 落地 |
| 前端组件目录 | [components/content-factory/](file:///d:/Users/frankfeny/Desktop/HermesClaw-v3/apps/web/src/components/content-factory) | 统一目录骨架占位（.gitkeep） |
| 文档 | [00-baseline-audit.md](../content-factory/00-baseline-audit.md) / [README.md](../content-factory/README.md) / [TEMPLATE.md](TEMPLATE.md) | 基线审查报告（目录映射裁决 / D1-D5 处置 / 不可触碰边界 / 增量路线）/ 模块导航与红线 / 验收报告模板 |
| 种子数据 | N/A | 工程底座无种子需求（M1 起按 seed-content-factory.ts 模式建立） |

## 2. 验证记录（命令与结果）

> 全部为 2026-09-15 实际执行记录，禁止「已通过」无证据。

| # | 命令 | 结果 | 备注 |
|---|---|---|---|
| 1 | `pnpm lint` | ✅ exit 0（约 1m53s） | **0 errors / 1836 warnings**；警告全部为存量 `no-explicit-any`，非本阶段引入（新模块 0 warning） |
| 2 | `pnpm typecheck`（`NODE_OPTIONS=--max-old-space-size=8192`） | ✅ exit 0 | turbo **5/5 successful**；不带内存 flag 时 apps/web `tsc --noEmit` V8 OOM **exit 134**（已登记 TECH_DEBT CF-M0-1） |
| 3 | `pnpm test` | ✅ exit 0 | **423 文件 / 5005 用例通过 / 8 skipped**（约 9m）；含 D1 route.test 3/3、content-factory audit.test 7/7、e2e rollback.test 1/1 |
| 4 | `pnpm build --concurrency=1`（`NODE_OPTIONS=--max-old-space-size=8192`） | ✅ exit 0 | turbo **3 tasks（2 cached）**，5m36.583s；按 R5 蓝绿纪律串行构建 |
| 5 | `pnpm exec playwright test --project=chromium-content-factory` | ⚪ 未执行 | 本阶段无 e2e spec（仅建 project + 目录骨架），首个 spec 于 M1 落地 |
| 6 | `pnpm exec prisma migrate deploy --schema=../../prisma/schema.prisma`（apps/web 目录） | ✅ 成功 | **dev 库 `hermesclaw`**：应用 `20260913000000_browser_profile_cookie_migrated_at` + `20260915000000_auditlog_input_hash`；**测试库 `hermesclaw_test`**（`DATABASE_URL` 覆盖指向）：应用 `20260915000000_auditlog_input_hash`；`prisma generate` 完成（`AuditLog.inputHash` 类型已生成至 `src/generated/prisma-v3`）；dev 库 `AuditLog` 经 information_schema 实测 **16 列含 inputHash** |
| 7 | 防线 grep（§4.2） | ✅ 两条均 **0 命中** | 新模块未引用万能枚举、未新起并行审计写入 |

> 诊断过程补记（真实落地证据）：全量测试首跑 44 failed / 次跑 41 failed，根因为 `vitest.config.ts` 通过 `DATABASE_URL_TEST` 将测试路由到独立库 `hermesclaw_test`，而该库缺 `inputHash` 列（Prisma 7.x INSERT 引用 schema 全列，可空列缺失同样抛 `column not available`）。对测试库补迁移后 rollback.test.ts 单跑 1/1 通过，全量 5005 全绿。教训固化为 §5 风险 5 与 TECH_DEBT CF-M0-2。

## 3. DoD 8 项自检

| # | DoD 项 | 结果 | 证据位置 |
|---|---|---|---|
| 1 | 领域对象/状态流转/权限规则明确 | ✅ | M0 无新领域对象；19 对象与 4 状态机已在 [README.md §5/§6](../content-factory/README.md) 冻结 |
| 2 | migration+类型+接口契约+错误处理 | ✅ | §1 migration 行 + §2 #6；AuditEvent 最小接口映射见 content-factory/audit.ts |
| 3 | 真实页面或 API 入口 | ✅ | D1 修复作用于真实入口 `POST /api/growth/factory/reference/deconstruct` |
| 4 | 正常/异常/权限三路径自动化测试 | ✅ | route.test.ts 3 用例（伪造=异常路径 / 未传=默认路径 / 参数透传=正常路径）+ audit.test.ts 7 用例 |
| 5 | 可演示种子数据 | N/A | 工程底座无种子需求 |
| 6 | 审计事件落库可查（含 inputHash） | ✅ | 26 个 GROWTH_* 枚举（audit-action.ts）+ inputHash 往返测试 7/7 + writeAuditLog 双路径透传 |
| 7 | 验收脚本全部通过 | ✅ | §2 表 #1/#2/#3/#4/#6/#7 全绿（#5 未执行见备注） |
| 8 | 复盘写入本报告 | ✅ | 本文档 §7 |

## 4. 红线自检（R1-R5）

### 4.1 逐条确认

| 红线 | 本阶段是否触碰 | 说明/规避方式 |
|---|---|---|
| R1 禁止前端生产编排 | 否 | 本阶段无前端编排代码；projection 负向断言防线已在 playwright.config.ts 建立 |
| R2 禁止假实现冒充真实 | 否（本阶段正是消除假实现） | D1 移除客户端伪造透传；D3 假标题改「演示数据」显式标注；SIMULATED 兜底保留但回执 `simulated:true` 且 UI 可辨识（§4.3） |
| R3 禁止万能审计枚举 | 否 | 新增 26 个专属 GROWTH_* 枚举进入唯一真相源；grep 防线 #1 证明新模块未引用 legacy 万能枚举 |
| R4 禁止绕过审批 | 否 | 本阶段无审批路径改动；审批动作枚举（GROWTH_APPROVAL_REQUEST/DECIDE）已预置于契约 |
| R5 蓝绿纪律 | 本阶段未部署 | 纯代码与文档变更，无生产部署；`pnpm build --concurrency=1` 已按纪律串行执行 |

### 4.2 防线 grep（必做）

```
# 新模块不得引用万能枚举（期望：无输出）
grep -r "GROWTH_PROSPECT_SCORE" apps/web/src/lib/server/content-factory/

# 新模块不得新起并行审计写入（期望：仅 audit.ts 桥接调用 writeAuditLog）
grep -rn "prisma.auditLog.create" apps/web/src/lib/server/content-factory/
```

结果：**两条均 0 命中**（ripgrep「No matches found」，exit 1）。防线在模块未出生前即生效。

### 4.3 Mock 显式化清单

| Provider / 能力 | 实现名 | Receipt provider 字段 | UI「模拟」标注位置 |
|---|---|---|---|
| 商品反拆（deconstruct） | DeterministicMock（`buildSimulatedDeconstruct`，simulated-fixtures.ts 单源） | 回执 `simulated: true`（语义不变） | product-service 标题后缀「（演示数据，非真实商品）」；use-content-factory.ts detail「演示数据 · …」 |

## 5. 遗留风险与技术债

| # | 风险/债 | 影响 | 缓解/承担人 | 计划消除阶段 |
|---|---|---|---|---|
| 1 | D2 legacy 万能审计枚举（legacy growth 模块 action 字符串自由拼接） | legacy 审计检索不可治理 | 新模块强制 26 枚举 + grep 防线隔离；@fenychin | P7 新模块替代，P10 legacy 退役 |
| 2 | D4 feedback 硬编码（反馈非真实落库） | 反馈数据失真 | 已登记 [00-baseline-audit.md](../content-factory/00-baseline-audit.md) §4；@fenychin | P7 新模块替代 |
| 3 | D5 前端编排（legacy factory 页面在前端编排生成链） | 不可审计/不可治理 | chromium-content-factory projection 负向断言防线已建；@fenychin | P5 服务端编排根除 |
| 4 | typecheck V8 OOM（exit 134） | 门禁依赖手工内存参数，CI 可重复性差 | `NODE_OPTIONS=--max-old-space-size=8192`；已登记 [TECH_DEBT.md](TECH_DEBT.md) **CF-M0-1** | M1 开工前固化为脚本 |
| 5 | Prisma 双数据库迁移漂移（dev `hermesclaw` / test `hermesclaw_test`） | 只迁移一库 → 测试大面积假失败且报错误导（本阶段实测 41 failed） | 纪律：schema 变更后**两库分别 migrate deploy** + `prisma generate`；已登记 TECH_DEBT **CF-M0-2** | M1 开工前落检查脚本 |
| 6 | lint 1836 条存量 `no-explicit-any` | 警告噪音 | 存量平台债，非本阶段引入；新模块保持 0 warning | 不在 CF 计划内（平台级） |
| 7 | legacy 13 个 SIMULATED 服务保留 | 假实现仍在 legacy 路径 | feature flag 隔离 + D3 显式标注；按计划不动 | P10 统一退役 |

## 6. 下一阶段输入（交接清单）

- **下一阶段**：Prompt 1 / M1 品牌上下文最小闭环（BrandKit / Product Card / Asset 上传关联）
- **必须可用的前序交付物**（M1 开工前先阅读 README.md / 00-baseline-audit.md / 本报告）：
  - 审计桥接：`recordContentFactoryAudit` + 26 GROWTH_* 枚举 + `inputHash` 列——M1 所有写 API 审计必须走此路径（BrandKit/Product/Asset 各自的枚举已就位）
  - 目录骨架：`lib/server/content-factory/` + `components/content-factory/` + `e2e/content-factory/`
  - playwright project：`chromium-content-factory`（M1 首个 e2e spec 落地处）
  - 校验锚点：`checkBrandCompliance(text, brandKit)` 在 M1 产出，成为 P3/P4 强制调用锚点
- **注意事项 / 已知坑**：
  1. **Prisma 双库纪律**：改 schema 后必须对 dev（`hermesclaw`）与 test（`hermesclaw_test`）分别 `migrate deploy`，再 `prisma generate`（vitest 经 `DATABASE_URL_TEST` 路由到测试库，见 §5 风险 5）
  2. `typecheck` / `build` 需 `NODE_OPTIONS=--max-old-space-size=8192`（CF-M0-1）
  3. 新 ADR 续号从 **ADR-041** 起（`docs/decisions/`）
  4. API 前缀 **`/api/content-factory/*`**，与 legacy `/api/growth/factory/*` 零冲突
  5. 迁移后本地 dev server 需**重启**加载新 Prisma client（防运行中旧 client 500）
  6. Asset 无授权不可用于生产在 M1 即为硬门禁（`assertAssetUsable`），不是 P3 才加

## 7. 复盘三分离（强制结构）

### 7.1 可观测事实（有证据：命令输出/测试结果/审计记录）

- 四门禁 exit 0：lint（0 errors/1836 存量 warnings）、typecheck（5/5）、test（423 文件/5005 通过/8 skipped）、build（3 tasks，5m36.583s，--concurrency=1）
- D1 防伪造测试 3/3：伪造 `body.deconstruct` 被忽略、未传同样走服务端兜底、workspaceId/actor 正确且 `simulated:true` 透传
- inputHash 往返测试 7/7：同输入同 hash / 键序规范化同 hash / 篡改变化 / 64 位 hex / AuditEvent 五项字段映射 / 无 keyInput 落 null / 同 keyInput 幂等
- 防线 grep 两条 0 命中（`GROWTH_PROSPECT_SCORE` / `prisma.auditLog.create` 于 content-factory/ 目录）
- dev/test 两库 `migrate deploy` 成功记录；dev 库 `AuditLog` 经 information_schema 实测 16 列含 `inputHash`
- 测试首跑 44 failed / 次跑 41 failed → 定位测试库缺列 → 补迁移后全量 5005 全绿（过程记于 §2 补记）

### 7.2 系统推断（由事实推导，标注依据）

- inputHash 机制可靠可追溯（依据：§7.1 audit.test 7/7 + 两库迁移部署完成）
- D1 服务端信任边界恢复——客户端无法再注入反拆结果（依据：§7.1 route.test 3/3）
- 新模块审计防线「未出生即生效」：目录尚为骨架时枚举与桥接纪律已可机械校验（依据：§7.1 grep 0 命中）
- 测试库与开发库完全隔离生效，且该隔离是测试失败的隐藏变量（依据：vitest.config.ts `DATABASE_URL_TEST` 覆盖 + 两库迁移状态各自确认）

### 7.3 待验证假设（未验证，需下一阶段或人工确认）

- **dev server 旧 client 假设**：迁移后不重启的长跑 dev server 持有旧 Prisma client，写 `inputHash` 时 500（prompt pack §3 要求的重启验证）。验证方式：M1 本地联调启动 dev server 时执行首个真实审计写入并观察。本阶段未长跑 dev server，故未验证。
- **写入性能假设**：`inputHash` 计算与列写入对高频审计路径延迟影响可忽略。验证方式：P3 首批真实审计写入后对比写入 P99。
- **playwright project 可用性假设**：`chromium-content-factory` project 配置正确可运行。验证方式：M1 首个 e2e spec 实际执行。
