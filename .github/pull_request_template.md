## 变更摘要

<!-- 一句话说明改了什么、为什么 -->

## Sync-Impact（双轨同步，必填）

- [ ] **A. 共通核**（`packages/agent-os/**`、`apps/web/src/lib/server/**`、`prisma/schema.prisma`、迁移、门禁脚本）→ **必须登记 `docs/spec/base-sync-log.md`**
- [ ] **B. 行业包**（`industry-packs/**`、`prisma/packs/**`）→ 不得写入底座
- [ ] **C. 发行配置**（品牌/部署/签名密钥）→ 不进底座代码
- [ ] **None**（纯文档/测试/依赖）

| 字段 | 内容 |
|---|---|
| 生产对应 commit/PR | |
| ORRIX 对应 commit | |
| 迁移影响 | 无 / 新增 `0002_xxx`（映射说明） |
| 契约影响 | 无 / `OS_API_VERSION` / `CONTRACT_VERSION` / manifest 兼容区间（是否重签） |
| 签名影响 | 无 / manifest 已重签（keyId） |
| 同步方向 | 生产 → ORRIX / ORRIX → 生产 / 双向 / 不适用 |

## 门禁结果

- [ ] `pnpm -F @orrix/agent-os test`
- [ ] `pnpm -F @hermesclaw/web exec vitest run`
- [ ] `pnpm packs:e2e && pnpm packs:e2e:content`
- [ ] `tsc --noEmit` + `next build`
- [ ] `check:boundaries` / `check:industry-agnostic` / `app strict` / `check:base-standalone` / `check:pack-boundary` / `check:brand` / `packs:typecheck`
- [ ] `pnpm check:sync-log`

## 风险与回滚

<!-- 影响面、部署注意、回滚方式；生产部署是否已人工批准 -->

## 关联

- [ ] 同步协议：`docs/orrix/base-sync-protocol.md`
- [ ] 同步日志：`docs/spec/base-sync-log.md`
- [ ] 验收报告（如适用）：`docs/verification/`
