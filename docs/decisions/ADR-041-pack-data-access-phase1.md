# ADR-041：Phase 1 行业包数据访问与 Schema 隔离

- **状态**：Proposed（B3.0 冻结，B3.1 起执行）
- **日期**：2026-10-21
- **决策者**：ORRIX OS 架构组（AI Coding Agent 起草，OWNER 可随时否决）
- **影响文档**：`SPEC.md` §2.6 / §4 / §5 / §7；`docs/spec/b3-migration-matrix.md`
- **前置**：B2 契约冻结（`ba75c92e`，tag `b2-contracts-freeze`）

---

## 1. 背景与问题

现状（B2 后实测）：

- 底座与行业业务共用**单一 `prisma/schema.prisma`**（181 model，其中行业 41）。
- 行业业务代码位于 `apps/web/src`：`lib/server/growth`（25 文件）、`lib/server/content-factory`（43 文件生产代码）、`api/growth`（63 路由）、`(workspace)/growth`（31 页）等。
- 行业包代码通过 `loadPackSrcModule` 从磁盘动态 import `.ts`，并以 `deps.prisma: any` 接收宿主 Prisma Client（见 `industry-packs/foreign-trade/src/handlers/inquiry-handler.ts:7-9`）。
- `loadPackSrcModule` 依赖运行环境转译 `.ts`（dev 可用、生产构建不可靠），且包代码可直接访问底座任意表。
- `check:industry-agnostic` 当前只扫描 `packages/agent-os`（175 个 .ts），未覆盖 `apps/web`。

B3 必须回答：**行业包的代码、数据表、Prisma Client 访问三者如何从底座剥离，同时不牺牲 Phase 1 的可交付性与安全性？**

---

## 2. 可选方案

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| **A. 只迁代码** | 代码移入包，表与 Prisma Client 留在底座 | 改动小、编译快 | 底座仍含 41 行业 model；包可访问任意表；不满足「底座 140 model」 |
| **B. 多 schema + 独立 client** | 行业 model 移入 `prisma/packs/<packId>.prisma`（`@@schema("pack_<id>")`），每包生成独立 Prisma Client，经 `PackRuntimeContext` 注入 | 表/客户端/代码三重隔离；底座 schema 干净；符合 SPEC 混合持久化 | 生成链与构建流程复杂；需验证 Prisma 7 multiSchema |
| **C. 纯 SQL 网关** | 包不持有 Prisma Client，只经 `PackDb`（参数化 SQL + 表/列白名单）访问 | 最强隔离，可支撑第三方包 | 改写量巨大（growth/content-factory 约 40 个文件含 `prisma.*`）；复杂查询受限 |
| **D. 双库/双 schema 文件 + 单一 client** | 单 client + `@@schema` 隔离，运行时用代理限制 model 访问 | 生成简单 | client 仍含全部 model；类型层面无法阻止包访问底座表 |

---

## 3. 决策

**Phase 1 采用方案 B，C 作为 Phase 2 第三方生态的加固路径；D 作为 B 的降级备选。**

### 3.1 Schema 拆分

```
prisma/
  schema.prisma                 # 底座 140 model（public schema）
  packs/
    foreign-trade.prisma        # 3 model：Inquiry / Quotation / ExchangeRate
    content-factory.prisma      # 37 model：内容工厂 31 + outbound/growth 6
    industry-intelligence.prisma# 1 model：MarketIntelligence
```

- 每个 pack schema 文件独立声明 `generator client { output = "../../industry-packs/<id>/generated/prisma" }`（路径在 B3.1 spike 中最终确认）；
- `datasource db { schemas = ["public", "pack_<id>"] }`（Prisma 7.8 multiSchema；B3.0 spike 已通过 `prisma validate`）；
- 包表强制 `@@schema("pack_<id>")`、强制 `workspaceId` 列、**禁止外键指向 public 表**（与 SPEC §4.4 一致）；
- 包迁移 SQL 模板放 `industry-packs/<id>/schemas/migrations/*.sql`，Phase 1 由安装器输出、人工执行；Phase 2.3 自动化。

### 3.2 Prisma Client 生成

- 底座：`apps/web/src/generated/prisma-v3`（现有，不变）。
- 官方包：`industry-packs/<id>/generated/prisma`（**gitignore**，由 `pnpm packs:generate` 在 CI/安装阶段生成）。
- 生成器：**Prisma 7 `prisma-client` generator**（B3.1 实测通过，113ms 生成 `client.ts/models/internal`）。
- **宿主侧构造 client**：包目录不携带 `node_modules`（无法解析 `@prisma/adapter-pg` / `pg`），因此由宿主
  `apps/web/src/lib/server/pack-db-factory.ts` 动态加载包生成产物并用宿主依赖构造 Prisma Client，
  再经 `PackRuntimeContext.db` 注入；包 `src/` 内不再有 `db.ts`。
- **运行时加载**：`pnpm packs:build` 将 `src/runtime.ts` 预编译为 `dist/runtime.mjs`（tsup，ESM/Node20）；`pack-module-loader` 优先加载 dist、回退 src。B3.2b-2 已实测 dist 加载并跑通 content-factory 写链路 e2e，**R-B3-1 关闭**。
- 若后续包生成产物在 Next 生产构建下不可用 → **降级 B'**：单一底座 client + multiSchema + `PackDb` 白名单代理。

### 3.3 PackRuntimeContext（新增契约，B3.1 落地到 `event-contracts`）

每个包运行时模块的入口由宿主注入上下文，**禁止包直接 import 底座 Prisma / Next.js / apps 代码**：

```ts
interface PackRuntimeContext {
  packId: string
  packVersion: string
  workspaceId: string          // 宿主强制注入，包不得跨 workspace
  traceId: string
  db: unknown                  // 包自己的 Prisma Client（类型由包生成）
  services: {
    llm: { complete(input: LlmCompleteInput): Promise<LlmCompleteResult> }   // LLM Gateway
    audit: { write(input: AuditWriteInput): Promise<void> }                  // 二阶段审计
    connectors: { execute(input: ConnectorExecuteInput): Promise<ConnectorResult> }
    memory: { read(...): Promise<unknown>; write(...): Promise<void> }
    artifacts: { put(...): Promise<ArtifactRef> }
  }
}
```

- 包的每个 operation 导出签名：`(input: unknown, ctx: PackRuntimeContext) => Promise<unknown>`；
- 宿主统一校验 `workspaceId`、RBAC、automation level、审计后才调用；
- 包的 HTTP 入口由**通用路由**承接（见 3.4），包不自带 Next Route Handler。

### 3.4 行业 HTTP 路由收敛

- 删除行业专属路由（`/api/foreign-trade/*`、`/api/inquiries`、`/api/growth/*`、`/api/content-factory/*`、`/api/industry-intelligence`）；
- 新增通用路由：`/api/pack-runtime/[packId]/[operation]`（POST/GET），由 manifest 声明的 `operations[]` 白名单决定可调用集合；
- 旧路径在 Phase 1 保留 410 Gone + nextStep（发行版 UI 迁移期），Phase 2 移除；
- 安全：RBAC + `Idempotency-Key` + 审计动作 `pack.runtime.invoke` + 速率限制 + 请求体 schema 校验（由包 manifest `operations[].inputSchemaRef` 声明）。

### 3.5 UI 归属

- **Phase 1 包不携带 Next.js 页面**：行业 UI（foreign-trade 23 文件 / growth 31 页 / studio / content-factory 组件 / marketing）**不属于底座**；
- ORRIX OS 底座只保留通用 Console（工作区/成员/Agent/审批/审计/包管理/运行时/设置）；
- 行业 UI 属于**发行版层**（HermesClaw 外贸发行版），或 Phase 2 的插件 UI 扩展点；
- Phase 1 验收改为「包安装 → 通用 pack-runtime 调用 → 工作流/审批/回执闭环」的 API 级 e2e，不以像素 UI 为门禁。

### 3.6 信任与执行模型

- Phase 1 只允许**官方签名包 + OWNER 审批的企业私有签名包**，在宿主进程内运行（与现状一致）；
- 第三方可执行代码仍不开放（Q5 决议）；Phase 2 OEM 沙箱 + `PackDb` 白名单代理（方案 C）；
- 包代码禁止 import 底座内部实现；CI 新增 `check:pack-boundary`（扫描 `industry-packs/*/src` 的 import 白名单）。

---

## 4. 验证证据（B3.0 spike，已清理临时文件）

| 验证项 | 结果 |
|---|---|
| Prisma 7.8 multiSchema schema 语法（`schemas` + `@@schema`） | ✅ `prisma validate` 通过 |
| 独立 schema 文件输出独立 client | ✅ B3.1 实测：`prisma-client` generator 成功输出到 `industry-packs/foreign-trade/generated/prisma`（client.ts/models/internal，113ms），`pnpm packs:generate` 生效 |
| 宿主侧构造包 client（`pack-db-factory` + adapter） | ✅ B3.1 实测：`pnpm packs:e2e` 在 `orrix_test` 库完成建表 + 连接 + 读写 |
| 真实 PG 数据面 e2e（建表 → inquiry.create → inquiry.list） | ✅ `pnpm packs:e2e` 全部通过（2026-10-21） |
| 包 runtime 预编译产物加载（dist/runtime.mjs） | ✅ `pnpm packs:build` + `packs:e2e` / `packs:e2e:content` 均加载 dist 产物通过（2026-10-21） |
| content-factory 写链路（campaign.create → transition → 审计） | ✅ `pnpm packs:e2e:content` 通过（真实 PG，117 语句建表） |
| 单一 client + multiSchema（降级 B'） | 未验证（B3.1 备选） |
| 包运行时注入 Prisma（现状） | ✅ 已存在（`deps.prisma: any`，inquiry-handler） |

---

## 5. 后果

**正向**：底座 schema 与代码彻底行业无关；包表可独立迁移/卸载；为 Phase 2 第三方沙箱与包数据网关铺路；UI 瘦身约 9k 行。

**代价与风险**：
1. 生成链复杂化：`packs:generate` 必须进入 CI 与本地 dev 流程；
2. 包 runtime 模块需从 `.ts` 动态加载改为**构建产物**（`.mjs`）或安装期转译，否则生产不可靠（B3.1 一并解决）；
3. 通用路由的鉴权、幂等、审计、错误映射需一次做对；
4. 行业 UI 删除后，HermesClaw 发行版需要在独立仓库/分支恢复这些页面（Phase 3 升格前可用临时 `distribution/` 目录）。

---

## 6. 后续任务（并入 B3.1）

1. `prisma-client` generator spike + `packs:generate` 脚本；
2. `PackRuntimeContext` 契约 + 通用 `/api/pack-runtime/[packId]/[operation]` 路由；
3. `check:industry-agnostic` 扫描范围扩展到 `apps/web/src/{app/api,lib/server}`（白名单：通用 pack-runtime / industry-packs 管理）；
4. foreign-trade 包先做样板（B3.1），验证通过后再复制到 content-factory（B3.2）与 industry-intelligence（B3.3）。
