# ORRIX OS 底座 v1.0.0-draft（Draft PR：orrix-os → main）

> 本 PR 将 **ORRIX OS 底座**从 `V3.00.24.20-Beta` 基线演进为行业无关、可扩展的 AI 数据员工操作系统底座。
> 生产主线 `main` / `V3.00.24.20-Beta` 未被修改；本分支为独立交付分支，**未经批准不合并、不部署**。

## 1. 交付范围（B1 → B9，全部提交已推送）

| 批次 | 内容 | 提交/标签 |
|---|---|---|
| B1-B2 | SPEC 冻结、契约冻结（`CONTRACT_VERSION`/`OS_API_VERSION`）、分支基线 | `8ab21b82` / `ba75c92e` / SPEC `a06f86c9` |
| B3.1-B3.2 | 包数据访问（ADR-041）、通用 pack-runtime、content-factory 数据/服务层与写链路 | `64489af7` / `dd1eecc5` / `96d66afd` / `988febd9` / `f535bc12` / `fc2e8e63` / `7692a225` / `3a3a3795` / `f276024d` |
| B3.3-B3.5 | industry-intelligence 包、marketing 资产下线、应用层行业债清零（strict 0/822） | `09cfb57f` / `dd49875d` / `0aa0043d` |
| B4 | 迁移基线 `0001_orrix_os_init`（148 model / 6 可靠性模型，102 条行业迁移收敛） | `9bbf9d4d` · `b4-migration-baseline` |
| B5 | 安装器硬化：Ed25519 manifest 签名 + 安装幂等 + `check:pack-boundary` | `b91b38a0` · `b5-installer-hardening` |
| B6 | LLM Gateway：Provider 中立端点 + 候选路由/健康回退 + API | `dfcb510b` · `b6-llm-gateway` |
| B7 | ORRIX OS 品牌/Logo、README + docs/orrix、品牌门禁扩围 | `40f8c537` · `b7-brand-docs` |
| B8 | 官方包兼容矩阵 1.0.0-1.9.9、包健康度、outbox/dead-letter 服务与安装接线 | `5d098329` · `b8-official-packs` |
| B9 | 全量验收绿灯 + 验收报告 | `95984a8b` · `b9-acceptance` |

## 2. 关键变更

### 2.1 底座瘦身（行业无关）
- 删除外贸/内容工厂/marketing 的底座内业务实现（269+63 文件、35 个 CF model、Inquiry/Quotation/ExchangeRate 等），Prisma 181 → **148 model**。
- 行业能力全部迁入 **Industry Pack**：`foreign-trade`（3 表）、`content-factory`（35 表）、`industry-intelligence`（1 表）。
- 应用层 `app/api + lib/server` 行业字面量 strict 扫描 **0 命中 / 822 文件**（门禁化）。

### 2.2 插件运行时（Pack Runtime）
- manifest `operations[]` 白名单 + 通用路由 `/api/pack-runtime/[packId]/[operation]`。
- 包独立 PostgreSQL schema（`pack_<id>`）+ 独立 Prisma Client；宿主注入 `PackRuntimeContext`（db/audit/llm/approval/receipt）。
- `packs:generate` / `packs:build`（dist 预编译）/ `packs:seed` / `packs:e2e`（真实 PG）。
- **Ed25519 清单签名**：`manifest.sig.json`（对 manifest.yaml 原始字节 SHA-256 签名）；`ORRIX_PACK_SIGNATURE_MODE=off|warn|require`；信任源 env / trusted-keys.json / DB `PackSigningKey`。
- 安装幂等（`Idempotency-Key` + `IdempotencyKey` 表）、安装记录持久化签名信息、`check:pack-boundary` 门禁。

### 2.3 治理与可靠性
- 新增 6 个可靠性模型：`PackSigningKey` / `PackDataRecord` / `ModelProviderConfig` / `OperationOutbox` / `IdempotencyKey` / `DeadLetterJob`；outbox 安装事件接线与死信服务。
- LLM Gateway：DB 端点优先 + 内置 `selectModel` 回退；按 priority/health 路由；失败自动回退并回写健康；`/api/llm-gateway/{providers,complete,health}`。

### 2.4 品牌与文档
- `BRAND.product → ORRIX OS`、Logo、README、`docs/orrix/{terminology,deployment,operations,security}`、`.env.example`。
- `check:brand` 扩围为 UI + 对外文档双扫描。

## 3. 验收证据（B9）

| 项目 | 结果 |
|---|---|
| `@orrix/agent-os` 全量 | ✅ 104 files / **1,788 tests** |
| `apps/web` 全量（真实 PG） | ✅ 435 files / **5,142 tests（5,141 passed / 1 skipped / 0 failed / 0 errors）** |
| 真实 PG e2e | ✅ `packs:e2e` + `packs:e2e:content` |
| tsc / build | ✅ 0 error / `next build` 成功 |
| 门禁 | ✅ boundaries、industry-agnostic（packages+app strict）、base-standalone、pack-boundary、brand、packs:typecheck、prisma validate |
| 报告 | `docs/verification/B9-verification-report.md` |

## 4. 部署/升级注意事项（合并前必须知悉）

1. **迁移基线变更**：旧库迁移历史收敛为 `0001_orrix_os_init`（148 表）。全新库 `prisma migrate deploy`；存量库升级需按 `docs/spec/b4-migration-matrix` 说明评估（B4 README）。
2. **行业包需重新签名**：manifest 兼容区间已收敛为 `1.0.0-1.9.9`，基线包已重签（keyId `orrix-dev-2026`，**生产必须替换为企业自有密钥**）。
3. **环境变量**：`ORRIX_PACK_SIGNATURE_MODE=require`（生产建议）、`ORRIX_PACK_SCHEMA_PROVISION=1`、`DEFAULT_INDUSTRY_PACK_ID`（可选）、Provider Keys。
4. **包构建产物**：部署需先 `pnpm packs:build` / `packs:generate`；`dist/`、`generated/` 不入库。
5. **无生产影响**：本 PR 仅改 `orrix-os` 分支；`main` / `V3.00.24.20-Beta` 保持 `2b53c755` / `63b96746`，未部署。

## 5. Review 指引

- 架构与契约：`SPEC.md`（§5.5 包端点、§7.2 包运行时、§8 安全）
- 迁移：`prisma/migrations/0001_orrix_os_init` + `prisma/migrations/README.md`
- 包示例：`industry-packs/content-factory`（35 表，完整 manifest/DDL/runtime）
- 门禁脚本：`scripts/{industry-agnostic,app-industry-agnostic,base-standalone,brand-leak,brand-docs,pack-boundary}*`
- 验收报告：`docs/verification/B9-verification-report.md`

## 6. 已知延后项（不影响本 PR 验收）

- outbox 批量消费者（cron/worker）与死信处置 UI（B10 后迭代）。
- 第三方可执行包代码的进程沙箱（Phase 2）。
- 包管理页后续可继续增强日志/图表；当前已展示 operations/schema/签名健康度。

## 7. 决策：暂不合并，继续双轨（2026-10-22）

- PR #61 保持 **Draft / 不合并**；生产 V3.00.24.20-Beta 与 orrix-os 继续双轨运行。
- 双轨同步规范：[docs/orrix/base-sync-protocol.md](../orrix/base-sync-protocol.md)（A/B/C 分类、生产 → ORRIX 流程、DoD、同步日志模板）。
- 新增硬门禁：pnpm check:sync-log —— 触碰 A 类共通核路径必须登记 docs/spec/base-sync-log.md；PR 模板增加 Sync-Impact 必填字段。
- 生产分支与 main 保持未改动；合并时机与发布节奏由 owner 决策。
