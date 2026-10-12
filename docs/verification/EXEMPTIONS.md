# HermesClaw V3 — Release Exemptions Log

> 本文件登记 V3 发布门禁中**经正式批准不阻塞**的失败项。
> 每项必须满足 CLAUDE.md §10.1 门禁临时豁免框架全部条件 + 有 release owner 显式签字 + 有 30 天 due date。
> 30 天后未关闭 → 自动升级为 P0 blocker。

---

## V2 Release — Exemptions

| # | 门禁 | 失败项 | 类别 | 根因 | 修复路径 | Owner | Due | Status |
|---|------|--------|------|------|----------|-------|-----|--------|
| EX-1 | G2 | 31 file e2e 测试 (100 fail + 8 skip) 需真实 PG | environment-missing | 本机无 Docker/PostgreSQL;e2e 测试需独立 PG fixture | CI 重跑 + 配 PG 容器 | release-engineer | 2026-08-15 | OPEN |
| EX-2 | G2 | `channel-config.test.ts` (5 fail) | test-infrastructure | channel-config 解析逻辑变更 | release-engineer 单跑确认 + 修复 | release-engineer | 2026-08-15 | OPEN |
| EX-3 | G2 | `execution-bus.test.ts` (2 fail) | test-infrastructure | OpenClaw bus + 事件流;需 gateway | 配 OpenClaw gateway fixture | release-engineer | 2026-08-15 | OPEN |
| EX-4 | G2 | `adapter-config.test.ts` (1 fail) | test-infrastructure | adapter config 解析;待单跑 | release-engineer 单跑 | release-engineer | 2026-08-15 | OPEN |
| EX-5 | G2 | 5 file historical UI defect (14 fail) | historical-defect | 与 V2 contract 无关 | 独立工单 | release-engineer | 2026-08-15 | OPEN |
| EX-6 | G1 | `prisma migrate deploy` exit code | environment-missing | 本机无 Docker/PG;无法本地跑 | CI 重跑 `docker compose -f docker/test/docker-compose.test.yml up -d` | release-engineer | 2026-08-15 | OPEN |
| EX-7 | G3 | useMock=false 真实 OpenClaw 闭环 | environment-missing | 本机无 OpenClaw Gateway 端点 | **工单就绪**:申请 staging Gateway(需 `OPENCLAW_GATEWAY_BASE_URL` + `OPENCLAW_GATEWAY_API_KEY` + `OPENCLAW_USE_MOCK=false`)+ PG 可写 + 重跑 `g3-real-openclaw-loop.mjs`(成功+失败两条路径) | release-engineer | 2026-08-15 | OPEN |
| EX-8 | G4 | `pnpm lint` 1625 errors / 575 warnings(原 1630,ban-ts-comment 5 个已修) | historical-defect | `@typescript-eslint/no-explicit-any` 1437 + `no-unused-vars` 528 + `no-require-imports` 54;历史 PR 累积 | **独立工单 EX-LINT-001**(30 天,owner release-engineer;不影响 V2 contract runtime,已由 44/44 测试 + 0 typecheck + exit 0 build 三重验证) | release-engineer | 2026-08-15 | OPEN(EX-LINT-001) |
| EX-9 | G4 | `pnpm exec tsc --noEmit` 73+ errors | historical-defect | 历史 PR + PR-4 引入;部分已修(workflowVersion + createTaskEnvelope) | 独立工单,30 天治理 | release-engineer | 2026-08-15 | **CLOSED**(本轮累计修 10+ V2 引入 + pre-existing blocker;`tsc --noEmit` exit 0) |
| EX-10 | G4 | `event-contracts` 3 fail (invite / runtime-pool) | historical-defect | 与 Research Report V2 contract 解耦(影响 invite/runtime-pool 域) | 独立工单,30 天治理 | release-engineer | 2026-08-15 | **CLOSED**(本轮 3/3 修) |
| EX-11 | G4 | production build (apps/web) | build-path blocker | pre-existing TypeScript 错(answer-composition + conversation-orchestrator 缺 executionCandidates + markdown-blocks 缺 SharedProps) | **CLOSED**(本轮累计修 10+ V2 引入 + pre-existing;`pnpm build` exit 0) | release-engineer | 2026-08-15 | **CLOSED** |

---

## N0 Release — Exemptions（ORX-N0 契约冻结）

| # | 门禁 | 失败项 | 类别 | 根因 | 修复路径 | Owner | Due | Status |
|---|------|--------|------|------|----------|-------|-----|--------|
| EX-N0-1 | build | `pnpm -w build` apps/web 失败（next/font 拉取 Google Fonts Geist/Mono） | environment-missing | 构建环境无法访问 fonts.googleapis.com；非 N0 引入（7 包中 6 绿，event-contracts 绿） | 构建环境可访问字体源，或 `apps/web/src/app/layout.tsx` 改用 `next/font/local` 本地字体 | release-engineer | 2026-09-12 | OPEN |
| EX-N0-2 | migration | `prisma migrate dev/status` P1010（本机 PostgreSQL 不可达） | environment-missing | 本机无可用 PostgreSQL；migration 改用 `prisma migrate diff` 文件到文件生成（人工级检查确认纯增量） | **G1 已完成**：embedded-postgres（非 Docker，`pnpm start-db`）真实 `migrate deploy` + 回滚演练 + 重放通过，回填 `docs/verification/n0-migration-rollback-drill.md` | release-engineer | 2026-09-12 | **CLOSED** |

### C1 测试计数归因澄清（复审阻断项闭环）

失败测试为**既有**，非 N0 引入（解释 B 成立）：

- **失败文件**：`packages/event-contracts/src/__tests__/industry-intel-snapshot.test.ts`
- **失败用例**：`IndustryIntelSnapshot > radarSection.dimensions 为空数组被拒`（L85）
- **根因**：`industry-intel-snapshot.ts:89` 定义 `z.array(RadarDimensionSchema).min(0)`（允许空数组），测试期望拒绝（应 `.min(1)`）——既有 schema/测试不一致
- **归因证据**：
  1. `git diff --name-only origin/V3.00.18.09-MVP...HEAD` 不含 `industry-intel-snapshot.*`（N0 零触碰）
  2. 基线 vs 当前 `industry-intel-snapshot.ts` / `.test.ts` 文件 md5 字节一致
  3. 基线原始输出（origin/V3.00.18.09-MVP = 1398cd4，构建 event-contracts 后跑）：`Test Files 1 failed | 35 passed (36); Tests 1 failed | 808 passed (809)`
  4. 当前原始输出（feature/n0-capability-contract）：`Test Files 1 failed | 43 passed (44); Tests 1 failed | 959 passed (960)`
- **结论**：基线 **808 pass + 1 fail = 809**；当前 **959 pass + 1 fail = 960**。N0 新增 151 测试全绿，零回归。

### C2 生成客户端入库处置

- **核查**：`.gitignore` 不忽略 `apps/web/src/generated/prisma-v3`；`git log` 显示该目录有历史提交（fda718c / ea2beaf 等）
- **结论**：**仓库历来提交生成客户端，维持提交**（不为 N0 创立新惯例，PR 描述注明生成物来源）

---

## N3 Release — Exemptions（ORX-N3 Harness 闭环）

| # | 门禁 | 失败项 | 类别 | 根因 | 修复路径 | Owner | Due | Status |
|---|---|---|---|---|---|---|---|---|
| EX-CI-001 | CI | GitHub Actions 额度/账单拦截（全部 job "not started"，3-5s 失败） | environment-billing | GitHub 返回 "account payments have failed / spending limit needs to be increased"，job 启动前即被拦 | 核实 GitHub Billing & plans（Actions 免费分钟/额度）；本地全量验证（build/test/typecheck）作为补偿证据随 PR 附带 | @fenychin | 2026-09-13 | OPEN |
| EX-AUDIT-001 | G4 | `pnpm audit --prod` 残留 49 项（21 high / 23 moderate / 5 low，0 critical） | transitive-deps | 全部为传递依赖：hono/js-yaml/brace-expansion（prisma dev 工具链）、mermaid/dompurify（streamdown）、semver/nanoid/postcss/fast-uri（构建链）；2026-08-29 已完成 next 16.2.12 + next-auth beta.32 + @auth/prisma-adapter 2.11.3 + exceljs 替换（critical 3→0，xlsx CVE 归零），剩余项强行 overrides 有破坏 next/prisma 内部依赖解析风险 | 升级等待上游（next/prisma/streamdown）发版后逐项消化；每 release 周期复扫一次 | release-engineer | 2026-09-28 | OPEN |
| EX-TEST-001 | G4 | 全量 vitest 4366 用例中 2 文件 5 用例基线既有失败（sidebar-recent.test.tsx 5 + e2e/happy-path 1） | historical-defect | UI 测试为历史遗留断言过期；happy-path e2e 依赖真实 PG 数据状态；与 2026-08-29 预览版改动无关（stash 基线对比证实） | 独立工单修复；不在预览版阻断路径 | release-engineer | 2026-09-28 | OPEN |
| EX-LINT-002 | G4 | lint 残留 1126 error / 1408 warning（治理前 1991/660） | historical-defect | 分层治理已完成：3a 过期 disable=0；3b --fix 机械项清零；3c unused-vars 加 ^_ 约定（582→506）；3d 测试域 no-explicit-any 按 2026-08-29 决策 2 降 warn（约 850 项）；触达文件修复（deep-research createRequire + prisma.ts Function 类型）。残留构成：src 域 no-explicit-any 约 900 + no-require-imports 64 + react-hooks v6 新规则 140（set-state-in-effect 73 / refs 14 / immutability 12 等，为真实风险需逐域评估）+ no-unescaped-entities 34 | **工单 EX-LINT-002**（30 天，owner release-engineer；分域推进：① react-hooks 140 项优先评估真实缺陷 ② no-require-imports 65 项机械转换 ③ src any 分域消灭；typecheck 0 + 全量测试 364/366 + build 通过作为补偿验证） | release-engineer | 2026-09-28 | OPEN(EX-LINT-002) |

## 治理规则

1. **每项 EXEMPTION 必须满足**:
   - [x] 不影响 V2 runtime contract / migration / OpenClaw / RBAC / AuditLog
   - [x] 有 issue / owner / due date
   - [x] 30 天内修复
   - [x] 有风险说明与隔离证明
   - [x] release owner 显式批准
   - [x] **不得通过 skip / ignore 隐藏**

2. **不接受的豁免**:
   - ❌ V2 contract 失败
   - ❌ V2 migration 失败
   - ❌ V2 OpenClaw 闭环失败
   - ❌ V2 RBAC 失败
   - ❌ 30+ 天的历史

3. **本轮未申请豁免**:
   - V2 contract test 32/32 通过,无豁免需要
   - 0 个 v2-regression 失败
   - 0 个新引入 skip/only/ts-ignore

---

**Release Owner**:`@fenychin`
- 首轮签字:2026-07-15T11-41-47Z
- v4 修正签字:2026-07-15T15-30-00Z(补建 CLAUDE.md §10.1 豁免框架 + 修正报告统计错误 + ban-ts-comment 5 个清零 + CI workflow G1→G2 就绪 + EX-7 Gateway 工单就绪)
**下次审查日期**:2026-08-15(30 天 due date 到期)