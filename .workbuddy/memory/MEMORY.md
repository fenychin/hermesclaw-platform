# HermesClaw-v3 项目长期记忆

## 项目定位
HermesClaw-v3 是面向中小企业的 AI 数字员工操作系统，pnpm monorepo（pnpm 11.5.2 + Turborepo）。
当前版本: V3.44.02-dev（2026-07-09）。

## 三域架构
- Hermes Control Kernel (`packages/hermes-kernel`) — 控制内核（意图/规划/记忆/策略/治理/进化/预算）
- OpenClaw Execution Runtime (`packages/openclaw-adapter`) — 执行运行时（渠道/连接器/浏览器自动化，4 引擎）
- Industry Pack Layer (`industry-packs/`) — 行业插件（foreign-trade v1.2.0 含 src/，industry-intelligence-v2 v2.0.0 纯声明式）

## 关键数字（2026-07-11 核实）
- Prisma: 95 模型 / 9 枚举 / 13 种子脚本 / 20 迁移，schema provider=postgresql，client 输出 apps/web/src/generated/prisma-v3/
- event-contracts: 33 契约文件 / 27 测试，CONTRACT_VERSION="1.0.0"
- apps/web/src/lib/server/: 根目录 83 个 .ts 文件
- API 路由: 60+ 顶层路由
- Zustand stores: 15 个
- openclaw 浏览器引擎: 4 个（playwright-stealth / playwright-core / patchright / static）

## 开发约定
- API 路由 ≤40 行（薄门卫原则），ROUTE_CONVENTION.md
- 沙盒进程（端口 3001）使用相对路径，禁用 @/ 别名
- Next.js 只加载 apps/web/.env.local，不加载根 .env
- 生产模式推荐 `next build && next start` 根治 dev 冷编译问题
- 修改 packages/ 后必须 build + 重启 dev server
- Prisma schema 改动后：`prisma db push` 同步 DB + `pnpm --filter @hermesclaw/web db:generate` 重建客户端（`migrate dev` 不可用，因迁移 `20260706140000_m11_incident_field_recovery` shadow DB 引用不存在的 RuntimeIncident 表）

## 核心治理文档
- AGENTS.md — 最高规则（不可被 AI 自动修改）
- CLAUDE.md — 工程说明（含 UIRR 五层流程 §16、性能优化实战 §11-§15）
- CODE_WIKI.md — 代码 Wiki（2026-07-10 已更新至 3.44.02-dev）
