# ORRIX OS

> **企业级 AI 数据员工操作系统底座** —— 稳定、安全、可扩展、行业无关。
>
> 底座自带治理（RBAC / 审批 / 审计 / 自动化等级）、包运行时与可靠性能力；
> 行业能力以**可签名、可装卸的行业包（Industry Pack）**供给，企业定制即插即用。

| | |
|---|---|
| 定位 | 企业私有化部署的 AI 数据员工操作系统 |
| 形态 | pnpm monorepo：`apps/web`（Next.js 16 + React 19）+ `packages/agent-os`（契约/内核/SDK/适配器）+ `industry-packs/*` |
| 数据 | PostgreSQL 16 + Prisma 7（迁移基线 `0001_orrix_os_init`，148 model） |
| 治理 | 三域边界、审批/审计、Ed25519 包签名、行业无关性门禁 |

## 1. 核心能力（底座）

- **AI 员工运行**：Agent / Task / Workflow / Harness、运行时池（lease/heartbeat/reclaim）、事件与回执。
- **治理与安全**：RBAC、审批检查点、自动化等级 L1-L4、AuditLog 全链路、租户隔离、Secret 管理。
- **插件层（Pack Runtime）**：manifest 白名单 + 通用 `/api/pack-runtime/[packId]/[operation]`、独立 Prisma schema/client、包级建表/seed/预编译、Ed25519 清单签名与安装幂等。
- **LLM Gateway**：Provider 中立端点（DeepSeek/Anthropic/OpenAI/Gemini/MiniMax/智谱/Moonshot），候选路由、失败回退与健康回写。
- **可靠性底座**：`PackSigningKey` / `PackDataRecord` / `ModelProviderConfig` / `OperationOutbox` / `IdempotencyKey` / `DeadLetterJob`。

## 2. 快速开始

```bash
pnpm install
cp .env.example .env.local        # 填写 DATABASE_URL / AUTH_SECRET / Provider Key
pnpm -F @hermesclaw/web exec prisma generate                  # 生成 Prisma Client
pnpm -F @hermesclaw/web exec prisma migrate deploy   # 应用迁移基线（全新库）
pnpm -F @hermesclaw/web dev       # → http://localhost:3000
```

最小验证：

```bash
pnpm -F @hermesclaw/web exec tsc --noEmit   # 类型检查
pnpm -F @hermesclaw/web build               # 生产构建
curl http://localhost:3000/api/health       # 健康检查
```

## 3. 行业包（Plug-in）

官方基线包：`foreign-trade`（3 表）、`content-factory`（35 表）、`industry-intelligence`（1 表）。

```bash
pnpm packs:generate --filter content-factory   # 生成包独立 Prisma Client
pnpm packs:build                               # 预编译 dist/runtime.mjs
pnpm packs:sign                                # Ed25519 签名 manifest.sig.json
pnpm -F @hermesclaw/web exec tsx scripts/pack-runtime-e2e.ts   # 包运行时 e2e（真实 PG）
```

- 安装：`POST /api/industry-packs`（支持 `Idempotency-Key`；`ORRIX_PACK_SIGNATURE_MODE=require` 时强制验签）
- 调用：`/api/pack-runtime/<packId>/<operation>`（manifest `operations[]` 白名单）
- 包内代码不能 import 底座内部实现：`pnpm check:pack-boundary`

## 4. 仓库结构

```
apps/web/                 Next.js 应用（通用 Console + API + 服务集成层）
packages/agent-os/        底座伞包：event-contracts / kernel / sdk / adapter / runtime-pool
industry-packs/           行业包（foreign-trade / content-factory / industry-intelligence + 场景包）
prisma/
  schema.prisma           底座 schema（148 model）
  migrations/             0001_orrix_os_init 基线
  packs/*.prisma          各行业包独立 schema
scripts/                  门禁/包工具/验收脚本
docs/orrix/               ORRIX OS 文档（术语/部署/运维/安全/品牌）
```

## 5. 门禁（CI 必跑）

```bash
pnpm check:boundaries              # 三域边界
pnpm check:industry-agnostic       # 底座包行业无关性
pnpm check:industry-agnostic:app   # 应用层（app/api + lib/server）行业无关性（strict 0 命中）
pnpm check:base-standalone         # 底座独立打包
pnpm check:pack-boundary           # 包边界（不得 import 底座内部）
pnpm check:brand                   # 用户可见面品牌词泄漏
pnpm packs:typecheck               # 包侧类型检查
pnpm -F @orrix/agent-os test       # 契约/内核/SDK 全量
```

## 6. 文档

| 文档 | 说明 |
|---|---|
| [docs/orrix/README.md](docs/orrix/README.md) | ORRIX OS 文档索引 |
| [docs/orrix/terminology.md](docs/orrix/terminology.md) | 术语表（三域/包/治理） |
| [docs/orrix/deployment.md](docs/orrix/deployment.md) | 部署与配置（环境变量/数据库/包签名/网关） |
| [docs/orrix/operations.md](docs/orrix/operations.md) | 运行手册（健康/回滚/故障排查） |
| [docs/orrix/security.md](docs/orrix/security.md) | 安全模型（租户/审批/审计/供应链） |
| [docs/orrix/brand/README.md](docs/orrix/brand/README.md) | 品牌与视觉资产 |
| [docs/orrix/base-sync-protocol.md](docs/orrix/base-sync-protocol.md) | 双轨同步协议（生产 ↔ ORRIX，A/B/C 分类 + check:sync-log） |
| [docs/orrix/integration-compat.md](docs/orrix/integration-compat.md) | 智慧大脑第三方集成兼容/稳定性规范 |
| [docs/orrix/pack-catalog.md](docs/orrix/pack-catalog.md) | 能力包目录：官方插件功能/用法 + 行业包 GICS 分类 |
| [docs/orrix/ui-standards.md](docs/orrix/ui-standards.md) | UI 版式规范（新页面必须对齐插件/行业包页面骨架） |
| [SPEC.md](SPEC.md) | 产品与架构规格（唯一事实源） |
| [docs/spec/b3-migration-matrix.md](docs/spec/b3-migration-matrix.md) | 迁移与门禁记录 |

## 7. 与发行版的关系（single base trunk）

- **ORRIX OS**：本仓库 `orrix-os` 分支，只维护底座与官方包，不包含任何行业 UI/业务代码。
- **发行版（如 HermesClaw 外贸版）**：消费同一底座版本 + 签名行业包 + 品牌/交付配置，**不 fork 底座**。
- 底座升级与发行版对齐同一主干（`main`）；行业定制以插件包 / `DEFAULT_INDUSTRY_PACK_ID` / 品牌配置实现，不产生平行底座分支。

## License

企业私有化部署授权；商业条款由 ORRIX 与客户约定。
