# ORRIX OS 部署与配置

> 目标：**企业私有化部署**（PostgreSQL 16 + Node 22 + Next.js 16 生产构建）。
> 环境变量模板见仓库根 [.env.example](../../.env.example)；逐项说明见下文。

## 1. 前置条件

| 组件 | 版本 | 说明 |
|---|---|---|
| Node.js | ≥ 22.20 | Next.js 16 / Prisma 7 运行时 |
| pnpm | 11.x | monorepo 包管理 |
| PostgreSQL | 16 | 需支持 `CREATE SCHEMA`（行业包独立 schema 依赖） |
| 反向代理 | Nginx/Caddy | TLS 终止、SSE 长连接（关闭 response buffering） |

## 2. 首次部署

```bash
pnpm install --frozen-lockfile

# 1) 环境变量（Next.js 只读取 apps/web 下的 env）
cp .env.example apps/web/.env.local
#    至少填 DATABASE_URL / AUTH_SECRET / ADMIN_EMAIL / ADMIN_PASSWORD

# 2) 数据库：全新库应用 ORRIX 迁移基线
pnpm -F @hermesclaw/web exec prisma migrate deploy
#    → 148 张业务表（单条 0001_orrix_os_init）

# 3) 生成 Prisma Client（CI 构建机必做）
pnpm -F @hermesclaw/web exec prisma generate

# 4) 首启种子（管理员/基础 demo 数据；LLM Gateway 端点默认注册）
pnpm -F @hermesclaw/web exec tsx ../../prisma/seed.ts

# 5) 生产构建 + 启动
pnpm -F @hermesclaw/web build
pnpm -F @hermesclaw/web exec next start -p 3000
```

> 迁移历史约定：基线之后新增迁移使用递增目录 `0002_xxx`；行业包 schema **不进底座迁移**，
> 由包安装期 provisioner 建表（见 §4）。

## 3. 生产环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL 连接串（建议 pooler / 连接池） |
| `AUTH_SECRET` | ✅ | 会话密钥（≥32 字节随机） |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | seed | 首启管理员账号 |
| `*_API_KEY` | Gateway | 至少一个 Provider；未配置的 Provider 健康为 down |
| `ORRIX_PACK_SCHEMA_PROVISION` | 建议 `1` | 安装期真正建表（默认 dry-run） |
| `ORRIX_PACK_SIGNATURE_MODE` | 建议 `require` | `off/warn/require`；生产强制验签 |
| `ORRIX_PACK_TRUSTED_KEYS_JSON` | 可选 | 覆盖信任公钥（JSON 数组） |
| `DEFAULT_INDUSTRY_PACK_ID` | 可选 | 运营默认包（scenario ref 兜底，底座不硬编码行业） |
| `SHADOW_DATABASE_URL` | 迁移机 | 仅 `migrate dev/diff` 使用 |

## 4. 行业包安装

1. **分发**：将 `industry-packs/<packId>/`（manifest + assets + `schemas/` + `src/`，或预编译 `dist/`）放入部署包。
2. **验签（推荐生产强制）**：
   - 公钥：`industry-packs/trusted-keys.json`（仓库基线）或 `ORRIX_PACK_TRUSTED_KEYS_JSON` 或 DB `PackSigningKey`；
   - 模式：`ORRIX_PACK_SIGNATURE_MODE=require`；签名工具：`pnpm packs:sign`（私钥不入库）。
3. **安装**：`POST /api/industry-packs` body `{ "packId": "...", "confirm": true }`，可选 `Idempotency-Key` header。
4. **建表**：安装器按 manifest `schemaDeclarations[]` / `schemas/migrations/*.sql` 幂等执行（`ORRIX_PACK_SCHEMA_PROVISION=1`）。
5. **调用**：`/api/pack-runtime/<packId>/<operation>`（manifest `operations[]` 白名单；GET→VIEWER，写→MEMBER）。

包内代码边界（CI：`pnpm check:pack-boundary`）：

- 不得 import `@/`、`apps/web`、`lib/server`、不得相对路径逃逸包根；
- 只能通过 `PackRuntimeContext` / host shim 访问 db、audit、llm、approval、receipt 等宿主能力。

## 5. LLM Gateway

- 端点注册：`POST /api/llm-gateway/providers`（ADMIN）或 seed 默认 6 个 Provider；
- 路由：按 `priority` → `health` 选择，失败自动回退并回写健康；
- 补全：`POST /api/llm-gateway/complete`（MEMBER；审计 `llm.gateway.complete`）；
- 健康探测：`POST /api/llm-gateway/health`（ADMIN；回写 `unknown/healthy/down`）；
- 可选显式覆盖：body 传 `provider`/`model`。

## 6. 升级与回滚

```bash
# 升级：拉取新版本 → 增量迁移 → 重建 → 滚动重启
pnpm -F @hermesclaw/web exec prisma migrate deploy
pnpm -F @hermesclaw/web build && pm2 reload orrix   # 或容器滚动

# 包升级：安装记录保留 previousVersion；回滚接口
POST /api/industry-packs/<packId>/rollback
```

- 底座与发行版共用**同一主干**升级，禁止平行底座分支（single base trunk）。
- 行业包属于独立版本线，可按包回滚而不影响底座。

## 7. 构建产物说明

- `industry-packs/*/dist/`：`pnpm packs:build` 预编译产物（gitignore，随部署包分发）；
- `industry-packs/*/generated/`：包独立 Prisma Client（gitignore，构建机 `pnpm packs:generate` 生成）；
- `.keys/`：签名私钥（gitignore，绝不进入部署包/仓库）。
