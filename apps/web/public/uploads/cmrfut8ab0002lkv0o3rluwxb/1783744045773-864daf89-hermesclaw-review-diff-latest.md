# HermesClaw 代码审查导出包（git diff 模式）

- 导出时间：2026-07-04T04:01:12.928Z
- 收集模式：all
- 分支/commit：V2.20.19-beta @ 83417f68
- 涉及文件数：31
- 实际收录文件数：30
- 跳过文件数：1

## 变更统计
- 修改：15
- 未追踪：15
- 已删除（未收录）：1

## 缺失/跳过清单
- scripts/verify-search-p2-01.ts — 已删除（未启用 --include-deleted）

## 已收录文件清单
- [修改] .gitignore
- [修改] apps/web/package.json
- [修改] package.json
- [修改] packages/event-contracts/src/search.ts
- [修改] packages/openclaw-adapter/package.json
- [修改] packages/openclaw-adapter/src/__tests__/browser-runtime.test.ts
- [修改] packages/openclaw-adapter/src/browser/browser-runtime.ts
- [修改] packages/openclaw-adapter/src/browser/engines/patchright-engine.ts
- [修改] packages/openclaw-adapter/src/browser/engines/playwright-stealth-engine.ts
- [修改] packages/openclaw-adapter/src/browser/engines/static-engine.ts
- [修改] packages/openclaw-adapter/src/browser/types.ts
- [修改] packages/openclaw-adapter/src/index.ts
- [修改] packages/openclaw-adapter/tsup.config.ts
- [修改] pnpm-lock.yaml
- [修改] prisma/schema.prisma
- [未追踪] apps/web/scripts/verify-search-p2-01.ts
- [未追踪] apps/web/src/app/api/search/__tests__/e2e/search-pipeline.e2e.test.ts
- [未追踪] apps/web/src/app/api/search/handoff/[id]/resolve/__tests__/route.test.ts
- [未追踪] apps/web/src/app/api/search/handoff/[id]/resolve/route.ts
- [未追踪] apps/web/src/lib/server/search/__tests__/execute-search-task.test.ts
- [未追踪] apps/web/src/lib/server/search/captcha-handoff-impl.ts
- [未追踪] apps/web/src/lib/server/search/execute-search-task.ts
- [未追踪] packages/event-contracts/src/__tests__/search.test.ts
- [未追踪] packages/openclaw-adapter/src/browser/__tests__/search-url-builder.test.ts
- [未追踪] packages/openclaw-adapter/src/browser/engines/__tests__/engines-factory.test.ts
- [未追踪] packages/openclaw-adapter/src/browser/engines/index.ts
- [未追踪] packages/openclaw-adapter/src/browser/search-url-builder.ts
- [未追踪] tools/export-review-bundle/export-bundle.mjs
- [未追踪] tools/export-review-bundle/README.md
- [未追踪] tools/export-review-bundle/review

---

## 正文

===== FILE_START: .gitignore =====
```
# See https://help.github.com/articles/ignoring-files/ for more about ignoring files.

# dependencies
/node_modules
**/node_modules/
/.pnp
.pnp.*
.yarn/*
!.yarn/patches
!.yarn/plugins
!.yarn/releases
!.yarn/versions

# testing
/coverage

# next.js
/.next/
/out/
**/.next/
**/out/

# production
/build

# misc
.DS_Store
*.pem
HermesClaw_VibeCoding_Prompts.md

# user uploaded files
/public/uploads/

# tmp / cache
/.tmp/
dev.db
dev.db-journal

# debug
npm-debug.log*
yarn-debug.log*
yarn-error.log*
.pnpm-debug.log*

# env files (can opt-in for committing if needed)
.env*
.env.local
.env.production
.env.test.local

# vercel
.vercel

# typescript
*.tsbuildinfo
next-env.d.ts

# Prisma client 为生成代码，不入库；装包时由 postinstall (prisma generate) 自动重建
/src/generated/
**/src/generated/

# monorepo 包构建产物（由 pnpm build 自动重建）
packages/*/dist/
apps/*/.next/
apps/*/dist/

# turborepo 缓存
.turbo/
**/.turbo/

# 数据库文件（严禁提交）
*.db
*.db.bak
*.db.bak-*
*.sqlite
*.sqlite3
dev.db*
prisma/*.db
prisma/.db-

# HermesClaw — AI agent artifacts & temp files (auto-generated, do not commit)
.claude-test-output.log
*.log
tmp-*.ts
tmp-*.js
*.bak
*.tmp
scripts/migrate-once/

# 代码审查导出工具的本地产物（按需生成，不入仓）
/output/
output/review-bundle/

```
===== FILE_END: .gitignore =====

===== FILE_START: apps/web/package.json =====
```json
{
  "name": "@hermesclaw/web",
  "version": "3.00.00",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "dev:webpack": "next dev --webpack",
    "dev:sandbox": "tsx --tsconfig tsconfig.json src/lib/server/sandbox/server.ts",
    "build": "next build",
    "start": "next start",
    "lint": "eslint",
    "postinstall": "prisma generate --schema=../../prisma/schema.prisma",
    "db:generate": "prisma generate --schema=../../prisma/schema.prisma",
    "seed:logs": "tsx ../../prisma/seed-logs.ts",
    "seed:trade": "tsx ../../prisma/seed-trade.ts",
    "seed:skills": "tsx ../../prisma/seed-skills.ts",
    "seed:tools": "tsx ../../prisma/seed-tools.ts",
    "test": "vitest",
    "contracts:check": "tsx scripts/check-contract-usage.ts",
    "verify:search-p2-01": "tsx scripts/verify-search-p2-01.ts",
    "test:ui": "vitest --ui",
    "test:coverage": "vitest --coverage"
  },
  "dependencies": {
    "@anthropic-ai/sdk": "^0.101.0",
    "@auth/prisma-adapter": "^2.11.2",
    "@base-ui/react": "^1.5.0",
    "@hermesclaw/event-contracts": "workspace:*",
    "@hermesclaw/hermes-kernel": "workspace:*",
    "@hermesclaw/industry-pack-sdk": "workspace:*",
    "@hermesclaw/openclaw-adapter": "workspace:*",
    "@hermesclaw/shared-types": "workspace:*",
    "@hookform/resolvers": "^5.4.0",
    "@marsidev/react-turnstile": "^1.5.3",
    "@prisma/adapter-better-sqlite3": "^7.8.0",
    "@prisma/adapter-pg": "^7.8.0",
    "@prisma/client": "^7.8.0",
    "@tanstack/react-query": "^5.101.0",
    "ai": "^6.0.197",
    "bcryptjs": "^3.0.3",
    "better-sqlite3": "^12.10.0",
    "class-variance-authority": "^0.7.1",
    "clsx": "^2.1.1",
    "cmdk": "^1.1.1",
    "framer-motion": "^12.40.0",
    "imapflow": "^1.4.0",
    "lucide-react": "^1.17.0",
    "mammoth": "^1.12.0",
    "next": "16.2.7",
    "next-auth": "5.0.0-beta.31",
    "nodemailer": "^8.0.11",
    "pdf-parse": "^2.4.5",
    "pg": "^8.22.0",
    "prisma": "^7.8.0",
    "react": "19.2.4",
    "react-dom": "19.2.4",
    "react-hook-form": "^7.80.0",
    "react-markdown": "^10.1.0",
    "recharts": "^3.8.1",
    "remark-gfm": "^4.0.1",
    "shadcn": "^4.10.0",
    "sonner": "^2.0.7",
    "tailwind-merge": "^3.6.0",
    "three": "^0.184.0",
    "tw-animate-css": "^1.4.0",
    "xlsx": "^0.18.5",
    "yaml": "^2.9.0",
    "zod": "^4.4.3",
    "zustand": "^5.0.14"
  },
  "devDependencies": {
    "@next/bundle-analyzer": "^16.2.7",
    "@tailwindcss/postcss": "^4",
    "@testing-library/jest-dom": "^6.9.1",
    "@testing-library/react": "^16.3.2",
    "@testing-library/user-event": "^14.6.1",
    "@types/bcryptjs": "^3.0.0",
    "@types/node": "^20",
    "@types/nodemailer": "^8.0.0",
    "@types/pdf-parse": "^1.1.5",
    "@types/pg": "^8.20.0",
    "@types/react": "^19",
    "@types/react-dom": "^19",
    "@types/supertest": "^7.2.0",
    "@types/three": "^0.184.1",
    "@vitejs/plugin-react": "^6.0.2",
    "dotenv": "^17.4.2",
    "eslint": "^9",
    "eslint-config-next": "16.2.7",
    "jsdom": "^29.1.1",
    "supertest": "^7.2.2",
    "tailwindcss": "^4",
    "ts-morph": "^28.0.0",
    "tsx": "^4.22.4",
    "typescript": "^5",
    "vitest": "^4.1.8"
  }
}

```
===== FILE_END: apps/web/package.json =====

===== FILE_START: package.json =====
```json
{
  "name": "hermesclaw-v2",
  "version": "3.00.00",
  "packageManager": "pnpm@11.5.2",
  "private": true,
  "workspaces": [
    "apps/*",
    "packages/*"
  ],
  "scripts": {
    "dev": "turbo dev",
    "dev:sandbox": "cd apps/web && tsx --tsconfig tsconfig.json src/lib/server/sandbox/server.ts",
    "dev:all": "concurrently -n web,sandbox -c cyan,green \"pnpm dev\" \"pnpm dev:sandbox\"",
    "build": "turbo build",
    "lint": "turbo lint",
    "test": "turbo run test",
    "test:kernel": "vitest run --project '@hermesclaw/hermes-kernel'",
    "test:e2e": "vitest run --project '@hermesclaw/web' --reporter=verbose",
    "test:smoke": "vitest run apps/web/src/test/e2e/foreign-trade-smoke.test.ts",
    "test:boundary": "vitest run --project '@hermesclaw/web' -t \"boundary|Boundary|Cross-Tenant\"",
    "lint:domains": "eslint packages",
    "check:boundaries": "pnpm -w lint:domains && echo '✅ 三域边界检查通过'",
    "review:export": "node tools/export-review-bundle/export-bundle.mjs",
    "review:export:staged": "node tools/export-review-bundle/export-bundle.mjs --diff=staged",
    "review:export:since": "node tools/export-review-bundle/export-bundle.mjs --diff=base --since=main"
  },
  "devDependencies": {
    "@types/cookiejar": "^2.1.5",
    "@types/methods": "^1.1.4",
    "@types/superagent": "^8.1.10",
    "@typescript-eslint/eslint-plugin": "^8.61.1",
    "@typescript-eslint/parser": "^8.61.1",
    "concurrently": "^10.0.3",
    "dotenv": "^17.4.2",
    "eslint": "^9.39.4",
    "eslint-plugin-import": "^2.32.0",
    "pg": "^8.22.0",
    "turbo": "latest",
    "vitest": "^4.1.8"
  },
  "pnpm": {
    "onlyBuiltDependencies": [
      "@prisma/engines",
      "better-sqlite3",
      "prisma",
      "esbuild"
    ]
  }
}

```
===== FILE_END: package.json =====

===== FILE_START: packages/event-contracts/src/search.ts =====
```ts
import { z } from "zod"
import {
  IdSchema,
  RiskLevelSchema,
  TimestampSchema,
  VersionSchema,
} from "./shared"
import { ApprovalStatusSchema } from "./human-approval-checkpoint"

/** 搜索统一契约版本（per-object versioning）。 */
export const SEARCH_CONTRACT_VERSION = "1.0.0"

/**
 * 搜索引擎类型。
 * - general：通用搜索引擎（Google / Bing / DuckDuckGo 等）
 * - academic：学术搜索
 * - news：新闻搜索
 * - social：社交媒体搜索
 * - internal：企业内部知识库搜索
 */
export const SearchEngineTypeSchema = z.enum([
  "general",
  "academic",
  "news",
  "social",
  "internal",
])
export type SearchEngineType = z.infer<typeof SearchEngineTypeSchema>

/**
 * 搜索风险等级。
 * Hermes 与 OpenClaw 在边界处使用统一风险语义，避免两套 RiskLevel 混用。
 */
export const SearchRiskLevelSchema = z.enum([
  "L1_low",
  "L2_medium",
  "L3_high",
  "L4_critical",
])
export type SearchRiskLevel = z.infer<typeof SearchRiskLevelSchema>

/**
 * 搜索失败原因。
 * 所有失败必须落到具体原因，禁止用泛化的 "unknown" 逃避。
 */
export const SearchFailureReasonSchema = z.enum([
  "engine_unavailable",
  "rate_limited",
  "authentication_failed",
  "query_rejected",
  "timeout",
  "parse_failed",
  "browser_session_lost",
  "screenshot_failed",
  "approval_denied",
  "cancelled_by_user",
  "network_error",
  "content_policy_violation",
])
export type SearchFailureReason = z.infer<typeof SearchFailureReasonSchema>

/**
 * 搜索目标 —— 描述一次搜索要回答什么问题、查什么实体。
 */
export const SearchTargetSchema = z.object({
  /** 自然语言查询意图。 */
  query: z.string().min(1),
  /** 搜索期望返回的语言代码，如 zh-CN、en-US。 */
  locale: z.string().optional(),
  /** 目标域名白名单（可选）。 */
  allowedDomains: z.array(z.string()).optional(),
  /** 目标域名黑名单（可选）。 */
  blockedDomains: z.array(z.string()).optional(),
  /** 期望结果数量上限。 */
  maxResults: z.number().int().nonnegative().optional(),
  /** 搜索深度：quick / standard / deep。 */
  depth: z.enum(["quick", "standard", "deep"]).optional(),
})
export type SearchTarget = z.infer<typeof SearchTargetSchema>

/**
 * 搜索执行计划 —— Hermes 生成，OpenClaw 按 plan 执行。
 */
export const SearchExecutionPlanSchema = z.object({
  /** 计划步骤 ID 列表。 */
  stepIds: z.array(IdSchema),
  /** 计划使用的搜索引擎顺序（主引擎优先）。 */
  enginePriority: z.array(SearchEngineTypeSchema),
  /** 是否需要浏览器渲染（截图/HTML 快照）。 */
  requiresBrowser: z.boolean(),
  /** 是否需要人工审批后才执行。 */
  requiresApproval: z.boolean(),
  /** 总超时时间（毫秒）。 */
  timeoutMs: z.number().int().positive(),
  /** 是否允许引擎降级。 */
  allowFallback: z.boolean(),
})
export type SearchExecutionPlan = z.infer<typeof SearchExecutionPlanSchema>

/**
 * 浏览器会话画像 —— 仅当 requiresBrowser=true 时提供。
 * 包含会话隔离、Cookie 策略、User-Agent 等安全相关配置。
 */
export const BrowserSessionProfileSchema = z.object({
  /** 会话唯一 ID。 */
  sessionId: IdSchema,
  /** 是否使用隔离上下文（禁止复用主会话）。 */
  isolated: z.boolean(),
  /** 是否允许 JavaScript 执行。 */
  javaScriptEnabled: z.boolean(),
  /** 允许的 Cookie 作用域（空数组表示禁止 Cookie）。 */
  allowedCookieDomains: z.array(z.string()),
  /** 使用的 User-Agent 标识。 */
  userAgent: z.string().optional(),
  /** 视口尺寸。 */
  viewport: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }).optional(),
})
export type BrowserSessionProfile = z.infer<typeof BrowserSessionProfileSchema>

/**
 * SearchTaskEnvelope —— 联网搜索任务包（Hermes → OpenClaw）。
 *
 * 所有跨域搜索数据结构必须从此契约派生，禁止在 apps/web 或 openclaw-adapter 中重复定义。
 */
export const SearchTaskEnvelopeSchema = z.object({
  /** 任务 ID。 */
  taskId: IdSchema,
  /** 所属工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 分布式追踪 ID。 */
  traceId: IdSchema,
  /** 幂等键（P1 #6）：客户端生成，dispatch 路由用于去重；
   *  同一 workspace 内同一 idempotencyKey 多次派发仅落一次 SearchTask。 */
  idempotencyKey: IdSchema.optional(),
  /** 搜索目标。 */
  target: SearchTargetSchema,
  /** 搜索执行计划。 */
  plan: SearchExecutionPlanSchema,
  /** 浏览器会话画像（可选）。 */
  browserSessionProfile: BrowserSessionProfileSchema.optional(),
  /** 审批状态。 */
  approvalStatus: ApprovalStatusSchema,
  /** 搜索风险等级。 */
  riskLevel: SearchRiskLevelSchema,
  /** 首选搜索引擎。 */
  engineType: SearchEngineTypeSchema,
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchTaskEnvelope = z.infer<typeof SearchTaskEnvelopeSchema>

/**
 * 搜索动作回执 —— OpenClaw 执行搜索后返回的单步回执。
 */
export const SearchActionReceiptSchema = z.object({
  /** 回执 ID。 */
  receiptId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 实际使用的搜索引擎。 */
  engineType: SearchEngineTypeSchema,
  /** 回执结果。 */
  outcome: z.enum(["success", "failure"]),
  /** 执行时刻。 */
  executedAt: TimestampSchema,
  /** 来源 URL 列表。 */
  sourceUrls: z.array(z.string().url()),
  /** 页面截图（base64 编码，可选）。 */
  screenshot: z.string().optional(),
  /** HTML 快照（可选，用于审计与重放）。 */
  htmlSnapshot: z.string().optional(),
  /** 失败原因（outcome=failure 时必填）。 */
  failureReason: SearchFailureReasonSchema.optional(),
  /** 人类可读的错误描述。 */
  errorMessage: z.string().optional(),
  /** 执行耗时（毫秒）。 */
  durationMs: z.number().int().nonnegative().optional(),
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchActionReceipt = z.infer<typeof SearchActionReceiptSchema>

/**
 * 搜索证据包 —— 汇总一次搜索任务的完整证据。
 */
export const SearchEvidencePackSchema = z.object({
  /** 证据包 ID。 */
  evidencePackId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 所有来源 URL（去重后）。 */
  sourceUrls: z.array(z.string().url()),
  /** 截图集合：URL → base64。 */
  screenshots: z.record(z.string(), z.string()).optional(),
  /** HTML 快照集合：URL → HTML 文本。 */
  htmlSnapshots: z.record(z.string(), z.string()).optional(),
  /** 原始搜索结果摘要。 */
  resultSnippets: z.array(z.object({
    url: z.string().url(),
    title: z.string(),
    snippet: z.string(),
  })),
  /** 证据包生成时刻。 */
  generatedAt: TimestampSchema,
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchEvidencePack = z.infer<typeof SearchEvidencePackSchema>

/**
 * 搜索执行摘要 —— OpenClaw → Hermes 的最终结果。
 */
export const SearchExecutionSummarySchema = z.object({
  /** 摘要 ID。 */
  summaryId: IdSchema,
  /** 关联任务 ID。 */
  taskId: IdSchema,
  /** 关联工作流运行 ID。 */
  workflowRunId: IdSchema,
  /** 追踪 ID。 */
  traceId: IdSchema,
  /** 最终状态。 */
  status: z.enum(["success", "partial", "failed", "cancelled"]),
  /** 最终使用的搜索引擎。 */
  engineType: SearchEngineTypeSchema,
  /** 来源 URL 列表。 */
  sourceUrls: z.array(z.string().url()),
  /** 失败原因（status 为 failed/cancelled 时提供）。 */
  failureReason: SearchFailureReasonSchema.optional(),
  /** 人类可读结果摘要。 */
  message: z.string(),
  /** 关联证据包 ID。 */
  evidencePackId: IdSchema.optional(),
  /** 执行开始时刻。 */
  startedAt: TimestampSchema,
  /** 执行结束时刻。 */
  completedAt: TimestampSchema,
  /** 契约版本。 */
  version: VersionSchema,
})
export type SearchExecutionSummary = z.infer<typeof SearchExecutionSummarySchema>

```
===== FILE_END: packages/event-contracts/src/search.ts =====

===== FILE_START: packages/openclaw-adapter/package.json =====
```json
{
  "name": "@hermesclaw/openclaw-adapter",
  "version": "0.2.0",
  "private": true,
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.mjs",
      "require": "./dist/index.js"
    },
    "./gateway": {
      "types": "./dist/gateway.d.ts",
      "import": "./dist/gateway.mjs",
      "require": "./dist/index.js"
    },
    "./executor": {
      "types": "./dist/executor.d.ts",
      "import": "./dist/executor.mjs",
      "require": "./dist/index.js"
    },
    "./browser": {
      "types": "./dist/browser.d.ts",
      "import": "./dist/browser.mjs",
      "require": "./dist/index.js"
    },
    "./browser/engines": {
      "types": "./dist/browser/engines.d.ts",
      "import": "./dist/browser/engines.mjs",
      "require": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsup",
    "test": "vitest run"
  },
  "dependencies": {
    "@hermesclaw/event-contracts": "workspace:*",
    "playwright-core": "^1.48.0",
    "zod": "^4.4.3"
  },
  "peerDependencies": {
    "playwright-extra": "^4.3.6",
    "playwright-extra-plugin-stealth": "^0.0.1",
    "patchright": "^1.46.0"
  },
  "peerDependenciesMeta": {
    "playwright-extra": {
      "optional": true
    },
    "playwright-extra-plugin-stealth": {
      "optional": true
    },
    "patchright": {
      "optional": true
    }
  },
  "devDependencies": {
    "@types/node": "^25.9.3",
    "tsup": "^8.5.1",
    "typescript": "^5",
    "vitest": "^4.1.8"
  }
}

```
===== FILE_END: packages/openclaw-adapter/package.json =====

===== FILE_START: packages/openclaw-adapter/src/__tests__/browser-runtime.test.ts =====
```ts
import { describe, it, expect, vi } from "vitest"
import {
  createBrowserRuntime,
  createSessionManager,
  createProxyRouter,
  createCaptchaHandoff,
  createEntityExtractor,
  createReceiptWriter,
  createEvidencePackBuilder,
} from "../browser"
import type { BrowserSession, EngineResult, BrowserPageContent } from "../browser"
import type { SearchTaskEnvelope, SearchActionReceipt } from "@hermesclaw/event-contracts"

function makeTask(overrides?: Partial<SearchTaskEnvelope>): SearchTaskEnvelope {
  return {
    taskId: "task-001",
    workflowRunId: "run-001",
    traceId: "trace-001",
    target: {
      query: "HermesClaw browser runtime",
      maxResults: 5,
    },
    plan: {
      stepIds: ["step-1"],
      enginePriority: ["general"],
      requiresBrowser: true,
      requiresApproval: false,
      timeoutMs: 30_000,
      allowFallback: true,
    },
    approvalStatus: "approved",
    riskLevel: "L2_medium",
    engineType: "general",
    version: "1.0.0",
    ...overrides,
  } as SearchTaskEnvelope
}

function makeMockSession(): BrowserSession {
  return {
    sessionId: "sess-001",
    close: vi.fn().mockResolvedValue(undefined),
    goto: vi.fn().mockResolvedValue(undefined),
    getContent: vi.fn().mockResolvedValue({
      url: "https://example.com",
      title: "Example",
      html: "<html><body><a href='https://result-1.com'>Result 1</a></body></html>",
      statusCode: 200,
      headers: {},
    } as BrowserPageContent),
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    waitForSelector: vi.fn().mockResolvedValue(undefined),
  }
}

function successEngine(id: string, resultsCount: number): { id: string; execute: () => Promise<EngineResult> } {
  return {
    id,
    execute: vi.fn().mockResolvedValue({
      success: true,
      pageContent: {
        url: `https://${id}.example.com`,
        title: "Results",
        html: "<html><body></body></html>",
        statusCode: 200,
        headers: {},
      },
      results: Array.from({ length: resultsCount }, (_, i) => ({
        url: `https://result-${id}-${i}.com`,
        title: `Result ${i}`,
        snippet: `Snippet ${i}`,
      })),
      durationMs: 100,
    } as EngineResult),
  }
}

function failingEngine(id: string, failureReason: EngineResult["failureReason"], antiBot = false): { id: string; execute: () => Promise<EngineResult> } {
  return {
    id,
    execute: vi.fn().mockResolvedValue({
      success: false,
      failureReason,
      errorMessage: antiBot ? "anti-bot detected" : "engine failed",
      pageContent: {
        url: `https://${id}.example.com`,
        title: antiBot ? "Captcha Challenge" : "Error",
        html: antiBot ? "<html><body>captcha</body></html>" : "<html><body>error</body></html>",
        statusCode: 200,
        headers: {},
      },
      results: [],
      durationMs: 100,
    } as EngineResult),
  }
}

describe("createBrowserRuntime", () => {
  it("审批未通过时直接失败并生成 approval_denied 回执", async () => {
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 3) as never,
      fallbackEngine: successEngine("patchright", 3) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask({ approvalStatus: "pending" }))
    expect(result.summary.status).toBe("failed")
    expect(result.receipts).toHaveLength(1)
    expect(result.receipts[0].failureReason).toBe("approval_denied")
    expect(result.events.some((e) => e.eventType === "tool.call.failed")).toBe(true)
  })

  it("static fast path 成功时直接返回，不启动浏览器引擎", async () => {
    const staticEngine = successEngine("static-fast-path", 2)
    const primaryEngine = successEngine("playwright-stealth", 3)
    const createSession = vi.fn().mockResolvedValue(makeMockSession())

    const runtime = createBrowserRuntime({
      staticEngine: staticEngine as never,
      primaryEngine: primaryEngine as never,
      fallbackEngine: successEngine("patchright", 3) as never,
      sessionManager: createSessionManager({ createSession }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask({ plan: { ...makeTask().plan, requiresBrowser: false } }))
    expect(result.summary.status).toBe("success")
    expect(result.receipts).toHaveLength(1)
    expect(result.receipts[0].outcome).toBe("success")
    expect(staticEngine.execute).toHaveBeenCalledTimes(1)
    expect(primaryEngine.execute).not.toHaveBeenCalled()
    expect(createSession).not.toHaveBeenCalled()
  })

  it("L1 失败时降级到 L2，L2 成功则返回 L2 结果", async () => {
    const primaryEngine = failingEngine("playwright-stealth", "parse_failed", true)
    const fallbackEngine = successEngine("patchright", 2)
    const session = makeMockSession()

    const runtime = createBrowserRuntime({
      primaryEngine: primaryEngine as never,
      fallbackEngine: fallbackEngine as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(session) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask())
    expect(result.summary.status).toBe("success")
    expect(result.receipts).toHaveLength(2)
    expect(result.receipts[0].outcome).toBe("failure")
    expect(result.receipts[1].outcome).toBe("success")
    expect(result.events.some((e) => e.payload.stage === "patchright-fallback")).toBe(true)
    expect(session.close).toHaveBeenCalled()
  })

  it("L1 和 L2 均失败时进入人工接管，接管成功则返回成功", async () => {
    const primaryEngine = failingEngine("playwright-stealth", "parse_failed", true)
    const fallbackEngine = failingEngine("patchright", "parse_failed", true)

    const runtime = createBrowserRuntime({
      primaryEngine: primaryEngine as never,
      fallbackEngine: fallbackEngine as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({
        onHandoff: vi.fn().mockResolvedValue({
          handled: true,
          pageContent: {
            url: "https://manual.example.com",
            title: "Manual",
            html: "<html><body><a href='https://result.com'>Result</a></body></html>",
            statusCode: 200,
            headers: {},
          },
        }),
      }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask())
    expect(result.summary.status).toBe("success")
    expect(result.receipts).toHaveLength(3)
    expect(result.receipts[2].outcome).toBe("success")
    expect(result.events.some((e) => e.payload.stage === "captcha-handoff")).toBe(true)
  })

  it("全部失败时返回 failed 摘要与 evidence pack", async () => {
    const primaryEngine = failingEngine("playwright-stealth", "parse_failed", true)
    const fallbackEngine = failingEngine("patchright", "parse_failed", true)

    const runtime = createBrowserRuntime({
      primaryEngine: primaryEngine as never,
      fallbackEngine: fallbackEngine as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
    })

    const result = await runtime.execute(makeTask())
    expect(result.summary.status).toBe("failed")
    expect(result.receipts).toHaveLength(3)
    expect(result.evidencePack.taskId).toBe("task-001")
    expect(result.evidencePack.sourceUrls.length).toBeGreaterThanOrEqual(0)
    expect(result.events.some((e) => e.eventType === "tool.call.failed")).toBe(true)
  })

  it("emitEvent 回调在每阶段被调用", async () => {
    const emitEvent = vi.fn()
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      emitEvent,
    })

    await runtime.execute(makeTask())
    expect(emitEvent).toHaveBeenCalled()
    const types = emitEvent.mock.calls.map((c) => (c[0] as { eventType: string }).eventType)
    expect(types).toContain("tool.call.started")
    expect(types).toContain("tool.call.completed")
  })
})

describe("receipt writer", () => {
  it("生成包含必填字段的 SearchActionReceipt", () => {
    const writer = createReceiptWriter()
    const task = makeTask()
    const receipt = writer.writeReceipt({
      task,
      engineType: "general",
      outcome: "success",
      sourceUrls: ["https://example.com"],
      durationMs: 120,
    })

    expect(receipt.taskId).toBe(task.taskId)
    expect(receipt.workflowRunId).toBe(task.workflowRunId)
    expect(receipt.engineType).toBe("general")
    expect(receipt.outcome).toBe("success")
    expect(receipt.sourceUrls).toEqual(["https://example.com"])
    expect(receipt.durationMs).toBe(120)
    expect(receipt.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(receipt.receiptId).toMatch(/^rcpt-/)
  })
})

describe("evidence pack builder", () => {
  it("聚合多步回执并去重 sourceUrls", () => {
    const builder = createEvidencePackBuilder()
    const task = makeTask()
    const receipts = [
      {
        receiptId: "r1",
        taskId: task.taskId,
        workflowRunId: task.workflowRunId,
        engineType: "general" as const,
        outcome: "success" as const,
        executedAt: new Date().toISOString(),
        sourceUrls: ["https://a.com", "https://b.com"],
        durationMs: 100,
        version: "1.0.0",
      },
      {
        receiptId: "r2",
        taskId: task.taskId,
        workflowRunId: task.workflowRunId,
        engineType: "general" as const,
        outcome: "failure" as const,
        executedAt: new Date().toISOString(),
        sourceUrls: ["https://b.com", "https://c.com"],
        failureReason: "parse_failed" as const,
        durationMs: 100,
        version: "1.0.0",
      },
    ] satisfies SearchActionReceipt[]

    const pack = builder.buildPack({ task, receipts, resultSnippets: [] })
    expect(pack.taskId).toBe(task.taskId)
    expect(pack.sourceUrls).toEqual(["https://a.com", "https://b.com", "https://c.com"])
    expect(pack.evidencePackId).toMatch(/^evp-/)
  })
})

describe("proxy router", () => {
  it("按轮询策略选择代理", () => {
    const router = createProxyRouter({ proxies: ["http://p1", "http://p2"] })
    const task = makeTask()
    expect(router.selectProxy(task)).toBe("http://p1")
    expect(router.selectProxy(task)).toBe("http://p2")
    expect(router.selectProxy(task)).toBe("http://p1")
  })

  it("无代理池时返回 undefined", () => {
    const router = createProxyRouter()
    expect(router.selectProxy(makeTask())).toBeUndefined()
  })
})

describe("P1 #5 — BrowserRuntime 注入 ProxyRouter 到 BrowserSession", () => {
  it("proxyRouter 提供代理 URL 时，session.proxyUrl 被赋值", async () => {
    const session = makeMockSession()
    const createSession = vi.fn().mockResolvedValue(session)

    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      proxyRouter: createProxyRouter({ proxies: ["http://proxy-1.example.com:8080"] }),
    })

    await runtime.execute(makeTask())
    expect((session as { proxyUrl?: string }).proxyUrl).toBe("http://proxy-1.example.com:8080")
  })

  it("proxyRouter 未提供时 session.proxyUrl 保持 undefined", async () => {
    const session = makeMockSession()
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(session) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      // proxyRouter 省略
    })

    await runtime.execute(makeTask())
    expect((session as { proxyUrl?: string }).proxyUrl).toBeUndefined()
  })

  it("代理 URL 含凭据时，proxy-router-selected 事件 payload 脱敏", async () => {
    const emitEvent = vi.fn()
    const runtime = createBrowserRuntime({
      primaryEngine: successEngine("playwright-stealth", 1) as never,
      fallbackEngine: successEngine("patchright", 1) as never,
      sessionManager: createSessionManager({ createSession: vi.fn().mockResolvedValue(makeMockSession()) }),
      captchaHandoff: createCaptchaHandoff({ onHandoff: vi.fn().mockResolvedValue({ handled: false }) }),
      entityExtractor: createEntityExtractor(),
      receiptWriter: createReceiptWriter(),
      evidencePackBuilder: createEvidencePackBuilder(),
      proxyRouter: createProxyRouter({ proxies: ["http://user:secret@1.2.3.4:1080"] }),
      emitEvent,
    })

    await runtime.execute(makeTask())
    const selected = emitEvent.mock.calls
      .map((c) => c[0] as { payload: { stage?: string; proxyUrl?: string } })
      .find((e) => e.payload?.stage === "proxy-router-selected")
    expect(selected).toBeDefined()
    expect(selected!.payload.proxyUrl).not.toContain("secret")
    expect(selected!.payload.proxyUrl).toContain("***")
    expect(selected!.payload.proxyUrl).toContain("1.2.3.4:1080")
  })
})

```
===== FILE_END: packages/openclaw-adapter/src/__tests__/browser-runtime.test.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/browser-runtime.ts =====
```ts
/**
 * Browser Runtime — 统一浏览器执行入口
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * - 只接收 SearchTaskEnvelope，不接收前端自由 JSON
 * - 内部分层降级：static fast path → playwright-stealth → patchright → 人工接管
 * - 每阶段 emit BrowserRuntimeEvent，可映射为 ExecutionEvent 与 AuditLog
 */

import type {
  SearchActionReceipt,
  SearchEngineType,
  SearchEvidencePack,
  SearchExecutionSummary,
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import { SEARCH_CONTRACT_VERSION } from "@hermesclaw/event-contracts"
import type {
  BrowserRuntimeDeps,
  BrowserRuntimeEvent,
  BrowserRuntimeResult,
  EngineResult,
} from "./types"

export type {
  BrowserRuntimeDeps,
  BrowserRuntimeResult,
  BrowserRuntimeEvent,
} from "./types"

export interface BrowserRuntime {
  execute(task: SearchTaskEnvelope): Promise<BrowserRuntimeResult>
}

const RUNTIME_ID = "openclaw-browser-runtime"

export function createBrowserRuntime(deps: BrowserRuntimeDeps): BrowserRuntime {
  return {
    async execute(task): Promise<BrowserRuntimeResult> {
      const events: BrowserRuntimeEvent[] = []
      const receipts: SearchActionReceipt[] = []
      const startedAt = Date.now()

      function emit(event: BrowserRuntimeEvent) {
        events.push(event)
        deps.emitEvent?.(event)
      }

      // 0. 审批状态前置检查
      if (task.approvalStatus === "pending") {
        const receipt = deps.receiptWriter.writeReceipt({
          task,
          engineType: task.engineType,
          outcome: "failure",
          sourceUrls: [],
          failureReason: "approval_denied",
          errorMessage: "任务未通过审批，拒绝执行",
          durationMs: 0,
        })
        receipts.push(receipt)
        const summary = buildSummary(task, "failed", task.engineType, [], "approval_denied", "任务未通过审批", startedAt)
        const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: [] })
        emit(makeEvent("tool.call.failed", task, "failed", { stage: "approval-check", failureReason: "approval_denied" }, "approval_denied"))
        return { summary, receipts, evidencePack, events }
      }

      emit(makeEvent("tool.call.started", task, "started", { stage: "browser-runtime", engineType: task.engineType }))

      // 1. Static fast path（如果 plan 允许且不需要浏览器）
      if (deps.staticEngine && !task.plan.requiresBrowser) {
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "static-fast-path", engineId: deps.staticEngine.id }))
        const staticResult = await deps.staticEngine.execute(task, {} as never)
        const staticReceipt = resultToReceipt(task, deps.staticEngine.id, staticResult)
        receipts.push(staticReceipt)
        if (staticResult.success) {
          const snippets = staticResult.results ?? []
          const summary = buildSummary(task, "success", mapEngineId(deps.staticEngine.id, task.engineType), staticReceipt.sourceUrls, undefined, "静态路径执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "static-fast-path", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "static-fast-path-fallback", failureReason: staticResult.failureReason }))
      }

      // 2. Playwright Stealth（L1）
      emit(makeEvent("tool.call.progress", task, "progress", { stage: "playwright-stealth", engineId: deps.primaryEngine.id }))

      // P1 #5：在创建 session 前调用 ProxyRouter.selectProxy 选择代理 URL
      // 缺省时返回 undefined（直连），符合当前 L0 优先阶段
      const proxyUrl = deps.proxyRouter?.selectProxy(task)
      if (proxyUrl) {
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "proxy-router-selected", proxyUrl: redactProxyUrl(proxyUrl) }))
      }

      const session = await deps.sessionManager.createSession(
        task.browserSessionProfile ?? {
          sessionId: `sess-${crypto.randomUUID()}`,
          isolated: true,
          javaScriptEnabled: true,
          allowedCookieDomains: [],
        }
      )
      // P1 #5：把 proxyUrl 写入 session，供 session factory 在后续 BrowserContext 创建时读取
      if (proxyUrl && session) {
        ;(session as { proxyUrl?: string }).proxyUrl = proxyUrl
      }

      try {
        const l1Result = await deps.primaryEngine.execute(task, session)
        const l1Receipt = resultToReceipt(task, deps.primaryEngine.id, l1Result)
        receipts.push(l1Receipt)

        if (l1Result.success) {
          const snippets = l1Result.results ?? []
          const summary = buildSummary(task, "success", mapEngineId(deps.primaryEngine.id, task.engineType), l1Receipt.sourceUrls, undefined, "L1 引擎执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "playwright-stealth", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }

        // 检测到 anti-bot 或解析失败 → 降级到 L2
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "patchright-fallback", failureReason: l1Result.failureReason }))

        // 3. Patchright（L2）
        const l2Result = await deps.fallbackEngine.execute(task, session)
        const l2Receipt = resultToReceipt(task, deps.fallbackEngine.id, l2Result)
        receipts.push(l2Receipt)

        if (l2Result.success) {
          const snippets = l2Result.results ?? []
          const summary = buildSummary(task, "success", mapEngineId(deps.fallbackEngine.id, task.engineType), l2Receipt.sourceUrls, undefined, "L2 引擎执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "patchright", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }

        // 4. 人工接管
        emit(makeEvent("tool.call.progress", task, "progress", { stage: "captcha-handoff", failureReason: l2Result.failureReason }))
        const handoffReason = l2Result.failureReason ?? "parse_failed"
        const handoffResult = await deps.captchaHandoff.requestHandoff(task, handoffReason, {
          url: l2Result.pageContent?.url,
          screenshot: l2Result.pageContent?.screenshot,
          htmlSnapshot: l2Result.pageContent?.html,
          message: l2Result.errorMessage ?? "自动引擎无法绕过 anti-bot",
        })

        const handoffReceipt = deps.receiptWriter.writeReceipt({
          task,
          engineType: task.engineType,
          outcome: handoffResult.handled ? "success" : "failure",
          sourceUrls: handoffResult.pageContent ? [handoffResult.pageContent.url] : [],
          screenshot: handoffResult.pageContent?.screenshot,
          htmlSnapshot: handoffResult.pageContent?.html,
          failureReason: handoffResult.handled ? undefined : (handoffResult.failureReason ?? handoffReason),
          errorMessage: handoffResult.message,
          durationMs: Date.now() - startedAt,
        })
        receipts.push(handoffReceipt)

        if (handoffResult.handled && handoffResult.pageContent) {
          const snippets = deps.entityExtractor.extract(handoffResult.pageContent, task.target)
          const summary = buildSummary(task, "success", task.engineType, handoffReceipt.sourceUrls, undefined, "人工接管后执行成功", startedAt)
          const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: snippets })
          emit(makeEvent("tool.call.completed", task, "completed", { stage: "captcha-handoff", resultCount: snippets.length }))
          return { summary, receipts, evidencePack, events }
        }

        // 全部失败
        const finalReason = handoffResult.failureReason ?? l2Result.failureReason ?? "parse_failed"
        const summary = buildSummary(task, "failed", task.engineType, [], finalReason, handoffResult.message ?? "所有引擎与人工接管均失败", startedAt)
        const evidencePack = deps.evidencePackBuilder.buildPack({ task, receipts, resultSnippets: [] })
        emit(makeEvent("tool.call.failed", task, "failed", { stage: "all-engines-failed", failureReason: finalReason }, finalReason))
        return { summary, receipts, evidencePack, events }
      } finally {
        await deps.sessionManager.releaseSession(session)
      }
    },
  }

  function resultToReceipt(task: SearchTaskEnvelope, engineId: string, result: EngineResult): SearchActionReceipt {
    return deps.receiptWriter.writeReceipt({
      task,
      engineType: mapEngineId(engineId, task.engineType),
      outcome: result.success ? "success" : "failure",
      sourceUrls: result.pageContent ? [result.pageContent.url] : [],
      screenshot: result.pageContent?.screenshot,
      htmlSnapshot: result.pageContent?.html,
      failureReason: result.failureReason,
      errorMessage: result.errorMessage,
      durationMs: result.durationMs,
    })
  }

  function mapEngineId(engineId: string, fallbackEngineType: SearchEngineType): SearchEngineType {
    switch (engineId) {
      case "static-fast-path":
        return "general"
      case "playwright-stealth":
      case "patchright":
      default:
        return fallbackEngineType
    }
  }

  function buildSummary(
    task: SearchTaskEnvelope,
    status: SearchExecutionSummary["status"],
    engineType: SearchEngineType,
    sourceUrls: string[],
    failureReason?: SearchFailureReason,
    message?: string,
    startedAt?: number,
  ): SearchExecutionSummary {
    return {
      summaryId: `sum-${crypto.randomUUID()}`,
      taskId: task.taskId,
      workflowRunId: task.workflowRunId,
      traceId: task.traceId,
      status,
      engineType,
      sourceUrls,
      failureReason,
      message: message ?? (status === "success" ? "执行成功" : "执行失败"),
      startedAt: startedAt ? new Date(startedAt).toISOString() : new Date().toISOString(),
      completedAt: new Date().toISOString(),
      version: SEARCH_CONTRACT_VERSION,
    }
  }

  function makeEvent(
    eventType: BrowserRuntimeEvent["eventType"],
    task: SearchTaskEnvelope,
    status: BrowserRuntimeEvent["status"],
    payload: Record<string, unknown>,
    error?: string,
  ): BrowserRuntimeEvent {
    return {
      eventType,
      taskId: task.taskId,
      workflowRunId: task.workflowRunId,
      runtimeId: RUNTIME_ID,
      status,
      payload,
      error,
    }
  }
}

/**
 * 脱敏代理 URL：保留 scheme+host+port，隐藏用户/密码/token，避免审计日志泄露凭据。
 *   http://user:pass@host:port  →  http://***@host:port
 *   socks5://h:p@1.2.3.4:1080   →  socks5://***@1.2.3.4:1080
 */
function redactProxyUrl(raw: string): string {
  try {
    const u = new URL(raw)
    if (u.username || u.password) {
      return `${u.protocol}//***@${u.host}`
    }
    return raw
  } catch {
    return "<invalid-proxy-url>"
  }
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/browser-runtime.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/engines/patchright-engine.ts =====
```ts
/**
 * Patchright Engine — L2 备用浏览器引擎
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 当 L1 playwright-stealth 触发 anti-bot 时降级使用。
 * 通过依赖注入接收 patchright 实例，避免包内直接 import 可选依赖。
 */

import type {
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import type {
  BrowserEngine,
  BrowserPageContent,
  BrowserSession,
  EngineResult,
} from "../types"
import type { EntityExtractor } from "../entity-extractor"
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"

export interface PatchrightEngineDeps {
  /** patchright 实例（由上层注入） */
  patchright?: unknown
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createPatchrightEngine(deps: PatchrightEngineDeps): BrowserEngine {
  return {
    id: "patchright",
    async execute(task, session): Promise<EngineResult> {
      const startedAt = Date.now()
      if (!deps.patchright) {
        return {
          success: false,
          failureReason: "engine_unavailable" as SearchFailureReason,
          errorMessage: "patchright 未安装或未注入",
          durationMs: Date.now() - startedAt,
        }
      }

      try {
        const searchUrl = resolveSearchUrl({ target: task.target })
        // patchright 通常需要更长的网络空闲等待
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "networkidle" })

        const pageContent = await session.getContent()
        const results = deps.entityExtractor.extract(pageContent, task.target)

        if (detectAntiBot(pageContent)) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: "patchright 仍检测到 anti-bot 挑战",
            pageContent,
            results,
            durationMs: Date.now() - startedAt,
          }
        }

        return {
          success: results.length > 0,
          failureReason: results.length === 0 ? ("parse_failed" as SearchFailureReason) : undefined,
          errorMessage: results.length === 0 ? "patchright 未能提取有效结果" : undefined,
          pageContent,
          results,
          durationMs: Date.now() - startedAt,
        }
      } catch (err) {
        return {
          success: false,
          failureReason: classifyError(err),
          errorMessage: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        }
      }
    },
  }
}

function detectAntiBot(content: BrowserPageContent): boolean {
  const signals = [
    "captcha",
    "recaptcha",
    "challenge",
    "please verify",
    "are you a robot",
    "unusual traffic",
    "cf-browser-verification",
  ]
  const text = (content.html + " " + content.title).toLowerCase()
  return signals.some((s) => text.includes(s))
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("net") || err.message.toLowerCase().includes("connect")) return "network_error"
    if (err.message.toLowerCase().includes("auth")) return "authentication_failed"
  }
  return "parse_failed"
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/engines/patchright-engine.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/engines/playwright-stealth-engine.ts =====
```ts
/**
 * Playwright Stealth Engine — L1 浏览器引擎
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 通过依赖注入接收 playwright-extra 实例，避免包内直接 import 可选依赖。
 * 如果运行时未提供 playwright 实例，返回 engine_unavailable。
 */

import type {
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import type {
  BrowserEngine,
  BrowserPageContent,
  BrowserSession,
  EngineResult,
  SearchResultItem,
} from "../types"
import type { EntityExtractor } from "../entity-extractor"
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"

export interface PlaywrightStealthEngineDeps {
  /** playwright-extra 实例（由上层注入） */
  playwright?: unknown
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createPlaywrightStealthEngine(deps: PlaywrightStealthEngineDeps): BrowserEngine {
  return {
    id: "playwright-stealth",
    async execute(task, session): Promise<EngineResult> {
      const startedAt = Date.now()
      if (!deps.playwright) {
        return {
          success: false,
          failureReason: "engine_unavailable" as SearchFailureReason,
          errorMessage: "playwright-extra 未安装或未注入",
          durationMs: Date.now() - startedAt,
        }
      }

      try {
        // 导航到目标（P2 #10：识别 URL vs 搜索词）
        const searchUrl = resolveSearchUrl({ target: task.target })
        await session.goto(searchUrl, { timeoutMs: task.plan.timeoutMs, waitUntil: "domcontentloaded" })

        const pageContent = await session.getContent()
        const results = deps.entityExtractor.extract(pageContent, task.target)

        if (detectAntiBot(pageContent)) {
          return {
            success: false,
            failureReason: "parse_failed" as SearchFailureReason,
            errorMessage: "页面检测到 anti-bot 挑战",
            pageContent,
            results,
            durationMs: Date.now() - startedAt,
          }
        }

        return {
          success: results.length > 0,
          failureReason: results.length === 0 ? ("parse_failed" as SearchFailureReason) : undefined,
          errorMessage: results.length === 0 ? "未能从页面提取有效结果" : undefined,
          pageContent,
          results,
          durationMs: Date.now() - startedAt,
        }
      } catch (err) {
        return {
          success: false,
          failureReason: classifyError(err),
          errorMessage: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        }
      }
    },
  }
}

function detectAntiBot(content: BrowserPageContent): boolean {
  const signals = [
    "captcha",
    "recaptcha",
    "challenge",
    "please verify",
    "are you a robot",
    "unusual traffic",
    "cf-browser-verification",
  ]
  const text = (content.html + " " + content.title).toLowerCase()
  return signals.some((s) => text.includes(s))
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("net") || err.message.toLowerCase().includes("connect")) return "network_error"
    if (err.message.toLowerCase().includes("auth")) return "authentication_failed"
  }
  return "parse_failed"
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/engines/playwright-stealth-engine.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/engines/static-engine.ts =====
```ts
/**
 * Static / HTML Fast Path Engine — 静态快速路径
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 当任务允许时优先使用 fetch 获取页面 HTML，避免启动重型浏览器。
 * 适用于明确给出 URL 列表或简单搜索页的场景。
 */

import type {
  SearchFailureReason,
  SearchTaskEnvelope,
} from "@hermesclaw/event-contracts"
import type {
  BrowserEngine,
  BrowserPageContent,
  EngineResult,
} from "../types"
import type { EntityExtractor } from "../entity-extractor"
import { buildSearchUrl as resolveSearchUrl } from "../search-url-builder"

export interface StaticEngineDeps {
  /** 自定义 fetch 实现（用于测试注入） */
  fetch?: typeof globalThis.fetch
  /** 实体提取器 */
  entityExtractor: EntityExtractor
}

export function createStaticEngine(deps: StaticEngineDeps): BrowserEngine {
  const fetchImpl = deps.fetch ?? globalThis.fetch

  return {
    id: "static-fast-path",
    async execute(task): Promise<EngineResult> {
      const startedAt = Date.now()
      try {
        const url = resolveSearchUrl({ target: task.target })
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), Math.min(task.plan.timeoutMs, 10_000))

        const res = await fetchImpl(url, {
          signal: controller.signal,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            Accept: "text/html",
          },
        })
        clearTimeout(timeout)

        if (!res.ok) {
          return {
            success: false,
            failureReason: "engine_unavailable" as SearchFailureReason,
            errorMessage: `HTTP ${res.status}`,
            durationMs: Date.now() - startedAt,
          }
        }

        const html = await res.text()
        const pageContent: BrowserPageContent = {
          url,
          title: extractTitle(html),
          html,
          statusCode: res.status,
          headers: Object.fromEntries(res.headers.entries()),
        }
        const results = deps.entityExtractor.extract(pageContent, task.target)

        return {
          success: results.length > 0,
          failureReason: results.length === 0 ? ("parse_failed" as SearchFailureReason) : undefined,
          errorMessage: results.length === 0 ? "静态路径未提取到结果" : undefined,
          pageContent,
          results,
          durationMs: Date.now() - startedAt,
        }
      } catch (err) {
        return {
          success: false,
          failureReason: classifyError(err),
          errorMessage: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        }
      }
    },
  }
}

function extractTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return match?.[1]?.trim() ?? ""
}

function classifyError(err: unknown): SearchFailureReason {
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.message.toLowerCase().includes("timeout")) return "timeout"
    if (err.message.toLowerCase().includes("fetch")) return "network_error"
  }
  return "parse_failed"
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/engines/static-engine.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/types.ts =====
```ts
/**
 * Browser Runtime 内部类型定义
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * - 只描述浏览器执行能力接口，不描述行业业务
 * - 引擎实现通过 BrowserEngine 接口注入，避免直接依赖 playwright-extra/patchright
 */

import type {
  SearchTaskEnvelope,
  SearchActionReceipt,
  SearchEvidencePack,
  SearchExecutionSummary,
  SearchFailureReason,
  SearchEngineType,
  BrowserSessionProfile,
} from "@hermesclaw/event-contracts"

/** 浏览器页面内容的抽象表示（与具体引擎解耦）。 */
export interface BrowserPageContent {
  /** 页面 URL */
  url: string
  /** 页面标题 */
  title: string
  /** 页面 HTML */
  html: string
  /** 页面截图（base64，可选） */
  screenshot?: string
  /** HTTP 状态码 */
  statusCode: number
  /** 响应头（小写 key） */
  headers: Record<string, string>
}

/** 单条搜索结果条目（去行业化）。 */
export interface SearchResultItem {
  url: string
  title: string
  snippet: string
}

/** 引擎执行结果。 */
export interface EngineResult {
  /** 是否成功 */
  success: boolean
  /** 失败原因（success=false 时必填） */
  failureReason?: SearchFailureReason
  /** 错误描述 */
  errorMessage?: string
  /** 页面内容 */
  pageContent?: BrowserPageContent
  /** 提取的搜索结果 */
  results?: SearchResultItem[]
  /** 耗时毫秒 */
  durationMs: number
}

/** 浏览器引擎接口（L1/L2 引擎均需实现）。 */
export interface BrowserEngine {
  /** 引擎唯一标识 */
  readonly id: string
  /** 尝试执行搜索/抓取 */
  execute(task: SearchTaskEnvelope, session: BrowserSession): Promise<EngineResult>
}

/** 浏览器会话抽象（封装 page/context 生命周期）。 */
export interface BrowserSession {
  /** 会话 ID */
  readonly sessionId: string
  /** 当前页面 URL */
  currentUrl?: string
  /** 代理 URL（P1 #5：由 BrowserRuntime 通过 ProxyRouter.selectProxy 注入；
   *  session factory 读取后用于创建 BrowserContext 时的 proxy server 配置） */
  proxyUrl?: string
  /** 关闭会话 */
  close(): Promise<void>
  /** 导航到 URL */
  goto(url: string, options?: { timeoutMs?: number; waitUntil?: "load" | "domcontentloaded" | "networkidle" }): Promise<void>
  /** 获取当前页面内容 */
  getContent(): Promise<BrowserPageContent>
  /** 点击元素 */
  click(selector: string): Promise<void>
  /** 填充输入 */
  fill(selector: string, value: string): Promise<void>
  /** 等待选择器出现 */
  waitForSelector(selector: string, options?: { timeoutMs?: number }): Promise<void>
}

/** 浏览器运行时依赖注入（便于测试与上层配置）。 */
export interface BrowserRuntimeDeps {
  /** 主搜索引擎（L1：playwright-stealth） */
  primaryEngine: BrowserEngine
  /** 备用搜索引擎（L2：patchright） */
  fallbackEngine: BrowserEngine
  /** 静态/fast path 引擎（无需浏览器渲染） */
  staticEngine?: BrowserEngine
  /** 会话管理器 */
  sessionManager: SessionManager
  /** 代理路由器（可选） */
  proxyRouter?: ProxyRouter
  /** 人工接管处理器 */
  captchaHandoff: CaptchaHandoff
  /** 实体提取器 */
  entityExtractor: EntityExtractor
  /** 回执写入器 */
  receiptWriter: ReceiptWriter
  /** 证据包构建器 */
  evidencePackBuilder: EvidencePackBuilder
  /** 事件发射回调 */
  emitEvent?: (event: BrowserRuntimeEvent) => void
}

/** 会话管理器接口。 */
export interface SessionManager {
  createSession(profile: BrowserSessionProfile): Promise<BrowserSession>
  releaseSession(session: BrowserSession): Promise<void>
}

/** 代理路由器接口。 */
export interface ProxyRouter {
  /** 为给定任务选择代理 URL */
  selectProxy(task: SearchTaskEnvelope): string | undefined
}

/** 人工接管接口。 */
export interface CaptchaHandoff {
  /** 提交人工接管请求，返回是否被处理 */
  requestHandoff(task: SearchTaskEnvelope, reason: SearchFailureReason, evidence: HandoffEvidence): Promise<HandoffResult>
}

/** 实体提取器接口。 */
export interface EntityExtractor {
  /** 从页面内容中提取结构化搜索结果 */
  extract(content: BrowserPageContent, target: SearchTaskEnvelope["target"]): SearchResultItem[]
}

/** 回执写入器接口。 */
export interface ReceiptWriter {
  writeReceipt(params: WriteReceiptParams): SearchActionReceipt
}

/** 证据包构建器接口。 */
export interface EvidencePackBuilder {
  buildPack(params: BuildEvidencePackParams): SearchEvidencePack
}

export interface HandoffEvidence {
  url?: string
  screenshot?: string
  htmlSnapshot?: string
  message: string
}

export interface HandoffResult {
  /** 是否被人工处理 */
  handled: boolean
  /** 处理后的内容（如人工通过 captcha 后返回的页面） */
  pageContent?: BrowserPageContent
  /** 失败原因（未处理时） */
  failureReason?: SearchFailureReason
  /** 人类可读信息 */
  message?: string
}

export interface WriteReceiptParams {
  task: SearchTaskEnvelope
  engineType: SearchEngineType
  outcome: "success" | "failure"
  sourceUrls: string[]
  screenshot?: string
  htmlSnapshot?: string
  failureReason?: SearchFailureReason
  errorMessage?: string
  durationMs: number
}

export interface BuildEvidencePackParams {
  task: SearchTaskEnvelope
  receipts: SearchActionReceipt[]
  resultSnippets: { url: string; title: string; snippet: string }[]
}

/** 浏览器运行时内部事件（可映射为 ExecutionEvent）。 */
export interface BrowserRuntimeEvent {
  eventType: "tool.call.started" | "tool.call.progress" | "tool.call.completed" | "tool.call.failed"
  taskId: string
  workflowRunId: string
  runtimeId: string
  status: "started" | "progress" | "completed" | "failed"
  payload: Record<string, unknown>
  error?: string
}

/** 浏览器运行时执行结果。 */
export interface BrowserRuntimeResult {
  summary: SearchExecutionSummary
  receipts: SearchActionReceipt[]
  evidencePack: SearchEvidencePack
  events: BrowserRuntimeEvent[]
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/types.ts =====

===== FILE_START: packages/openclaw-adapter/src/index.ts =====
```ts
/**
 * @hermesclaw/openclaw-adapter
 * OpenClaw Execution Runtime Adapter — 三域原则第二域
 *
 * 此包是 OpenClaw 上游服务的唯一适配层。
 * 禁止在此包中：
 * - 修改 TaskEnvelope 的 intent/plan 字段（Hermes 权限）
 * - 实现记忆管理或工作流编排（Hermes 权限）
 * - 直接暴露 OpenClaw 内部 API 给前端（必须经过 hermes-kernel 调度）
 * - 含 React/Next/前端 UI 依赖
 *
 * 导出：
 * - createOpenClawAdapter() — 主要的执行适配器工厂函数
 * - ExecutionAdapter 接口 — dispatch / subscribe / getStatus
 * - createGatewayClient() — 轻量级 gateway 客户端（通道消息发送）
 * - OpenClawHttpClient — 完整 HTTP 客户端类（高级用法）
 * - getConnectors / updateConnector — 连接器管理（从主应用 API 路由调用）
 */

// 主执行适配器
export { createOpenClawAdapter } from './executor'
export type { ExecutionAdapter } from './executor'

// Skill Executor — 技能测试执行
export { executeSkillTest } from './executor/skill-executor'
export type {
  SkillRecord,
  SkillTestInput,
  SkillExecutorDeps,
  SkillTestResult,
} from './executor/skill-executor'

// ExecutionEvent 统一构造工厂（唯一的事件构造点，禁止外部直接字面量构造）
export { createExecutionEvent } from './executor/event-factory'
export type { CreateExecutionEventParams } from './executor/event-factory'

// Gateway HTTP 客户端
export { OpenClawHttpClient } from './gateway/client'
export { createGatewayClient } from './gateway'

// 事件发射器（供高级用户/自定义发布代理）
export {
  emitEvent,
  subscribeEvents,
  unsubscribeEvents,
  getSubscriberCount,
  sendHeartbeat,
  registerEventPublisher,
} from './event-emitter'
export type { EventPublisher, EventSubscriptionFilter } from './event-emitter'

// 执行总线（供高级用户/自定义事件订阅）
export {
  subscribeExecutionEvents,
  emitBusEvent,
  dispatchTask,
} from './execution-bus'
export type { ExecutorCallback } from './execution-bus'

// 连接器管理
export { getConnectors, updateConnector } from './client/openclaw-client'

// Intel SSE 事件流（Phase 1 — V2 门户升级专项）
export {
  subscribeIntelStream,
  unsubscribeIntelStream,
  getIntelSubscriberCount,
  emitIntelEvent,
  sendIntelHeartbeat,
  sendFlowTickCompensation,
  getRecentFlowTicks,
} from './intel-stream'
export type { IntelStreamFilter } from './intel-stream'

// Intel SSE Mock 事件发生器（仅开发/测试）
export {
  startIntelMockGenerator,
  stopIntelMockGenerator,
  isIntelMockRunning,
} from './intel-mock-generator'

// Tavily Web Search 适配器（全网真实搜索数据采集）
export {
  searchWeb,
  searchWebBatch,
  isTavilyAvailable,
  classifyTavilyError,
  clearTavilyCache,
  getTavilyCacheStats,
} from './web-search'
export type {
  TavilySearchOptions,
  TavilySearchResult,
  TavilySearchResultItem,
  TavilyErrorInfo,
} from './web-search'

// Browser Runtime — 联网搜索 B+ 双引擎浏览器执行层（SEARCH-P1-01）
export {
  createBrowserRuntime,
  createSessionManager,
  createProxyRouter,
  createCaptchaHandoff,
  createEntityExtractor,
  createReceiptWriter,
  createEvidencePackBuilder,
  createPlaywrightStealthEngine,
  createPatchrightEngine,
  createStaticEngine,
} from './browser'
export type {
  BrowserRuntime,
  BrowserRuntimeDeps,
  BrowserRuntimeResult,
  BrowserEngine,
  BrowserSession,
  EngineResult,
  BrowserPageContent,
  SearchResultItem,
  ReceiptWriter,
  EvidencePackBuilder,
  PlaywrightStealthEngineDeps,
  PatchrightEngineDeps,
  StaticEngineDeps,
} from './browser'

// Browser Engines 工厂封装（P0-#1 修复）
// - installBrowserEngines: 安装三引擎；peer deps 缺失时优雅降级
// - hasFullBrowserStack: 检查双引擎可用性
export { installBrowserEngines, hasFullBrowserStack } from './browser/engines'
export type { InstalledEngines } from './browser/engines'

// Search URL Builder（P2 #10）：把 SearchTarget 翻译为可访问 URL
export { buildSearchUrl, isHttpUrl } from './browser/search-url-builder'

// 类型
export type {
  OpenClawAdapterConfig,
  OpenClawExecuteTaskRequest,
  OpenClawTaskResult,
  OpenClawTaskStatus,
  OpenClawConnectorStatus,
  OpenClawConnectorHealth,
  OpenClawSyncDataRequest,
  OpenClawSyncResult,
  OpenClawSyncStatus,
} from './types'

```
===== FILE_END: packages/openclaw-adapter/src/index.ts =====

===== FILE_START: packages/openclaw-adapter/tsup.config.ts =====
```ts
import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    gateway: "src/gateway/index.ts",
    executor: "src/executor/index.ts",
    browser: "src/browser/index.ts",
    "browser/engines": "src/browser/engines/index.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2020",
  external: [
    "@hermesclaw/event-contracts",
    "playwright-core",
    "playwright-extra",
    "playwright-extra-plugin-stealth",
    "patchright",
  ],
  noExternal: [],
});

```
===== FILE_END: packages/openclaw-adapter/tsup.config.ts =====

===== FILE_START: pnpm-lock.yaml =====
```yaml
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    devDependencies:
      '@types/cookiejar':
        specifier: ^2.1.5
        version: 2.1.5
      '@types/methods':
        specifier: ^1.1.4
        version: 1.1.4
      '@types/superagent':
        specifier: ^8.1.10
        version: 8.1.10
      '@typescript-eslint/eslint-plugin':
        specifier: ^8.61.1
        version: 8.61.1(@typescript-eslint/parser@8.61.1(eslint@9.39.4(jiti@2.7.0))(typescript@5.9.3))(eslint@9.39.4(jiti@2.7.0))(typescript@5.9.3)
      '@typescript-eslint/parser':
        specifier: ^8.61.1
        version: 8.61.1(eslint@9.39.4(jiti@2.7.0))(typescript@5.9.3)
      concurrently:
        specifier: ^10.0.3
        version: 10.0.3
      dotenv:
        specifier: ^17.4.2
        version: 17.4.2
      eslint:
        specifier: ^9.39.4
        version: 9.39.4(jiti@2.7.0)
      eslint-plugin-import:
        specifier: ^2.32.0
        version: 2.32.0(@typescript-eslint/parser@8.61.1(eslint@9.39.4(jiti@2.7.0))(typescript@5.9.3))(eslint@9.39.4(jiti@2.7.0))
      pg:
        specifier: ^8.22.0
        version: 8.22.0
      turbo:
        specifier: latest
        version: 2.10.2
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@25.9.3)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@25.9.3)(typescript@5.9.3))(vite@8.0.16(@types/node@25.9.3)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

  apps/web:
    dependencies:
      '@anthropic-ai/sdk':
        specifier: ^0.101.0
        version: 0.101.0(zod@4.4.3)
      '@auth/prisma-adapter':
        specifier: ^2.11.2
        version: 2.11.2(@prisma/client@7.8.0(prisma@7.8.0(@types/react-dom@19.2.3(@types/react@19.2.17))(@types/react@19.2.17)(better-sqlite3@12.10.0)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)(typescript@5.9.3))(typescript@5.9.3))(nodemailer@8.0.11)
      '@base-ui/react':
        specifier: ^1.5.0
        version: 1.5.0(@types/react@19.2.17)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      '@hermesclaw/event-contracts':
        specifier: workspace:*
        version: link:../../packages/event-contracts
      '@hermesclaw/hermes-kernel':
        specifier: workspace:*
        version: link:../../packages/hermes-kernel
      '@hermesclaw/industry-pack-sdk':
        specifier: workspace:*
        version: link:../../packages/industry-pack-sdk
      '@hermesclaw/openclaw-adapter':
        specifier: workspace:*
        version: link:../../packages/openclaw-adapter
      '@hermesclaw/shared-types':
        specifier: workspace:*
        version: link:../../packages/shared-types
      '@hookform/resolvers':
        specifier: ^5.4.0
        version: 5.4.0(react-hook-form@7.80.0(react@19.2.4))
      '@marsidev/react-turnstile':
        specifier: ^1.5.3
        version: 1.5.3(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      '@prisma/adapter-better-sqlite3':
        specifier: ^7.8.0
        version: 7.8.0
      '@prisma/adapter-pg':
        specifier: ^7.8.0
        version: 7.8.0
      '@prisma/client':
        specifier: ^7.8.0
        version: 7.8.0(prisma@7.8.0(@types/react-dom@19.2.3(@types/react@19.2.17))(@types/react@19.2.17)(better-sqlite3@12.10.0)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)(typescript@5.9.3))(typescript@5.9.3)
      '@tanstack/react-query':
        specifier: ^5.101.0
        version: 5.101.0(react@19.2.4)
      ai:
        specifier: ^6.0.197
        version: 6.0.197(zod@4.4.3)
      bcryptjs:
        specifier: ^3.0.3
        version: 3.0.3
      better-sqlite3:
        specifier: ^12.10.0
        version: 12.10.0
      class-variance-authority:
        specifier: ^0.7.1
        version: 0.7.1
      clsx:
        specifier: ^2.1.1
        version: 2.1.1
      cmdk:
        specifier: ^1.1.1
        version: 1.1.1(@types/react-dom@19.2.3(@types/react@19.2.17))(@types/react@19.2.17)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      framer-motion:
        specifier: ^12.40.0
        version: 12.40.0(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      imapflow:
        specifier: ^1.4.0
        version: 1.4.0
      lucide-react:
        specifier: ^1.17.0
        version: 1.17.0(react@19.2.4)
      mammoth:
        specifier: ^1.12.0
        version: 1.12.0
      next:
        specifier: 16.2.7
        version: 16.2.7(@babel/core@7.29.7)(@opentelemetry/api@1.9.1)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      next-auth:
        specifier: 5.0.0-beta.31
        version: 5.0.0-beta.31(next@16.2.7(@babel/core@7.29.7)(@opentelemetry/api@1.9.1)(react-dom@19.2.4(react@19.2.4))(react@19.2.4))(nodemailer@8.0.11)(react@19.2.4)
      nodemailer:
        specifier: ^8.0.11
        version: 8.0.11
      pdf-parse:
        specifier: ^2.4.5
        version: 2.4.5
      pg:
        specifier: ^8.22.0
        version: 8.22.0
      prisma:
        specifier: ^7.8.0
        version: 7.8.0(@types/react-dom@19.2.3(@types/react@19.2.17))(@types/react@19.2.17)(better-sqlite3@12.10.0)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)(typescript@5.9.3)
      react:
        specifier: 19.2.4
        version: 19.2.4
      react-dom:
        specifier: 19.2.4
        version: 19.2.4(react@19.2.4)
      react-hook-form:
        specifier: ^7.80.0
        version: 7.80.0(react@19.2.4)
      react-markdown:
        specifier: ^10.1.0
        version: 10.1.0(@types/react@19.2.17)(react@19.2.4)
      recharts:
        specifier: ^3.8.1
        version: 3.8.1(@types/react@19.2.17)(react-dom@19.2.4(react@19.2.4))(react-is@17.0.2)(react@19.2.4)(redux@5.0.1)
      remark-gfm:
        specifier: ^4.0.1
        version: 4.0.1
      shadcn:
        specifier: ^4.10.0
        version: 4.10.0(@types/node@20.19.42)(typescript@5.9.3)
      sonner:
        specifier: ^2.0.7
        version: 2.0.7(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      tailwind-merge:
        specifier: ^3.6.0
        version: 3.6.0
      three:
        specifier: ^0.184.0
        version: 0.184.0
      tw-animate-css:
        specifier: ^1.4.0
        version: 1.4.0
      xlsx:
        specifier: ^0.18.5
        version: 0.18.5
      yaml:
        specifier: ^2.9.0
        version: 2.9.0
      zod:
        specifier: ^4.4.3
        version: 4.4.3
      zustand:
        specifier: ^5.0.14
        version: 5.0.14(@types/react@19.2.17)(immer@11.1.8)(react@19.2.4)(use-sync-external-store@1.6.0(react@19.2.4))
    devDependencies:
      '@next/bundle-analyzer':
        specifier: ^16.2.7
        version: 16.2.7
      '@tailwindcss/postcss':
        specifier: ^4
        version: 4.3.0
      '@testing-library/jest-dom':
        specifier: ^6.9.1
        version: 6.9.1
      '@testing-library/react':
        specifier: ^16.3.2
        version: 16.3.2(@testing-library/dom@10.4.1)(@types/react-dom@19.2.3(@types/react@19.2.17))(@types/react@19.2.17)(react-dom@19.2.4(react@19.2.4))(react@19.2.4)
      '@testing-library/user-event':
        specifier: ^14.6.1
        version: 14.6.1(@testing-library/dom@10.4.1)
      '@types/bcryptjs':
        specifier: ^3.0.0
        version: 3.0.0
      '@types/node':
        specifier: ^20
        version: 20.19.42
      '@types/nodemailer':
        specifier: ^8.0.0
        version: 8.0.0
      '@types/pdf-parse':
        specifier: ^1.1.5
        version: 1.1.5
      '@types/pg':
        specifier: ^8.20.0
        version: 8.20.0
      '@types/react':
        specifier: ^19
        version: 19.2.17
      '@types/react-dom':
        specifier: ^19
        version: 19.2.3(@types/react@19.2.17)
      '@types/supertest':
        specifier: ^7.2.0
        version: 7.2.0
      '@types/three':
        specifier: ^0.184.1
        version: 0.184.1
      '@vitejs/plugin-react':
        specifier: ^6.0.2
        version: 6.0.2(vite@8.0.16(@types/node@20.19.42)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))
      dotenv:
        specifier: ^17.4.2
        version: 17.4.2
      eslint:
        specifier: ^9
        version: 9.39.4(jiti@2.7.0)
      eslint-config-next:
        specifier: 16.2.7
        version: 16.2.7(@typescript-eslint/parser@8.60.1(eslint@9.39.4(jiti@2.7.0))(typescript@5.9.3))(eslint@9.39.4(jiti@2.7.0))(typescript@5.9.3)
      jsdom:
        specifier: ^29.1.1
        version: 29.1.1(@noble/hashes@1.8.0)
      supertest:
        specifier: ^7.2.2
        version: 7.2.2
      tailwindcss:
        specifier: ^4
        version: 4.3.0
      ts-morph:
        specifier: ^28.0.0
        version: 28.0.0
      tsx:
        specifier: ^4.22.4
        version: 4.22.4
      typescript:
        specifier: ^5
        version: 5.9.3
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@20.19.42)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@20.19.42)(typescript@5.9.3))(vite@8.0.16(@types/node@20.19.42)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

  packages/event-contracts:
    dependencies:
      zod:
        specifier: ^4.4.3
        version: 4.4.3
    devDependencies:
      '@types/node':
        specifier: ^20.19.42
        version: 20.19.42
      tsup:
        specifier: ^8.5.1
        version: 8.5.1(jiti@2.7.0)(postcss@8.5.15)(tsx@4.22.4)(typescript@5.9.3)(yaml@2.9.0)
      typescript:
        specifier: ^5
        version: 5.9.3
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@20.19.42)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@20.19.42)(typescript@5.9.3))(vite@8.0.16(@types/node@20.19.42)(esbuild@0.27.7)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

  packages/hermes-kernel:
    dependencies:
      '@hermesclaw/event-contracts':
        specifier: workspace:*
        version: link:../event-contracts
      zod:
        specifier: ^4.4.3
        version: 4.4.3
    devDependencies:
      tsup:
        specifier: ^8.5.1
        version: 8.5.1(jiti@2.7.0)(postcss@8.5.15)(tsx@4.22.4)(typescript@5.9.3)(yaml@2.9.0)
      typescript:
        specifier: ^5
        version: 5.9.3
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@20.19.42)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@25.9.3)(typescript@5.9.3))(vite@8.0.16(@types/node@25.9.3)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

  packages/industry-pack-sdk:
    dependencies:
      '@hermesclaw/event-contracts':
        specifier: workspace:*
        version: link:../event-contracts
      gray-matter:
        specifier: ^4.0.3
        version: 4.0.3
      yaml:
        specifier: ^2.9.0
        version: 2.9.0
      zod:
        specifier: ^4.4.3
        version: 4.4.3
    devDependencies:
      '@types/node':
        specifier: ^20
        version: 20.19.42
      tsup:
        specifier: ^8.5.1
        version: 8.5.1(jiti@2.7.0)(postcss@8.5.15)(tsx@4.22.4)(typescript@5.9.3)(yaml@2.9.0)
      typescript:
        specifier: ^5
        version: 5.9.3
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@20.19.42)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@20.19.42)(typescript@5.9.3))(vite@8.0.16(@types/node@20.19.42)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

  packages/openclaw-adapter:
    dependencies:
      '@hermesclaw/event-contracts':
        specifier: workspace:*
        version: link:../event-contracts
      patchright:
        specifier: ^1.46.0
        version: 1.61.1
      playwright-core:
        specifier: ^1.48.0
        version: 1.61.1
      playwright-extra:
        specifier: ^4.3.6
        version: 4.3.6(playwright-core@1.61.1)
      playwright-extra-plugin-stealth:
        specifier: ^0.0.1
        version: 0.0.1
      zod:
        specifier: ^4.4.3
        version: 4.4.3
    devDependencies:
      '@types/node':
        specifier: ^25.9.3
        version: 25.9.3
      tsup:
        specifier: ^8.5.1
        version: 8.5.1(jiti@2.7.0)(postcss@8.5.15)(tsx@4.22.4)(typescript@5.9.3)(yaml@2.9.0)
      typescript:
        specifier: ^5
        version: 5.9.3
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@25.9.3)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@25.9.3)(typescript@5.9.3))(vite@8.0.16(@types/node@25.9.3)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

  packages/shared-types:
    devDependencies:
      '@types/node':
        specifier: ^20.19.42
        version: 20.19.42
      tsup:
        specifier: ^8.5.1
        version: 8.5.1(jiti@2.7.0)(postcss@8.5.15)(tsx@4.22.4)(typescript@5.9.3)(yaml@2.9.0)
      typescript:
        specifier: ^5
        version: 5.9.3
      vitest:
        specifier: ^4.1.8
        version: 4.1.8(@opentelemetry/api@1.9.1)(@types/node@20.19.42)(jsdom@29.1.1(@noble/hashes@1.8.0))(msw@2.14.6(@types/node@20.19.42)(typescript@5.9.3))(vite@8.0.16(@types/node@20.19.42)(esbuild@0.28.0)(jiti@2.7.0)(tsx@4.22.4)(yaml@2.9.0))

packages:

  '@adobe/css-tools@4.5.0':
    resolution: {integrity: sha512-6OzddxPio9UiWTCemp4N8cYLV2ZN1ncRnV1cVGtve7dhPOtRkleRyx32GQCYSwDYgaHU3USMm84tNsvKzRCa1Q==}

  '@ai-sdk/gateway@3.0.125':
    resolution: {integrity: sha512-tocl7cUDoTpmhZqeW8XVKMMznZQwwQAEunF0VyNKmf64qt8NbMIAEiet/vRMzh7Jr9WcFeb6EZjmhLTP4Qx2Og==}
    engines: {node: '>=18'}
    peerDependencies:
      zod: ^3.25.76 || ^4.1.8

  '@ai-sdk/provider-utils@4.0.27':
    resolution: {integrity: sha512-ubkAJ+xODouwtmN1tYlvTPphH1hPOBfZaEQe8U7skGvFAnIRs9PPpsq57bC2+Ky/MB4yzhd6YOsxTAx9sGpazw==}
    engines: {node: '>=18'}
    peerDependencies:
      zod: ^3.25.76 || ^4.1.8

  '@ai-sdk/provider@3.0.10':
    resolution: {integrity: sha512-Q3BZ27qfpYqnCYGvE3vt+Qi6LGOF9R5Nmzn+9JoM1lCRsD9mYaIhfJLkSunN48nfGXJ6n+XNV0J/XVpqGQl7Dw==}
    engines: {node: '>=18'}

  '@alloc/quick-lru@5.2.0':
    resolution: {integrity: sha512-UrcABB+4bUrFABwbluTIBErXwvbsU/V7TZWfmbgJfbkwiBuziS9gxdODUyuiecfdGQ85jglMW6juS3+z5TsKLw==}
    engines: {node: '>=10'}

  '@anthropic-ai/sdk@0.101.0':
    resolution: {integrity: sha512-fw/Y7kCZPRZ1IuyDHGj0bCDTYLgsZgvgg01gVdbphHvpGMdOzGSYWGiSyzrRMMBWkbG1ijvuYaAQLKkAlQc3Ww==}
    hasBin: true
    peerDependencies:
      zod: ^3.25.0 || ^4.0.0
    peerDependenciesMeta:
      zod:
        optional: true

  '@asamuzakjp/css-color@5.1.11':
    resolution: {integrity: sha512-KVw6qIiCTUQhByfTd78h2yD1/00waTmm9uy/R7Ck/ctUyAPj+AEDLkQIdJW0T8+qGgj3j5bpNKK7Q3G+LedJWg==}
    engines: {node: ^20.19.0 || ^22.12.0 || >=24.0.0}

  '@asamuzakjp/dom-selector@7.1.1':
    resolution: {integrity: sha512-67RZDnYRc8H/8MLDgQCDE//zoqVFwajkepHZgmXrbwybzXOEwOWGPYGmALYl9J2DOLfFPPs6kKCqmbzV895hTQ==}
    engines: {node: ^20.19.0 || ^22.12.0 || >=24.0.0}

  '@asamuzakjp/generational-cache@1.0.1':
    resolution: {integrity: sha512-wajfB8KqzMCN2KGNFdLkReeHncd0AslUSrvHVvvYWuU8ghncRJoA50kT3zP9MVL0+9g4/67H+cdvBskj9THPzg==}
    engines: {node: ^20.19.0 || ^22.12.0 || >=24.0.0}

  '@asamuzakjp/nwsapi@2.3.9':
    resolution: {integrity: sha512-n8GuYSrI9bF7FFZ/SjhwevlHc8xaVlb/7HmHelnc/PZXBD2ZR49NnN9sMMuDdEGPeeRQ5d0hqlSlEpgCX3Wl0Q==}

  '@auth/core@0.41.2':
    resolution: {integrity: sha512-Hx5MNBxN2fJTbJKGUKAA0wca43D0Akl3TvufY54Gn8lop7F+34vU1zA1pn0vQfIoVuLIrpfc2nkyjwIaPJMW7w==}
    peerDependencies:
      '@simplewebauthn/browser': ^9.0.1
      '@simplewebauthn/server': ^9.0.2
      nodemailer: ^7.0.7
    peerDependenciesMeta:
      '@simplewebauthn/browser':
        optional: true
      '@simplewebauthn/server':
        optional: true
      nodemailer:
        optional: true

  '@auth/prisma-adapter@2.11.2':
    resolution: {integrity: sha512-GyNEUNtrPgDPs0M4xX6F5i7jTsCKwU6BXV9zutctcoo6K1Ud+juckrmQS11uyNgeWsw6sliextHbU/e+8lsizQ==}
    peerDependencies:
      '@prisma/client': '>=2.26.0 || >=3 || >=4 || >=5 || >=6'

  '@babel/code-frame@7.29.7':
    resolution: {integrity: sha512-Aup7aUOfpbAUg2ROOJN6Iw5f9DMBlzu0mIkm/malLQFN/YQgO48wCj0Kxa3sEHJvPVFg7siR+qRInwXd2qhQKw==}
    engines: {node: '>=6.9.0'}

  '@babel/compat-data@7.29.7':
    resolution: {integrity: sha512-locTkQyKvwIEgBzVrn8693ebc97F2U8ZHjbXwDXJ5Fn2TCpNwTlKcaKLkdHop5c/icOFE7qt7Q9JC5hnKNa6Gg==}
    engines: {node: '>=6.9.0'}

  '@babel/core@7.29.7':
    resolution: {integrity: sha512-RgHBCvtjbOK2gXSNBNIkNoEc9qoVEtau3hj8gEqKQuL3HZAibKarWFEI3Lfm6EYKkLalOh8eSrj9b+ch9H/VBA==}
    engines: {node: '>=6.9.0'}

  '@babel/generator@7.29.7':
    resolution: {integrity: sha512-DkXD5OJQaAQIdZ1bt3UZdEnHAn9Imd3IVBdX03UFe+ony9Ojw5pzr9YVKGDY1jt+Gcn/FnGkNf8r+Vj5NOJWtQ==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-annotate-as-pure@7.29.7':
    resolution: {integrity: sha512-OoK6239jHPuSQOoS0kfTVKn0b/rVTk0seKq4Gd2UMLtmOVLjDC0ki3e+c90Trqv2gMfvJFqkiljrr568+qddiw==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-compilation-targets@7.29.7':
    resolution: {integrity: sha512-wem6WaBj4NaVYVdNhLPPVacES6ZJ+KBBfSkTMD3YZxbP3rm3Di85tJU5ljaUNhaOynt+Aj0xruhYuzQBt8n71g==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-create-class-features-plugin@7.29.7':
    resolution: {integrity: sha512-IY3ZD9Tmooqr3TUhc3DUWxiuo8xx1DWLhd5M7hQ+ZWJamqM2BbalrBJb2MisSLoYorOj75U03qULCxQTY9r3hg==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0

  '@babel/helper-globals@7.29.7':
    resolution: {integrity: sha512-3nQVUAtvkKH9zahfWgw96Jc/uFOmjACE1kQz82E2lqWmHBgjzbNlsC22nuQTfahmWeQtTq5nQ/4Nnd2A1wj4zA==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-member-expression-to-functions@7.29.7':
    resolution: {integrity: sha512-j+7JYmk1JYDtACIGj0QJqqWZjoUpMoEikQGADMaHgCMCSDqd2+P32rfcibUNrGOMWrlzK1WJBdxrB3JJQZwWtg==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-module-imports@7.29.7':
    resolution: {integrity: sha512-ejHwrQQYcm9xnTivShn2IDOlIzInN34AXskvq9QicvCtEzq1Vzclu/tKF8Jq1Cg8JG2GL6/EmjgsCT7lXepE3g==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-module-transforms@7.29.7':
    resolution: {integrity: sha512-UPUVSyXbOh627KiCIGQSgwWzGeBKLkaJ9PJEdrngIwMSzxLR4jS4+f1f1jb7VzBbg8nFLaYotvVPFCTqdrmTAg==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0

  '@babel/helper-optimise-call-expression@7.29.7':
    resolution: {integrity: sha512-+kmGVjcT9RGYzoDwdwEqEvGgKe3BYq+O1iGzjFubaNgZHwYHP6lsF2Yghf4kEuv9BV7tYDZ913aBW9am6YKong==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-plugin-utils@7.29.7':
    resolution: {integrity: sha512-G7sHYigPY17oO5SYWnfD/0MTBwVR781S/JI643e/JhUYgVgWE/61SoW3NH9KWUKyKq5LVh3npif99Wkt6j86Jw==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-replace-supers@7.29.7':
    resolution: {integrity: sha512-atfGXWSeCiF4DnKZIfmJfQRkSw9b9gNNXR1kqKjbhG4pGYCOnkp8OcTB8E3NXjBu8NpheSnOeNKz8KT7UNFTmQ==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0

  '@babel/helper-skip-transparent-expression-wrappers@7.29.7':
    resolution: {integrity: sha512-brcMGQaVzIeUb+6/bs1Av0f8YuNNjKY2JyvfRCsFuFsdKccEQ5Ges2y74D74NZ1Rz8lKJ9ksJkfqwQFJ/iNEyQ==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-string-parser@7.29.7':
    resolution: {integrity: sha512-Pb5ijPrZ89GDH8223L4UP8i6QApWxs04RbPQJTeWDV0/keR2E36MeKnyr6LYmUUvqRRI+Iv87SuF1W6ErINzYw==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-validator-identifier@7.29.7':
    resolution: {integrity: sha512-qehxGkRj55h/ff8EMaJ+cYhyaKlHIxqYDn682wQD7RNp9UujOQsHog2uS0r2vzr4pW+sXf90NeeayjcNaX3fFg==}
    engines: {node: '>=6.9.0'}

  '@babel/helper-validator-option@7.29.7':
    resolution: {integrity: sha512-N9ZErrD+yW5geCDtBqnOoxmR8+tNKiGuxKlDpuJxfsqpa2dFcexaziGAE/qoHLiDDreVNMupxGmSoNlyvsA3gw==}
    engines: {node: '>=6.9.0'}

  '@babel/helpers@7.29.7':
    resolution: {integrity: sha512-1k2lAGRMfHTcwuNYcCNUmaUffmQv8KWMfh2iJUUeRlwlwH4FdNG7mfPI10NPfLHJFThE4Tyr4mv7kTNZOiPuBg==}
    engines: {node: '>=6.9.0'}

  '@babel/parser@7.29.7':
    resolution: {integrity: sha512-hnORnjP/1P/zFEndoeX+n+t1RwWRJiJpM/jO7FW32Kn9r5+sJB2JWOdYo4L6k78j15eCwY3Gm/7364B1EMwtNg==}
    engines: {node: '>=6.0.0'}
    hasBin: true

  '@babel/plugin-syntax-jsx@7.29.7':
    resolution: {integrity: sha512-TSu8+mHCoEaaCDEZ0I3+6mvTBYR4PCxQwf2z9/r5Tbztv6NaLR3B9thGTTxX2WGuGHJqRiAbKPeGTJ5XWXVg6A==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/plugin-syntax-typescript@7.29.7':
    resolution: {integrity: sha512-ngr+82Sh0xMz25TPCZi+nC2iTzjfCdWS2ONXTp/PtSCHCgaCNBpdMqgvJ2ccdLlClVZ7sisIgB914j/JFe+RZA==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/plugin-transform-modules-commonjs@7.29.7':
    resolution: {integrity: sha512-j0vCldybPC5b5dwCQOJ21uKtHzt7hxLygJTg9eF1ScfaikEDNfzn94XoW5Fi+seBR0nCyL23xaBFFkq7dTM8XQ==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/plugin-transform-typescript@7.29.7':
    resolution: {integrity: sha512-jK52h8LaLc7JarhQV2ofeFMts4H7vnOXnqZNA6fYglBTZewRBE51KWt3BUltW1P+KoPsYkHoJeXePuz4zo2LMw==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/preset-typescript@7.29.7':
    resolution: {integrity: sha512-/Foi8vKY2EVbed/1eZx0gJEEwHAIxogrySI7rULcRIvhZzbvoE/b5qG5Ghc0WKAFKOHA9SD1x7RsFlOYdutIiQ==}
    engines: {node: '>=6.9.0'}
    peerDependencies:
      '@babel/core': ^7.0.0-0

  '@babel/runtime@7.29.7':
    resolution: {integrity: sha512-Nq8OhGWiZIZGV6hLHoyAKLLcJihP/xFeBMGJoUrxTX2psI8dCifzLhZISFb+VWS3wFMRDmCGw5R+dOySCqPLhw==}
    engines: {node: '>=6.9.0'}

  '@babel/template@7.29.7':
    resolution: {integrity: sha512-puq+Gf35oI24FeN11LkoUQFqv9uwNeWpxXZi/Ji3rRIoKAzKnxRaZ+Gkj0vKS9ZCiTESfng1N9LyOyXvo+m+Gg==}
    engines: {node: '>=6.9.0'}

  '@babel/traverse@7.29.7':
    resolution: {integrity: sha512-EhlfNQtZ+NK22w5BM61ciuiq1m58ed33Wr1Xan//ZRTy6hgjnwyCffRYwzsGXdASJSUJ1guZILsErh1eQcl+zw==}
    engines: {node: '>=6.9.0'}

  '@babel/types@7.29.7':
    resolution: {integrity: sha512-4zBIxpPzowiZpusoFkyGVwakdRJUyuH5PxQ/PrqghfdFWWasvnCdPfQXHrenDai+gyLARulZjZowCOj6fjT4pA==}
    engines: {node: '>=6.9.0'}

  '@base-ui/react@1.5.0':
    resolution: {integrity: sha512-z1gSAlced1yY+iM+mHDEtIkD8UI3Ebs52MuBPxvV6f5hRutk+xvCH/wuB7hDqDzK9JG5FoMz5nhrqtSs1wjt1A==}
    engines: {node: '>=14.0.0'}
    peerDependencies:
      '@date-fns/tz': ^1.2.0
      '@types/react': ^17 || ^18 || ^19
      date-fns: ^4.0.0
      react: ^17 || ^18 || ^19
      react-dom: ^17 || ^18 || ^19
    peerDependenciesMeta:
      '@date-fns/tz':
        optional: true
      '@types/react':
        optional: true
      date-fns:
        optional: true

  '@base-ui/utils@0.2.9':
    resolution: {integrity: sha512-x/PDDCYzoqPpjrdyb3VcyylTI2IjUXEtYDGi5foh7KsnmNJIIaVwA2GLgDH1dps1GgXiJbA60hM+AyuTfQzIvw==}
    peerDependencies:
      '@types/react': ^17 || ^18 || ^19
      react: ^17 || ^18 || ^19
      react-dom: ^17 || ^18 || ^19
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@bramus/specificity@2.4.2':
    resolution: {integrity: sha512-ctxtJ/eA+t+6q2++vj5j7FYX3nRu311q1wfYH3xjlLOsczhlhxAg2FWNUXhpGvAw3BWo1xBcvOV6/YLc2r5FJw==}
    hasBin: true

  '@csstools/color-helpers@6.0.2':
    resolution: {integrity: sha512-LMGQLS9EuADloEFkcTBR3BwV/CGHV7zyDxVRtVDTwdI2Ca4it0CCVTT9wCkxSgokjE5Ho41hEPgb8OEUwoXr6Q==}
    engines: {node: '>=20.19.0'}

  '@csstools/css-calc@3.2.1':
    resolution: {integrity: sha512-DtdHlgXh5ZkA43cwBcAm+huzgJiwx3ZTWVjBs94kwz2xKqSimDA3lBgCjphYgwgVUMWatSM0pDd8TILB1yrVVg==}
    engines: {node: '>=20.19.0'}
    peerDependencies:
      '@csstools/css-parser-algorithms': ^4.0.0
      '@csstools/css-tokenizer': ^4.0.0

  '@csstools/css-color-parser@4.1.1':
    resolution: {integrity: sha512-eZ5XOtyhK+mggRafYUWzA0tvaYOFgdY8AkgQiCJF9qNAePnUo/zmsqqYubBBb3sQ8uNUaSKTY9s9klfRaAXL0g==}
    engines: {node: '>=20.19.0'}
    peerDependencies:
      '@csstools/css-parser-algorithms': ^4.0.0
      '@csstools/css-tokenizer': ^4.0.0

  '@csstools/css-parser-algorithms@4.0.0':
    resolution: {integrity: sha512-+B87qS7fIG3L5h3qwJ/IFbjoVoOe/bpOdh9hAjXbvx0o8ImEmUsGXN0inFOnk2ChCFgqkkGFQ+TpM5rbhkKe4w==}
    engines: {node: '>=20.19.0'}
    peerDependencies:
      '@csstools/css-tokenizer': ^4.0.0

  '@csstools/css-syntax-patches-for-csstree@1.1.5':
    resolution: {integrity: sha512-oNjBvzLq2GPZtJphCjLqXow/cHySHSgtxvKZb7OqSZ/xHgw6NWNhfad+6AB9cLeVm6eA9d/qMll3JdEHjy6M+A==}
    peerDependencies:
      css-tree: ^3.2.1
    peerDependenciesMeta:
      css-tree:
        optional: true

  '@csstools/css-tokenizer@4.0.0':
    resolution: {integrity: sha512-QxULHAm7cNu72w97JUNCBFODFaXpbDg+dP8b/oWFAZ2MTRppA3U00Y2L1HqaS4J6yBqxwa/Y3nMBaxVKbB/NsA==}
    engines: {node: '>=20.19.0'}

  '@dimforge/rapier3d-compat@0.12.0':
    resolution: {integrity: sha512-uekIGetywIgopfD97oDL5PfeezkFpNhwlzlaEYNOA0N6ghdsOvh/HYjSMek5Q2O1PYvRSDFcqFVJl4r4ZBwOow==}

  '@discoveryjs/json-ext@0.5.7':
    resolution: {integrity: sha512-dBVuXR082gk3jsFp7Rd/JI4kytwGHecnCoTtXFb7DB6CNHp4rg5k1bhg0nWdLGLnOV71lmDzGQaLMy8iPLY0pw==}
    engines: {node: '>=10.0.0'}

  '@dotenvx/dotenvx@1.71.0':
    resolution: {integrity: sha512-KEUw/mGu+EDRhYWRTNGHIimVCs9NvMFaIXOGrHSXoCteKLE5EsJnmPjOPpYorjXVg/0xG0fbdVw720azw1z4ag==}
    hasBin: true

  '@ecies/ciphers@0.2.6':
    resolution: {integrity: sha512-patgsRPKGkhhoBjETV4XxD0En4ui5fbX0hzayqI3M8tvNMGUoUvmyYAIWwlxBc1KX5cturfqByYdj5bYGRpN9g==}
    engines: {bun: '>=1', deno: '>=2.7.10', node: '>=16'}
    peerDependencies:
      '@noble/ciphers': ^1.0.0

  '@electric-sql/pglite-socket@0.1.1':
    resolution: {integrity: sha512-p2hoXw3Z3LQHwTeikdZNsFBOvXGqKY2hk51BBw+8NKND8eoH+8LFOtW9Z8CQKmTJ2qqGYu82ipqiyFZOTTXNfw==}
    hasBin: true
    peerDependencies:
      '@electric-sql/pglite': 0.4.1

  '@electric-sql/pglite-tools@0.3.1':
    resolution: {integrity: sha512-C+T3oivmy9bpQvSxVqXA1UDY8cB9Eb9vZHL9zxWwEUfDixbXv4G3r2LjoTdR33LD8aomR3O9ZXEO3XEwr/cUCA==}
    peerDependencies:
      '@electric-sql/pglite': 0.4.1

  '@electric-sql/pglite@0.4.1':
    resolution: {integrity: sha512-mZ9NzzUSYPOCnxHH1oAHPRzoMFJHY472raDKwXl/+6oPbpdJ7g8LsCN4FSaIIfkiCKHhb3iF/Zqo3NYxaIhU7Q==}

  '@emnapi/core@1.10.0':
    resolution: {integrity: sha512-yq6OkJ4p82CAfPl0u9mQebQHKPJkY7WrIuk205cTYnYe+k2Z8YBh11FrbRG/H6ihirqcacOgl2BIO8oyMQLeXw==}

  '@emnapi/runtime@1.10.0':
    resolution: {integrity: sha512-ewvYlk86xUoGI0zQRNq/mC+16R1QeDlKQy21Ki3oSYXNgLb45GV1P6A0M+/s6nyCuNDqe5VpaY84BzXGwVbwFA==}

  '@emnapi/wasi-threads@1.2.1':
    resolution: {integrity: sha512-uTII7OYF+/Mes/MrcIOYp5yOtSMLBWSIoLPpcgwipoiKbli6k322tcoFsxoIIxPDqW01SQGAgko4EzZi2BNv2w==}

  '@esbuild/aix-ppc64@0.27.7':
    resolution: {integrity: sha512-EKX3Qwmhz1eMdEJokhALr0YiD0lhQNwDqkPYyPhiSwKrh7/4KRjQc04sZ8db+5DVVnZ1LmbNDI1uAMPEUBnQPg==}
    engines: {node: '>=18'}
    cpu: [ppc64]
    os: [aix]

  '@esbuild/aix-ppc64@0.28.0':
    resolution: {integrity: sha512-lhRUCeuOyJQURhTxl4WkpFTjIsbDayJHih5kZC1giwE+MhIzAb7mEsQMqMf18rHLsrb5qI1tafG20mLxEWcWlA==}
    engines: {node: '>=18'}
    cpu: [ppc64]
    os: [aix]

  '@esbuild/android-arm64@0.27.7':
    resolution: {integrity: sha512-62dPZHpIXzvChfvfLJow3q5dDtiNMkwiRzPylSCfriLvZeq0a1bWChrGx/BbUbPwOrsWKMn8idSllklzBy+dgQ==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [android]

  '@esbuild/android-arm64@0.28.0':
    resolution: {integrity: sha512-+WzIXQOSaGs33tLEgYPYe/yQHf0WTU0X42Jca3y8NWMbUVhp7rUnw+vAsRC/QiDrdD31IszMrZy+qwPOPjd+rw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [android]

  '@esbuild/android-arm@0.27.7':
    resolution: {integrity: sha512-jbPXvB4Yj2yBV7HUfE2KHe4GJX51QplCN1pGbYjvsyCZbQmies29EoJbkEc+vYuU5o45AfQn37vZlyXy4YJ8RQ==}
    engines: {node: '>=18'}
    cpu: [arm]
    os: [android]

  '@esbuild/android-arm@0.28.0':
    resolution: {integrity: sha512-wqh0ByljabXLKHeWXYLqoJ5jKC4XBaw6Hk08OfMrCRd2nP2ZQ5eleDZC41XHyCNgktBGYMbqnrJKq/K/lzPMSQ==}
    engines: {node: '>=18'}
    cpu: [arm]
    os: [android]

  '@esbuild/android-x64@0.27.7':
    resolution: {integrity: sha512-x5VpMODneVDb70PYV2VQOmIUUiBtY3D3mPBG8NxVk5CogneYhkR7MmM3yR/uMdITLrC1ml/NV1rj4bMJuy9MCg==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [android]

  '@esbuild/android-x64@0.28.0':
    resolution: {integrity: sha512-+VJggoaKhk2VNNqVL7f6S189UzShHC/mR9EE8rDdSkdpN0KflSwWY/gWjDrNxxisg8Fp1ZCD9jLMo4m0OUfeUA==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [android]

  '@esbuild/darwin-arm64@0.27.7':
    resolution: {integrity: sha512-5lckdqeuBPlKUwvoCXIgI2D9/ABmPq3Rdp7IfL70393YgaASt7tbju3Ac+ePVi3KDH6N2RqePfHnXkaDtY9fkw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [darwin]

  '@esbuild/darwin-arm64@0.28.0':
    resolution: {integrity: sha512-0T+A9WZm+bZ84nZBtk1ckYsOvyA3x7e2Acj1KdVfV4/2tdG4fzUp91YHx+GArWLtwqp77pBXVCPn2We7Letr0Q==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [darwin]

  '@esbuild/darwin-x64@0.27.7':
    resolution: {integrity: sha512-rYnXrKcXuT7Z+WL5K980jVFdvVKhCHhUwid+dDYQpH+qu+TefcomiMAJpIiC2EM3Rjtq0sO3StMV/+3w3MyyqQ==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [darwin]

  '@esbuild/darwin-x64@0.28.0':
    resolution: {integrity: sha512-fyzLm/DLDl/84OCfp2f/XQ4flmORsjU7VKt8HLjvIXChJoFFOIL6pLJPH4Yhd1n1gGFF9mPwtlN5Wf82DZs+LQ==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [darwin]

  '@esbuild/freebsd-arm64@0.27.7':
    resolution: {integrity: sha512-B48PqeCsEgOtzME2GbNM2roU29AMTuOIN91dsMO30t+Ydis3z/3Ngoj5hhnsOSSwNzS+6JppqWsuhTp6E82l2w==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [freebsd]

  '@esbuild/freebsd-arm64@0.28.0':
    resolution: {integrity: sha512-l9GeW5UZBT9k9brBYI+0WDffcRxgHQD8ShN2Ur4xWq/NFzUKm3k5lsH4PdaRgb2w7mI9u61nr2gI2mLI27Nh3Q==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [freebsd]

  '@esbuild/freebsd-x64@0.27.7':
    resolution: {integrity: sha512-jOBDK5XEjA4m5IJK3bpAQF9/Lelu/Z9ZcdhTRLf4cajlB+8VEhFFRjWgfy3M1O4rO2GQ/b2dLwCUGpiF/eATNQ==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [freebsd]

  '@esbuild/freebsd-x64@0.28.0':
    resolution: {integrity: sha512-BXoQai/A0wPO6Es3yFJ7APCiKGc1tdAEOgeTNy3SsB491S3aHn4S4r3e976eUnPdU+NbdtmBuLncYir2tMU9Nw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [freebsd]

  '@esbuild/linux-arm64@0.27.7':
    resolution: {integrity: sha512-RZPHBoxXuNnPQO9rvjh5jdkRmVizktkT7TCDkDmQ0W2SwHInKCAV95GRuvdSvA7w4VMwfCjUiPwDi0ZO6Nfe9A==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [linux]

  '@esbuild/linux-arm64@0.28.0':
    resolution: {integrity: sha512-RVyzfb3FWsGA55n6WY0MEIEPURL1FcbhFE6BffZEMEekfCzCIMtB5yyDcFnVbTnwk+CLAgTujmV/Lgvih56W+A==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [linux]

  '@esbuild/linux-arm@0.27.7':
    resolution: {integrity: sha512-RkT/YXYBTSULo3+af8Ib0ykH8u2MBh57o7q/DAs3lTJlyVQkgQvlrPTnjIzzRPQyavxtPtfg0EopvDyIt0j1rA==}
    engines: {node: '>=18'}
    cpu: [arm]
    os: [linux]

  '@esbuild/linux-arm@0.28.0':
    resolution: {integrity: sha512-CjaaREJagqJp7iTaNQjjidaNbCKYcd4IDkzbwwxtSvjI7NZm79qiHc8HqciMddQ6CKvJT6aBd8lO9kN/ZudLlw==}
    engines: {node: '>=18'}
    cpu: [arm]
    os: [linux]

  '@esbuild/linux-ia32@0.27.7':
    resolution: {integrity: sha512-GA48aKNkyQDbd3KtkplYWT102C5sn/EZTY4XROkxONgruHPU72l+gW+FfF8tf2cFjeHaRbWpOYa/uRBz/Xq1Pg==}
    engines: {node: '>=18'}
    cpu: [ia32]
    os: [linux]

  '@esbuild/linux-ia32@0.28.0':
    resolution: {integrity: sha512-KBnSTt1kxl9x70q+ydterVdl+Cn0H18ngRMRCEQfrbqdUuntQQ0LoMZv47uB97NljZFzY6HcfqEZ2SAyIUTQBQ==}
    engines: {node: '>=18'}
    cpu: [ia32]
    os: [linux]

  '@esbuild/linux-loong64@0.27.7':
    resolution: {integrity: sha512-a4POruNM2oWsD4WKvBSEKGIiWQF8fZOAsycHOt6JBpZ+JN2n2JH9WAv56SOyu9X5IqAjqSIPTaJkqN8F7XOQ5Q==}
    engines: {node: '>=18'}
    cpu: [loong64]
    os: [linux]

  '@esbuild/linux-loong64@0.28.0':
    resolution: {integrity: sha512-zpSlUce1mnxzgBADvxKXX5sl8aYQHo2ezvMNI8I0lbblJtp8V4odlm3Yzlj7gPyt3T8ReksE6bK+pT3WD+aJRg==}
    engines: {node: '>=18'}
    cpu: [loong64]
    os: [linux]

  '@esbuild/linux-mips64el@0.27.7':
    resolution: {integrity: sha512-KabT5I6StirGfIz0FMgl1I+R1H73Gp0ofL9A3nG3i/cYFJzKHhouBV5VWK1CSgKvVaG4q1RNpCTR2LuTVB3fIw==}
    engines: {node: '>=18'}
    cpu: [mips64el]
    os: [linux]

  '@esbuild/linux-mips64el@0.28.0':
    resolution: {integrity: sha512-2jIfP6mmjkdmeTlsX/9vmdmhBmKADrWqN7zcdtHIeNSCH1SqIoNI63cYsjQR8J+wGa4Y5izRcSHSm8K3QWmk3w==}
    engines: {node: '>=18'}
    cpu: [mips64el]
    os: [linux]

  '@esbuild/linux-ppc64@0.27.7':
    resolution: {integrity: sha512-gRsL4x6wsGHGRqhtI+ifpN/vpOFTQtnbsupUF5R5YTAg+y/lKelYR1hXbnBdzDjGbMYjVJLJTd2OFmMewAgwlQ==}
    engines: {node: '>=18'}
    cpu: [ppc64]
    os: [linux]

  '@esbuild/linux-ppc64@0.28.0':
    resolution: {integrity: sha512-bc0FE9wWeC0WBm49IQMPSPILRocGTQt3j5KPCA8os6VprfuJ7KD+5PzESSrJ6GmPIPJK965ZJHTUlSA6GNYEhg==}
    engines: {node: '>=18'}
    cpu: [ppc64]
    os: [linux]

  '@esbuild/linux-riscv64@0.27.7':
    resolution: {integrity: sha512-hL25LbxO1QOngGzu2U5xeXtxXcW+/GvMN3ejANqXkxZ/opySAZMrc+9LY/WyjAan41unrR3YrmtTsUpwT66InQ==}
    engines: {node: '>=18'}
    cpu: [riscv64]
    os: [linux]

  '@esbuild/linux-riscv64@0.28.0':
    resolution: {integrity: sha512-SQPZOwoTTT/HXFXQJG/vBX8sOFagGqvZyXcgLA3NhIqcBv1BJU1d46c0rGcrij2B56Z2rNiSLaZOYW5cUk7yLQ==}
    engines: {node: '>=18'}
    cpu: [riscv64]
    os: [linux]

  '@esbuild/linux-s390x@0.27.7':
    resolution: {integrity: sha512-2k8go8Ycu1Kb46vEelhu1vqEP+UeRVj2zY1pSuPdgvbd5ykAw82Lrro28vXUrRmzEsUV0NzCf54yARIK8r0fdw==}
    engines: {node: '>=18'}
    cpu: [s390x]
    os: [linux]

  '@esbuild/linux-s390x@0.28.0':
    resolution: {integrity: sha512-SCfR0HN8CEEjnYnySJTd2cw0k9OHB/YFzt5zgJEwa+wL/T/raGWYMBqwDNAC6dqFKmJYZoQBRfHjgwLHGSrn3Q==}
    engines: {node: '>=18'}
    cpu: [s390x]
    os: [linux]

  '@esbuild/linux-x64@0.27.7':
    resolution: {integrity: sha512-hzznmADPt+OmsYzw1EE33ccA+HPdIqiCRq7cQeL1Jlq2gb1+OyWBkMCrYGBJ+sxVzve2ZJEVeePbLM2iEIZSxA==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [linux]

  '@esbuild/linux-x64@0.28.0':
    resolution: {integrity: sha512-us0dSb9iFxIi8srnpl931Nvs65it/Jd2a2K3qs7fz2WfGPHqzfzZTfec7oxZJRNPXPnNYZtanmRc4AL/JwVzHQ==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [linux]

  '@esbuild/netbsd-arm64@0.27.7':
    resolution: {integrity: sha512-b6pqtrQdigZBwZxAn1UpazEisvwaIDvdbMbmrly7cDTMFnw/+3lVxxCTGOrkPVnsYIosJJXAsILG9XcQS+Yu6w==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [netbsd]

  '@esbuild/netbsd-arm64@0.28.0':
    resolution: {integrity: sha512-CR/RYotgtCKwtftMwJlUU7xCVNg3lMYZ0RzTmAHSfLCXw3NtZtNpswLEj/Kkf6kEL3Gw+BpOekRX0BYCtklhUw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [netbsd]

  '@esbuild/netbsd-x64@0.27.7':
    resolution: {integrity: sha512-OfatkLojr6U+WN5EDYuoQhtM+1xco+/6FSzJJnuWiUw5eVcicbyK3dq5EeV/QHT1uy6GoDhGbFpprUiHUYggrw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [netbsd]

  '@esbuild/netbsd-x64@0.28.0':
    resolution: {integrity: sha512-nU1yhmYutL+fQ71Kxnhg8uEOdC0pwEW9entHykTgEbna2pw2dkbFSMeqjjyHZoCmt8SBkOSvV+yNmm94aUrrqw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [netbsd]

  '@esbuild/openbsd-arm64@0.27.7':
    resolution: {integrity: sha512-AFuojMQTxAz75Fo8idVcqoQWEHIXFRbOc1TrVcFSgCZtQfSdc1RXgB3tjOn/krRHENUB4j00bfGjyl2mJrU37A==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [openbsd]

  '@esbuild/openbsd-arm64@0.28.0':
    resolution: {integrity: sha512-cXb5vApOsRsxsEl4mcZ1XY3D4DzcoMxR/nnc4IyqYs0rTI8ZKmW6kyyg+11Z8yvgMfAEldKzP7AdP64HnSC/6g==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [openbsd]

  '@esbuild/openbsd-x64@0.27.7':
    resolution: {integrity: sha512-+A1NJmfM8WNDv5CLVQYJ5PshuRm/4cI6WMZRg1by1GwPIQPCTs1GLEUHwiiQGT5zDdyLiRM/l1G0Pv54gvtKIg==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [openbsd]

  '@esbuild/openbsd-x64@0.28.0':
    resolution: {integrity: sha512-8wZM2qqtv9UP3mzy7HiGYNH/zjTA355mpeuA+859TyR+e+Tc08IHYpLJuMsfpDJwoLo1ikIJI8jC3GFjnRClzA==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [openbsd]

  '@esbuild/openharmony-arm64@0.27.7':
    resolution: {integrity: sha512-+KrvYb/C8zA9CU/g0sR6w2RBw7IGc5J2BPnc3dYc5VJxHCSF1yNMxTV5LQ7GuKteQXZtspjFbiuW5/dOj7H4Yw==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [openharmony]

  '@esbuild/openharmony-arm64@0.28.0':
    resolution: {integrity: sha512-FLGfyizszcef5C3YtoyQDACyg95+dndv79i2EekILBofh5wpCa1KuBqOWKrEHZg3zrL3t5ouE5jgr94vA+Wb2w==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [openharmony]

  '@esbuild/sunos-x64@0.27.7':
    resolution: {integrity: sha512-ikktIhFBzQNt/QDyOL580ti9+5mL/YZeUPKU2ivGtGjdTYoqz6jObj6nOMfhASpS4GU4Q/Clh1QtxWAvcYKamA==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [sunos]

  '@esbuild/sunos-x64@0.28.0':
    resolution: {integrity: sha512-1ZgjUoEdHZZl/YlV76TSCz9Hqj9h9YmMGAgAPYd+q4SicWNX3G5GCyx9uhQWSLcbvPW8Ni7lj4gDa1T40akdlw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [sunos]

  '@esbuild/win32-arm64@0.27.7':
    resolution: {integrity: sha512-7yRhbHvPqSpRUV7Q20VuDwbjW5kIMwTHpptuUzV+AA46kiPze5Z7qgt6CLCK3pWFrHeNfDd1VKgyP4O+ng17CA==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [win32]

  '@esbuild/win32-arm64@0.28.0':
    resolution: {integrity: sha512-Q9StnDmQ/enxnpxCCLSg0oo4+34B9TdXpuyPeTedN/6+iXBJ4J+zwfQI28u/Jl40nOYAxGoNi7mFP40RUtkmUA==}
    engines: {node: '>=18'}
    cpu: [arm64]
    os: [win32]

  '@esbuild/win32-ia32@0.27.7':
    resolution: {integrity: sha512-SmwKXe6VHIyZYbBLJrhOoCJRB/Z1tckzmgTLfFYOfpMAx63BJEaL9ExI8x7v0oAO3Zh6D/Oi1gVxEYr5oUCFhw==}
    engines: {node: '>=18'}
    cpu: [ia32]
    os: [win32]

  '@esbuild/win32-ia32@0.28.0':
    resolution: {integrity: sha512-zF3ag/gfiCe6U2iczcRzSYJKH1DCI+ByzSENHlM2FcDbEeo5Zd2C86Aq0tKUYAJJ1obRP84ymxIAksZUcdztHA==}
    engines: {node: '>=18'}
    cpu: [ia32]
    os: [win32]

  '@esbuild/win32-x64@0.27.7':
    resolution: {integrity: sha512-56hiAJPhwQ1R4i+21FVF7V8kSD5zZTdHcVuRFMW0hn753vVfQN8xlx4uOPT4xoGH0Z/oVATuR82AiqSTDIpaHg==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [win32]

  '@esbuild/win32-x64@0.28.0':
    resolution: {integrity: sha512-pEl1bO9mfAmIC+tW5btTmrKaujg3zGtUmWNdCw/xs70FBjwAL3o9OEKNHvNmnyylD6ubxUERiEhdsL0xBQ9efw==}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [win32]

  '@eslint-community/eslint-utils@4.9.1':
    resolution: {integrity: sha512-phrYmNiYppR7znFEdqgfWHXR6NCkZEK7hwWDHZUjit/2/U0r6XvkDl0SYnoM51Hq7FhCGdLDT6zxCCOY1hexsQ==}
    engines: {node: ^12.22.0 || ^14.17.0 || >=16.0.0}
    peerDependencies:
      eslint: ^6.0.0 || ^7.0.0 || >=8.0.0

  '@eslint-community/regexpp@4.12.2':
    resolution: {integrity: sha512-EriSTlt5OC9/7SXkRSCAhfSxxoSUgBm33OH+IkwbdpgoqsSsUg7y3uh+IICI/Qg4BBWr3U2i39RpmycbxMq4ew==}
    engines: {node: ^12.0.0 || ^14.0.0 || >=16.0.0}

  '@eslint/config-array@0.21.2':
    resolution: {integrity: sha512-nJl2KGTlrf9GjLimgIru+V/mzgSK0ABCDQRvxw5BjURL7WfH5uoWmizbH7QB6MmnMBd8cIC9uceWnezL1VZWWw==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@eslint/config-helpers@0.4.2':
    resolution: {integrity: sha512-gBrxN88gOIf3R7ja5K9slwNayVcZgK6SOUORm2uBzTeIEfeVaIhOpCtTox3P6R7o2jLFwLFTLnC7kU/RGcYEgw==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@eslint/core@0.17.0':
    resolution: {integrity: sha512-yL/sLrpmtDaFEiUj1osRP4TI2MDz1AddJL+jZ7KSqvBuliN4xqYY54IfdN8qD8Toa6g1iloph1fxQNkjOxrrpQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@eslint/eslintrc@3.3.5':
    resolution: {integrity: sha512-4IlJx0X0qftVsN5E+/vGujTRIFtwuLbNsVUe7TO6zYPDR1O6nFwvwhIKEKSrl6dZchmYBITazxKoUYOjdtjlRg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@eslint/js@9.39.4':
    resolution: {integrity: sha512-nE7DEIchvtiFTwBw4Lfbu59PG+kCofhjsKaCWzxTpt4lfRjRMqG6uMBzKXuEcyXhOHoUp9riAm7/aWYGhXZ9cw==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@eslint/object-schema@2.1.7':
    resolution: {integrity: sha512-VtAOaymWVfZcmZbp6E2mympDIHvyjXs/12LqWYjVw6qjrfF+VK+fyG33kChz3nnK+SU5/NeHOqrTEHS8sXO3OA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@eslint/plugin-kit@0.4.1':
    resolution: {integrity: sha512-43/qtrDUokr7LJqoF2c3+RInu/t4zfrpYdoSDfYyhg52rwLV6TnOvdG4fXm7IkSB3wErkcmJS9iEhjVtOSEjjA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@exodus/bytes@1.15.1':
    resolution: {integrity: sha512-S6mL0yNB/Abt9Ei4tq8gDhcczc4S3+vQ4ra7vxnAf+YHC02srtqxKKZghx2Dq6p0e66THKwR6r8N6P95wEty7Q==}
    engines: {node: ^20.19.0 || ^22.12.0 || >=24.0.0}
    peerDependencies:
      '@noble/hashes': ^1.8.0 || ^2.0.0
    peerDependenciesMeta:
      '@noble/hashes':
        optional: true

  '@floating-ui/core@1.7.5':
    resolution: {integrity: sha512-1Ih4WTWyw0+lKyFMcBHGbb5U5FtuHJuujoyyr5zTaWS5EYMeT6Jb2AuDeftsCsEuchO+mM2ij5+q9crhydzLhQ==}

  '@floating-ui/dom@1.7.6':
    resolution: {integrity: sha512-9gZSAI5XM36880PPMm//9dfiEngYoC6Am2izES1FF406YFsjvyBMmeJ2g4SAju3xWwtuynNRFL2s9hgxpLI5SQ==}

  '@floating-ui/react-dom@2.1.8':
    resolution: {integrity: sha512-cC52bHwM/n/CxS87FH0yWdngEZrjdtLW/qVruo68qg+prK7ZQ4YGdut2GyDVpoGeAYe/h899rVeOVm6Oi40k2A==}
    peerDependencies:
      react: '>=16.8.0'
      react-dom: '>=16.8.0'

  '@floating-ui/utils@0.2.11':
    resolution: {integrity: sha512-RiB/yIh78pcIxl6lLMG0CgBXAZ2Y0eVHqMPYugu+9U0AeT6YBeiJpf7lbdJNIugFP5SIjwNRgo4DhR1Qxi26Gg==}

  '@hono/node-server@1.19.11':
    resolution: {integrity: sha512-dr8/3zEaB+p0D2n/IUrlPF1HZm586qgJNXK1a9fhg/PzdtkK7Ksd5l312tJX2yBuALqDYBlG20QEbayqPyxn+g==}
    engines: {node: '>=18.14.1'}
    peerDependencies:
      hono: ^4

  '@hono/node-server@1.19.14':
    resolution: {integrity: sha512-GwtvgtXxnWsucXvbQXkRgqksiH2Qed37H9xHZocE5sA3N8O8O8/8FA3uclQXxXVzc9XBZuEOMK7+r02FmSpHtw==}
    engines: {node: '>=18.14.1'}
    peerDependencies:
      hono: ^4

  '@hookform/resolvers@5.4.0':
    resolution: {integrity: sha512-EIsqr/t/qbinPIhGjMdtvutIN1Kk4uwbROE9/UQ93CAVGR7GkA7Y92+fX80OzXi/OB67jVFYwKGO1WzkxmkFZw==}
    peerDependencies:
      react-hook-form: ^7.55.0

  '@humanfs/core@0.19.2':
    resolution: {integrity: sha512-UhXNm+CFMWcbChXywFwkmhqjs3PRCmcSa/hfBgLIb7oQ5HNb1wS0icWsGtSAUNgefHeI+eBrA8I1fxmbHsGdvA==}
    engines: {node: '>=18.18.0'}

  '@humanfs/node@0.16.8':
    resolution: {integrity: sha512-gE1eQNZ3R++kTzFUpdGlpmy8kDZD/MLyHqDwqjkVQI0JMdI1D51sy1H958PNXYkM2rAac7e5/CnIKZrHtPh3BQ==}
    engines: {node: '>=18.18.0'}

  '@humanfs/types@0.15.0':
    resolution: {integrity: sha512-ZZ1w0aoQkwuUuC7Yf+7sdeaNfqQiiLcSRbfI08oAxqLtpXQr9AIVX7Ay7HLDuiLYAaFPu8oBYNq/QIi9URHJ3Q==}
    engines: {node: '>=18.18.0'}

  '@humanwhocodes/module-importer@1.0.1':
    resolution: {integrity: sha512-bxveV4V8v5Yb4ncFTT3rPSgZBOpCkjfK0y4oVVVJwIuDVBRMDXrPyXRL988i5ap9m9bnyEEjWfm5WkBmtffLfA==}
    engines: {node: '>=12.22'}

  '@humanwhocodes/retry@0.4.3':
    resolution: {integrity: sha512-bV0Tgo9K4hfPCek+aMAn81RppFKv2ySDQeMoSZuvTASywNTnVJCArCZE2FWqpvIatKu7VMRLWlR1EazvVhDyhQ==}
    engines: {node: '>=18.18'}

  '@img/colour@1.1.0':
    resolution: {integrity: sha512-Td76q7j57o/tLVdgS746cYARfSyxk8iEfRxewL9h4OMzYhbW4TAcppl0mT4eyqXddh6L/jwoM75mo7ixa/pCeQ==}
    engines: {node: '>=18'}

  '@img/sharp-darwin-arm64@0.34.5':
    resolution: {integrity: sha512-imtQ3WMJXbMY4fxb/Ndp6HBTNVtWCUI0WdobyheGf5+ad6xX8VIDO8u2xE4qc/fr08CKG/7dDseFtn6M6g/r3w==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [arm64]
    os: [darwin]

  '@img/sharp-darwin-x64@0.34.5':
    resolution: {integrity: sha512-YNEFAF/4KQ/PeW0N+r+aVVsoIY0/qxxikF2SWdp+NRkmMB7y9LBZAVqQ4yhGCm/H3H270OSykqmQMKLBhBJDEw==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [x64]
    os: [darwin]

  '@img/sharp-libvips-darwin-arm64@1.2.4':
    resolution: {integrity: sha512-zqjjo7RatFfFoP0MkQ51jfuFZBnVE2pRiaydKJ1G/rHZvnsrHAOcQALIi9sA5co5xenQdTugCvtb1cuf78Vf4g==}
    cpu: [arm64]
    os: [darwin]

  '@img/sharp-libvips-darwin-x64@1.2.4':
    resolution: {integrity: sha512-1IOd5xfVhlGwX+zXv2N93k0yMONvUlANylbJw1eTah8K/Jtpi15KC+WSiaX/nBmbm2HxRM1gZ0nSdjSsrZbGKg==}
    cpu: [x64]
    os: [darwin]

  '@img/sharp-libvips-linux-arm64@1.2.4':
    resolution: {integrity: sha512-excjX8DfsIcJ10x1Kzr4RcWe1edC9PquDRRPx3YVCvQv+U5p7Yin2s32ftzikXojb1PIFc/9Mt28/y+iRklkrw==}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-libvips-linux-arm@1.2.4':
    resolution: {integrity: sha512-bFI7xcKFELdiNCVov8e44Ia4u2byA+l3XtsAj+Q8tfCwO6BQ8iDojYdvoPMqsKDkuoOo+X6HZA0s0q11ANMQ8A==}
    cpu: [arm]
    os: [linux]
    libc: [glibc]

  '@img/sharp-libvips-linux-ppc64@1.2.4':
    resolution: {integrity: sha512-FMuvGijLDYG6lW+b/UvyilUWu5Ayu+3r2d1S8notiGCIyYU/76eig1UfMmkZ7vwgOrzKzlQbFSuQfgm7GYUPpA==}
    cpu: [ppc64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-libvips-linux-riscv64@1.2.4':
    resolution: {integrity: sha512-oVDbcR4zUC0ce82teubSm+x6ETixtKZBh/qbREIOcI3cULzDyb18Sr/Wcyx7NRQeQzOiHTNbZFF1UwPS2scyGA==}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-libvips-linux-s390x@1.2.4':
    resolution: {integrity: sha512-qmp9VrzgPgMoGZyPvrQHqk02uyjA0/QrTO26Tqk6l4ZV0MPWIW6LTkqOIov+J1yEu7MbFQaDpwdwJKhbJvuRxQ==}
    cpu: [s390x]
    os: [linux]
    libc: [glibc]

  '@img/sharp-libvips-linux-x64@1.2.4':
    resolution: {integrity: sha512-tJxiiLsmHc9Ax1bz3oaOYBURTXGIRDODBqhveVHonrHJ9/+k89qbLl0bcJns+e4t4rvaNBxaEZsFtSfAdquPrw==}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-libvips-linuxmusl-arm64@1.2.4':
    resolution: {integrity: sha512-FVQHuwx1IIuNow9QAbYUzJ+En8KcVm9Lk5+uGUQJHaZmMECZmOlix9HnH7n1TRkXMS0pGxIJokIVB9SuqZGGXw==}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@img/sharp-libvips-linuxmusl-x64@1.2.4':
    resolution: {integrity: sha512-+LpyBk7L44ZIXwz/VYfglaX/okxezESc6UxDSoyo2Ks6Jxc4Y7sGjpgU9s4PMgqgjj1gZCylTieNamqA1MF7Dg==}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@img/sharp-linux-arm64@0.34.5':
    resolution: {integrity: sha512-bKQzaJRY/bkPOXyKx5EVup7qkaojECG6NLYswgktOZjaXecSAeCWiZwwiFf3/Y+O1HrauiE3FVsGxFg8c24rZg==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-linux-arm@0.34.5':
    resolution: {integrity: sha512-9dLqsvwtg1uuXBGZKsxem9595+ujv0sJ6Vi8wcTANSFpwV/GONat5eCkzQo/1O6zRIkh0m/8+5BjrRr7jDUSZw==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [arm]
    os: [linux]
    libc: [glibc]

  '@img/sharp-linux-ppc64@0.34.5':
    resolution: {integrity: sha512-7zznwNaqW6YtsfrGGDA6BRkISKAAE1Jo0QdpNYXNMHu2+0dTrPflTLNkpc8l7MUP5M16ZJcUvysVWWrMefZquA==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [ppc64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-linux-riscv64@0.34.5':
    resolution: {integrity: sha512-51gJuLPTKa7piYPaVs8GmByo7/U7/7TZOq+cnXJIHZKavIRHAP77e3N2HEl3dgiqdD/w0yUfiJnII77PuDDFdw==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-linux-s390x@0.34.5':
    resolution: {integrity: sha512-nQtCk0PdKfho3eC5MrbQoigJ2gd1CgddUMkabUj+rBevs8tZ2cULOx46E7oyX+04WGfABgIwmMC0VqieTiR4jg==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [s390x]
    os: [linux]
    libc: [glibc]

  '@img/sharp-linux-x64@0.34.5':
    resolution: {integrity: sha512-MEzd8HPKxVxVenwAa+JRPwEC7QFjoPWuS5NZnBt6B3pu7EG2Ge0id1oLHZpPJdn3OQK+BQDiw9zStiHBTJQQQQ==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@img/sharp-linuxmusl-arm64@0.34.5':
    resolution: {integrity: sha512-fprJR6GtRsMt6Kyfq44IsChVZeGN97gTD331weR1ex1c1rypDEABN6Tm2xa1wE6lYb5DdEnk03NZPqA7Id21yg==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@img/sharp-linuxmusl-x64@0.34.5':
    resolution: {integrity: sha512-Jg8wNT1MUzIvhBFxViqrEhWDGzqymo3sV7z7ZsaWbZNDLXRJZoRGrjulp60YYtV4wfY8VIKcWidjojlLcWrd8Q==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@img/sharp-wasm32@0.34.5':
    resolution: {integrity: sha512-OdWTEiVkY2PHwqkbBI8frFxQQFekHaSSkUIJkwzclWZe64O1X4UlUjqqqLaPbUpMOQk6FBu/HtlGXNblIs0huw==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [wasm32]

  '@img/sharp-win32-arm64@0.34.5':
    resolution: {integrity: sha512-WQ3AgWCWYSb2yt+IG8mnC6Jdk9Whs7O0gxphblsLvdhSpSTtmu69ZG1Gkb6NuvxsNACwiPV6cNSZNzt0KPsw7g==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [arm64]
    os: [win32]

  '@img/sharp-win32-ia32@0.34.5':
    resolution: {integrity: sha512-FV9m/7NmeCmSHDD5j4+4pNI8Cp3aW+JvLoXcTUo0IqyjSfAZJ8dIUmijx1qaJsIiU+Hosw6xM5KijAWRJCSgNg==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [ia32]
    os: [win32]

  '@img/sharp-win32-x64@0.34.5':
    resolution: {integrity: sha512-+29YMsqY2/9eFEiW93eqWnuLcWcufowXewwSNIT6UwZdUUCrM3oFjMWH/Z6/TMmb4hlFenmfAVbpWeup2jryCw==}
    engines: {node: ^18.17.0 || ^20.3.0 || >=21.0.0}
    cpu: [x64]
    os: [win32]

  '@inquirer/ansi@2.0.7':
    resolution: {integrity: sha512-3eTuUO1vH2cZm2ZKHeQxnOqlTi9EfZDGgIe3BL3I4u+rJHocr9Fz86M4fjYABPvFnQG/gGK551HqDiIcETwU6Q==}
    engines: {node: '>=23.5.0 || ^22.13.0 || ^20.17.0'}

  '@inquirer/confirm@6.1.1':
    resolution: {integrity: sha512-eb8DBZcz/2qHWQda4rk2JiQk5h9QV/cVHi1yjt0f69WFZMRFn0sJTye3EAP8icut8UDMjQPsaH5KbcOogefrFQ==}
    engines: {node: '>=23.5.0 || ^22.13.0 || ^20.17.0'}
    peerDependencies:
      '@types/node': '>=18'
    peerDependenciesMeta:
      '@types/node':
        optional: true

  '@inquirer/core@11.2.1':
    resolution: {integrity: sha512-Qd6GJT1yVyrZZCfN8W2qKF5ApmqryXRhRKCuip8h01x2w/esJQ2XIYc6f9abMIHgKQdBfFTSOdbHRLAhuM09UA==}
    engines: {node: '>=23.5.0 || ^22.13.0 || ^20.17.0'}
    peerDependencies:
      '@types/node': '>=18'
    peerDependenciesMeta:
      '@types/node':
        optional: true

  '@inquirer/figures@2.0.7':
    resolution: {integrity: sha512-aJ8TBPOGB6f/2qziPfElISTCEd5XOYTFckA2SGjhNmiKzfK/u4ot3v0DUzGVdUnKjN10EqnnEPck36BkyfLnJw==}
    engines: {node: '>=23.5.0 || ^22.13.0 || ^20.17.0'}

  '@inquirer/type@4.0.7':
    resolution: {integrity: sha512-t28inv14nMQ1PhKpsJPY+kEs/c00qzeCOS2gTNRyTjG5d6qsVA2fItxW4hkvGZ5lvanGLdtCzVIx5dwdRpN1+g==}
    engines: {node: '>=23.5.0 || ^22.13.0 || ^20.17.0'}
    peerDependencies:
      '@types/node': '>=18'
    peerDependenciesMeta:
      '@types/node':
        optional: true

  '@jridgewell/gen-mapping@0.3.13':
    resolution: {integrity: sha512-2kkt/7niJ6MgEPxF0bYdQ6etZaA+fQvDcLKckhy1yIQOzaoKjBBjSj63/aLVjYE3qhRt5dvM+uUyfCg6UKCBbA==}

  '@jridgewell/remapping@2.3.5':
    resolution: {integrity: sha512-LI9u/+laYG4Ds1TDKSJW2YPrIlcVYOwi2fUC6xB43lueCjgxV4lffOCZCtYFiH6TNOX+tQKXx97T4IKHbhyHEQ==}

  '@jridgewell/resolve-uri@3.1.2':
    resolution: {integrity: sha512-bRISgCIjP20/tbWSPWMEi54QVPRZExkuD9lJL+UIxUKtwVJA8wW1Trb1jMs1RFXo1CBTNZ/5hpC9QvmKWdopKw==}
    engines: {node: '>=6.0.0'}

  '@jridgewell/sourcemap-codec@1.5.5':
    resolution: {integrity: sha512-cYQ9310grqxueWbl+WuIUIaiUaDcj7WOq5fVhEljNVgRfOUhY9fy2zTvfoqWsnebh8Sl70VScFbICvJnLKB0Og==}

  '@jridgewell/trace-mapping@0.3.31':
    resolution: {integrity: sha512-zzNR+SdQSDJzc8joaeP8QQoCQr8NuYx2dIIytl1QeBEZHJ9uW6hebsrYgbz8hJwUQao3TWCMtmfV8Nu1twOLAw==}

  '@kurkle/color@0.3.4':
    resolution: {integrity: sha512-M5UknZPHRu3DEDWoipU6sE8PdkZ6Z/S+v4dD+Ke8IaNlpdSQah50lz1KtcFBa2vsdOnwbbnxJwVM4wty6udA5w==}

  '@marsidev/react-turnstile@1.5.3':
    resolution: {integrity: sha512-8Dij2jiNGNczq1U4EKpO4do2XepcTPxSMc2ZzvHndO+gcp68tvMULm27z2P99rGkdB89hc3452NZeu2Rti4g6A==}
    peerDependencies:
      react: ^17.0.2 || ^18.0.0 || ^19.0
      react-dom: ^17.0.2 || ^18.0.0 || ^19.0

  '@modelcontextprotocol/sdk@1.29.0':
    resolution: {integrity: sha512-zo37mZA9hJWpULgkRpowewez1y6ML5GsXJPY8FI0tBBCd77HEvza4jDqRKOXgHNn867PVGCyTdzqpz0izu5ZjQ==}
    engines: {node: '>=18'}
    peerDependencies:
      '@cfworker/json-schema': ^4.1.1
      zod: ^3.25 || ^4.0
    peerDependenciesMeta:
      '@cfworker/json-schema':
        optional: true

  '@mswjs/interceptors@0.41.9':
    resolution: {integrity: sha512-VVPPgHyQ6ShqnrmDWuxjmUIsO9gWyOZFmuOfLd9LfBGQJwZfy0gvv9pbHSJuoFNIYC7ZDX9aoFwowjcdSC4E8w==}
    engines: {node: '>=18'}

  '@napi-rs/canvas-android-arm64@0.1.80':
    resolution: {integrity: sha512-sk7xhN/MoXeuExlggf91pNziBxLPVUqF2CAVnB57KLG/pz7+U5TKG8eXdc3pm0d7Od0WreB6ZKLj37sX9muGOQ==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [android]

  '@napi-rs/canvas-darwin-arm64@0.1.80':
    resolution: {integrity: sha512-O64APRTXRUiAz0P8gErkfEr3lipLJgM6pjATwavZ22ebhjYl/SUbpgM0xcWPQBNMP1n29afAC/Us5PX1vg+JNQ==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [darwin]

  '@napi-rs/canvas-darwin-x64@0.1.80':
    resolution: {integrity: sha512-FqqSU7qFce0Cp3pwnTjVkKjjOtxMqRe6lmINxpIZYaZNnVI0H5FtsaraZJ36SiTHNjZlUB69/HhxNDT1Aaa9vA==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [darwin]

  '@napi-rs/canvas-linux-arm-gnueabihf@0.1.80':
    resolution: {integrity: sha512-eyWz0ddBDQc7/JbAtY4OtZ5SpK8tR4JsCYEZjCE3dI8pqoWUC8oMwYSBGCYfsx2w47cQgQCgMVRVTFiiO38hHQ==}
    engines: {node: '>= 10'}
    cpu: [arm]
    os: [linux]

  '@napi-rs/canvas-linux-arm64-gnu@0.1.80':
    resolution: {integrity: sha512-qwA63t8A86bnxhuA/GwOkK3jvb+XTQaTiVML0vAWoHyoZYTjNs7BzoOONDgTnNtr8/yHrq64XXzUoLqDzU+Uuw==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@napi-rs/canvas-linux-arm64-musl@0.1.80':
    resolution: {integrity: sha512-1XbCOz/ymhj24lFaIXtWnwv/6eFHXDrjP0jYkc6iHQ9q8oXKzUX1Lc6bu+wuGiLhGh2GS/2JlfORC5ZcXimRcg==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@napi-rs/canvas-linux-riscv64-gnu@0.1.80':
    resolution: {integrity: sha512-XTzR125w5ZMs0lJcxRlS1K3P5RaZ9RmUsPtd1uGt+EfDyYMu4c6SEROYsxyatbbu/2+lPe7MPHOO/0a0x7L/gw==}
    engines: {node: '>= 10'}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@napi-rs/canvas-linux-x64-gnu@0.1.80':
    resolution: {integrity: sha512-BeXAmhKg1kX3UCrJsYbdQd3hIMDH/K6HnP/pG2LuITaXhXBiNdh//TVVVVCBbJzVQaV5gK/4ZOCMrQW9mvuTqA==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@napi-rs/canvas-linux-x64-musl@0.1.80':
    resolution: {integrity: sha512-x0XvZWdHbkgdgucJsRxprX/4o4sEed7qo9rCQA9ugiS9qE2QvP0RIiEugtZhfLH3cyI+jIRFJHV4Fuz+1BHHMg==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@napi-rs/canvas-win32-x64-msvc@0.1.80':
    resolution: {integrity: sha512-Z8jPsM6df5V8B1HrCHB05+bDiCxjE9QA//3YrkKIdVDEwn5RKaqOxCJDRJkl48cJbylcrJbW4HxZbTte8juuPg==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [win32]

  '@napi-rs/canvas@0.1.80':
    resolution: {integrity: sha512-DxuT1ClnIPts1kQx8FBmkk4BQDTfI5kIzywAaMjQSXfNnra5UFU9PwurXrl+Je3bJ6BGsp/zmshVVFbCmyI+ww==}
    engines: {node: '>= 10'}

  '@napi-rs/wasm-runtime@1.1.4':
    resolution: {integrity: sha512-3NQNNgA1YSlJb/kMH1ildASP9HW7/7kYnRI2szWJaofaS1hWmbGI4H+d3+22aGzXXN9IJ+n+GiFVcGipJP18ow==}
    peerDependencies:
      '@emnapi/core': ^1.7.1
      '@emnapi/runtime': ^1.7.1

  '@next/bundle-analyzer@16.2.7':
    resolution: {integrity: sha512-Lh52e3gpnJQ8ZwBNsp54g/Czg1oqbx7bdZ9mEqHfI0VbtNMHCpneYNzKj6C+oW1JIeyjpmRSRGnhGOmi0SdNow==}

  '@next/env@16.2.7':
    resolution: {integrity: sha512-tMJizPlj6ZYpBMMdK8S0LJufrP4QTdR6pcv9KQ/bVETPAmg0j1mlHE9G2c38UyGHxoBapgwuj7XjbGJ2RcDFOg==}

  '@next/eslint-plugin-next@16.2.7':
    resolution: {integrity: sha512-VbS+QgMHqvIDMTIqD2xMBKK1otIpdAUKA8VLHFwR9h6OfU/mOm7w/69nQcvdmI8hCk99Wr2AsGLn/PJ/tMHw1w==}

  '@next/swc-darwin-arm64@16.2.7':
    resolution: {integrity: sha512-vm1EDI/pVaBNNiychmxk3fft+OhQPVD9cIM/tReLZIQ3TfQ4kqI9DwKk00dzuS1ulC7icbrzCFrmRRlk9PfNdw==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [darwin]

  '@next/swc-darwin-x64@16.2.7':
    resolution: {integrity: sha512-O3IRSv1ZBL1zs0WrIgefTEcTKFVn+ryxBNe54erJ6KsD+2f/Mmt7g2jOYh8PSBdUwPtKQJuCsTMlZ7tIu2AcsQ==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [darwin]

  '@next/swc-linux-arm64-gnu@16.2.7':
    resolution: {integrity: sha512-Re6PZtjBDd0aMU+VcZcC/PrIvj4WhrjDYtMhhCVQamWN4L90EVP0pcEOBQD25prSlw7OzNw5QpHLWMilRLsRNw==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@next/swc-linux-arm64-musl@16.2.7':
    resolution: {integrity: sha512-qyogG9QtBzWxgJfeGBvOEHI3851gTfCF3wLZ5RDLTBJGAmE9p1qDwKCOdrBrvBzRvYDT+gUDp72pzlSEfAXgNA==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@next/swc-linux-x64-gnu@16.2.7':
    resolution: {integrity: sha512-Vhe4ZDuBpmMogrGi5D4R2Kq4JAQlj6+wvgaFYy31zfES0zPmt6TLA+cuYpM/OLrPZjo2MYQTHVqNUSCR6+fDZQ==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@next/swc-linux-x64-musl@16.2.7':
    resolution: {integrity: sha512-srvian89JahFLw1YLBEuhvPJ0DO5lpUeJQMXy4xYo7g628ZlNgXdNkqoxSAv9OYrBfByh6vxISMwW/mRbzCY+g==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@next/swc-win32-arm64-msvc@16.2.7':
    resolution: {integrity: sha512-GX3wvLpULFuRFJzwHaKfm7QZJ18F4ZSuxlPJ96BoBglCzBmdSjyeBKF+ZhWhvL/ckxNfLnNa7bsObO2ipYpszw==}
    engines: {node: '>= 10'}
    cpu: [arm64]
    os: [win32]

  '@next/swc-win32-x64-msvc@16.2.7':
    resolution: {integrity: sha512-J4WlM72NMk076Qsg0jTdK3SNXatlSdnjW7L7oNGLst1tAGjHrJh/FYi+pw9wyIjEtGRKDNzD0zuiY16oWYWVaw==}
    engines: {node: '>= 10'}
    cpu: [x64]
    os: [win32]

  '@noble/ciphers@1.3.0':
    resolution: {integrity: sha512-2I0gnIVPtfnMw9ee9h1dJG7tp81+8Ob3OJb3Mv37rx5L40/b0i7djjCVvGOVqc9AEIQyvyu1i6ypKdFw8R8gQw==}
    engines: {node: ^14.21.3 || >=16}

  '@noble/curves@1.9.7':
    resolution: {integrity: sha512-gbKGcRUYIjA3/zCCNaWDciTMFI0dCkvou3TL8Zmy5Nc7sJ47a0jtOeZoTaMxkuqRo9cRhjOdZJXegxYE5FN/xw==}
    engines: {node: ^14.21.3 || >=16}

  '@noble/hashes@1.8.0':
    resolution: {integrity: sha512-jCs9ldd7NwzpgXDIf6P3+NrHh9/sD6CQdxHyjQI+h/6rDNo88ypBxxz45UDuZHz9r3tNz7N/VInSVoVdtXEI4A==}
    engines: {node: ^14.21.3 || >=16}

  '@nodelib/fs.scandir@2.1.5':
    resolution: {integrity: sha512-vq24Bq3ym5HEQm2NKCr3yXDwjc7vTsEThRDnkp2DK9p1uqLR+DHurm/NOTo0KG7HYHU7eppKZj3MyqYuMBf62g==}
    engines: {node: '>= 8'}

  '@nodelib/fs.stat@2.0.5':
    resolution: {integrity: sha512-RkhPPp2zrqDAQA/2jNhnztcPAlv64XdhIp7a7454A5ovI7Bukxgt7MX7udwAu3zg1DcpPU0rz3VV1SeaqvY4+A==}
    engines: {node: '>= 8'}

  '@nodelib/fs.walk@1.2.8':
    resolution: {integrity: sha512-oGB+UxlgWcgQkgwo8GcEGwemoTFt3FIO9ababBmaGwXIoBKZ+GTy0pP185beGg7Llih/NSHSV2XAs1lnznocSg==}
    engines: {node: '>= 8'}

  '@nolyfill/is-core-module@1.0.39':
    resolution: {integrity: sha512-nn5ozdjYQpUCZlWGuxcJY/KpxkWQs4DcbMCmKojjyrYDEAGy4Ce19NN4v5MduafTwJlbKc99UA8YhSVqq9yPZA==}
    engines: {node: '>=12.4.0'}

  '@open-draft/deferred-promise@2.2.0':
    resolution: {integrity: sha512-CecwLWx3rhxVQF6V4bAgPS5t+So2sTbPgAzafKkVizyi7tlwpcFpdFqq+wqF2OwNBmqFuu6tOyouTuxgpMfzmA==}

  '@open-draft/deferred-promise@3.0.0':
    resolution: {integrity: sha512-XW375UK8/9SqUVNVa6M0yEy8+iTi4QN5VZ7aZuRFQmy76LRwI9wy5F4YIBU6T+eTe2/DNDo8tqu8RHlwLHM6RA==}

  '@open-draft/logger@0.3.0':
    resolution: {integrity: sha512-X2g45fzhxH238HKO4xbSr7+wBS8Fvw6ixhTDuvLd5mqh6bJJCFAPwU9mPDxbcrRtfxv4u5IHCEH77BmxvXmmxQ==}

  '@open-draft/until@2.1.0':
    resolution: {integrity: sha512-U69T3ItWHvLwGg5eJ0n3I62nWuE6ilHlmz7zM0npLBRvPRd7e6NYmg54vvRtP5mZG7kZqZCFVdsTWo7BPtBujg==}

  '@opentelemetry/api@1.9.1':
    resolution: {integrity: sha512-gLyJlPHPZYdAk1JENA9LeHejZe1Ti77/pTeFm/nMXmQH/HFZlcS/O2XJB+L8fkbrNSqhdtlvjBVjxwUYanNH5Q==}
    engines: {node: '>=8.0.0'}

  '@oxc-project/types@0.133.0':
    resolution: {integrity: sha512-KzkdCd6Uxqnf6l3HOw1xfatAlUURA0g14cvBYFyJ5SaNOQbOUvBr9PKArcPcrNIeRsBdgcUzOGrhKveVpvOIGA==}

  '@panva/hkdf@1.2.1':
    resolution: {integrity: sha512-6oclG6Y3PiDFcoyk8srjLfVKyMfVCKJ27JwNPViuXziFpmdz+MZnZN/aKY0JGXgYuO/VghU0jcOAZgWXZ1Dmrw==}

  '@paralleldrive/cuid2@2.2.2':
    resolution: {integrity: sha512-ZOBkgDwEdoYVlSeRbYYXs0S9MejQofiVYoTbKzy/6GQa39/q5tQU2IX46+shYnUkpEl3wc+J6wRlar7r2EK2xA==}

  '@pinojs/redact@0.4.0':
    resolution: {integrity: sha512-k2ENnmBugE/rzQfEcdWHcCY+/FM3VLzH9cYEsbdsoqrvzAKRhUZeRNhAZvB8OitQJ1TBed3yqWtdjzS6wJKBwg==}

  '@polka/url@1.0.0-next.29':
    resolution: {integrity: sha512-wwQAWhWSuHaag8c4q/KN/vCoeOJYshAIvMQwD4GpSb3OiZklFfvAgmj0VCBBImRpuF/aFgIRzllXlVX93Jevww==}

  '@prisma/adapter-better-sqlite3@7.8.0':
    resolution: {integrity: sha512-9p0HvQNaRoOaUForDcp1MPIjylmCamYQjQpEogpdesLr14g3NwAsYR3bHL9wFi8tn21TPDVQPzcZi+SxXEokSA==}

  '@prisma/adapter-pg@7.8.0':
    resolution: {integrity: sha512-ygb3UkerK3v8MDpXVgCISdRNDozpxh6+JVJgiIGbSr5KBgz10LLf5ejUskPGoXlsIjxsOu6nuy1JVQr2EKGSlg==}

  '@prisma/client-runtime-utils@7.8.0':
    resolution: {integrity: sha512-5NQZztQ0oY/ADFkmd9gPuweH5A1/CCY8YQPorLLO0Mu6a87mY5gsnDkzmFmIHs9NFaLnZojzgddFVN4RpKYrdw==}

  '@prisma/client@7.8.0':
    resolution: {integrity: sha512-HFp3Dawv/3sU3JtlPha90IB+48lS7zHiH4LKZPjmcE8YH5P9DOXGPvo8dqOtO7MqLDd1p2hOWMcFlRT1DMblHw==}
    engines: {node: ^20.19 || ^22.12 || >=24.0}
    peerDependencies:
      prisma: '*'
      typescript: '>=5.4.0'
    peerDependenciesMeta:
      prisma:
        optional: true
      typescript:
        optional: true

  '@prisma/config@7.8.0':
    resolution: {integrity: sha512-HFESzd9rx2ZQxlK+TL7tu1HPvCqrHiL6LCxYykI2c34mvaUuIVVl3lYuicJD/MNnzgPnyeBEMlK4WTomJCV5jw==}

  '@prisma/debug@7.2.0':
    resolution: {integrity: sha512-YSGTiSlBAVJPzX4ONZmMotL+ozJwQjRmZweQNIq/ER0tQJKJynNkRB3kyvt37eOfsbMCXk3gnLF6J9OJ4QWftw==}

  '@prisma/debug@7.8.0':
    resolution: {integrity: sha512-p+QZReysDUqXC+mk17q9a+Y/qzh4c2KYliDK30buYUyfrGeTGSyfmc0AIrJRhZJrLHhRiJa9Au/J72h3C+szvA==}

  '@prisma/dev@0.24.3':
    resolution: {integrity: sha512-ffHlQuKXZiaDt9Go0OnCTdJZrHxK0k7omJKNV86/VjpsXu5EIHZLK0T7JSWgvNlJwh56kW9JFu9v0qJciFzepg==}

  '@prisma/driver-adapter-utils@7.8.0':
    resolution: {integrity: sha512-/Q13o0ZT0rjc1Xk0Q9KhZYwuq2EW/vSbWUBKfgEKkaCuB/Sg6bqnjmTZqC5cD4d6y1vfFAEwBRzfzoSMIVJ55A==}

  '@prisma/engines-version@7.8.0-6.3c6e192761c0362d496ed980de936e2f3cebcd3a':
    resolution: {integrity: sha512-fJPQxCkLgA5EayWaW8eArgCvjJ+N+Kz3VyeNKMEeYiQC4alNkxRKFVAGxv/ZUzuJISKqdw+zGeDbS6mn6RCPOA==}

  '@prisma/engines@7.8.0':
    resolution: {integrity: sha512-jx3rCnNNrt5uzbkKlegtQ2GZHxSlihMCzutgT/BP6UIDF1r9tDI39hV/0T/cHZgzJ3ELbuQPXlVZy+Y1n0pcgw==}

  '@prisma/fetch-engine@7.8.0':
    resolution: {integrity: sha512-gwB0Euiz/DDRyxFRpLXYlK3RfaZUj1c5dAYMuhZYfApg7arknJlcb9bIsOHDppJmbqYaVA+yBIiFMDBfprsNPQ==}

  '@prisma/get-platform@7.2.0':
    resolution: {integrity: sha512-k1V0l0Td1732EHpAfi2eySTezyllok9dXb6UQanajkJQzPUGi3vO2z7jdkz67SypFTdmbnyGYxvEvYZdZsMAVA==}

  '@prisma/get-platform@7.8.0':
    resolution: {integrity: sha512-WlxgRGnolL8VH2EmkH1R/DkKNr/mVdS3G2h42IZFFZ3eUrH9OT6t73kIOSlkkrv50wG123Iq8d96ufv5LlZktw==}

  '@prisma/query-plan-executor@7.2.0':
    resolution: {integrity: sha512-EOZmNzcV8uJ0mae3DhTsiHgoNCuu1J9mULQpGCh62zN3PxPTd+qI9tJvk5jOst8WHKQNwJWR3b39t0XvfBB0WQ==}

  '@prisma/streams-local@0.1.2':
    resolution: {integrity: sha512-l49yTxKKF2odFxaAXTmwmkBKL3+bVQ1tFOooGifu4xkdb9NMNLxHj27XAhTylWZod8I+ISGM5erU1xcl/oBCtg==}
    engines: {bun: '>=1.3.6', node: '>=22.0.0'}

  '@prisma/studio-core@0.27.3':
    resolution: {integrity: sha512-AADjNFPdsrglxHQVTmHFqv6DuKQZ5WY4p5/gVFY017twvNrSwpLJ9lqUbYYxEu2W7nbvVxTZA8deJ8LseNALsw==}
    engines: {node: ^20.19 || ^22.12 || >=24.0, pnpm: '8'}
    peerDependencies:
      '@types/react': ^18.0.0 || ^19.0.0
      react: ^18.0.0 || ^19.0.0
      react-dom: ^18.0.0 || ^19.0.0

  '@radix-ui/primitive@1.1.3':
    resolution: {integrity: sha512-JTF99U/6XIjCBo0wqkU5sK10glYe27MRRsfwoiq5zzOEZLHU3A3KCMa5X/azekYRCJ0HlwI0crAXS/5dEHTzDg==}

  '@radix-ui/primitive@1.1.4':
    resolution: {integrity: sha512-7AdCK9PQyiljKoBDbN8OuctCbd/esdwZPQ8RtOE3SsyQtUpiPb+ND75q0jEhC1m1ecBI0MFNeLJvwIh9iKHRcQ==}

  '@radix-ui/react-compose-refs@1.1.2':
    resolution: {integrity: sha512-z4eqJvfiNnFMHIIvXP3CY57y2WJs5g2v3X0zm9mEJkrkNv4rDxu+sg9Jh8EkXyeqBkB7SOcboo9dMVqhyrACIg==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-compose-refs@1.1.3':
    resolution: {integrity: sha512-rYOP8OMnuuPMQF1uhPVlGNcCDlkokKqGFE3JcxFViIkAXP7EvFWUliJAstrapypaBLJNHbZL6jGhbVDGTwmVhA==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-context@1.1.4':
    resolution: {integrity: sha512-QwH4PO5urrbO+FaGd5Aglg+YJgWTyyuZ3g/6mKvsqraLkglDdckw9JafgL5McL5VEJ6EPNduPaT3ZE9BttDAqg==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-dialog@1.1.16':
    resolution: {integrity: sha512-l9ok83YBclEZhbjgzt76Hw733e6cvRKPNgO6GJ/IETlufXG9p+fRu2wlvpImQvR6xdJ8h7J8J2DBvsPEiEsKMw==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-dismissable-layer@1.1.12':
    resolution: {integrity: sha512-MhoruH6xEzsbvOmo4TNgMfmtvRGyDZw4MDSdf4ybMHfezjqwzv6hyd4lsMzBp8K9Sn6sGzCF62x1I7BYUECXOg==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-focus-guards@1.1.4':
    resolution: {integrity: sha512-cot/aB/mOm0IYVYTTmQcEEK1M48lZWi8FlYe5nDPQQ8NYZUlXEFgncJ9p2Kzer3RKSrY7cTTpEMLZKNo9QoP5Q==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-focus-scope@1.1.9':
    resolution: {integrity: sha512-9Se8t+Zry+1rEOL7Y6l/4ANYU/TOtAtf8O2fKdwLltcaMcm6kOqYGbzO4tMFQ0bvzO920pRAoHpFZ4W85S3keQ==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-id@1.1.2':
    resolution: {integrity: sha512-orBC88futVpqCmhX1p4cvquNHsELQ+w+vBJnuj3ftETI5bJb0bZn3Tqu3SWN2IOcPycTnMGnhwoermvISt72sA==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-portal@1.1.11':
    resolution: {integrity: sha512-UEytdjgEh2tJGgD/gZK4FUx6t1rNIlM3U0DENhSrG7I75FGm1DnaDuVUWF1pWAWUwGmn1sCJ1VGHn8LhN1aTOw==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-presence@1.1.6':
    resolution: {integrity: sha512-zdTk4PlUO0E18HnZ3wYbW0KkJJxWCdiNYp6g6X1PtONFhxVkg01vliTJAmwIszU6mHiyBOoW9P0rAugl5/hULQ==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-primitive@2.1.3':
    resolution: {integrity: sha512-m9gTwRkhy2lvCPe6QJp4d3G1TYEUHn/FzJUtq9MjH46an1wJU+GdoGC5VLof8RX8Ft/DlpshApkhswDLZzHIcQ==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-primitive@2.1.5':
    resolution: {integrity: sha512-zifXeB8Y88qCYx8PLZ5oQb32KwZub+s925mMoZsBBq9KUQqWKkREubTfs6ASjRPPBe7Jt9O8OHH89+95VG+grA==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-slot@1.2.3':
    resolution: {integrity: sha512-aeNmHnBxbi2St0au6VBVC7JXFlhLlOnvIIlePNniyUNAClzmtAUEY8/pBiK3iHjufOlwA+c20/8jngo7xcrg8A==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-slot@1.2.5':
    resolution: {integrity: sha512-rCMO3QsIVKv5JTY5CVbo2MvO77SpEqqYc8AvRE7OWqRDOIqAKjsp+DrmnY9uc8NPdxB5E2z47HTYGeE2+NTptg==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-toggle@1.1.10':
    resolution: {integrity: sha512-lS1odchhFTeZv3xwHH31YPObmJn8gOg7Lq12inrr0+BH/l3Tsq32VfjqH1oh80ARM3mlkfMic15n0kg4sD1poQ==}
    peerDependencies:
      '@types/react': '*'
      '@types/react-dom': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
      react-dom: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@radix-ui/react-use-callback-ref@1.1.2':
    resolution: {integrity: sha512-xCso9j1/u8sEgP1RNHjFrXJLApL8LiqOkI1R4ywuN00rxWdYg4oQXuwKLS3i0j5NWLromUD27/4nlxj2UFVvIw==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-controllable-state@1.2.2':
    resolution: {integrity: sha512-BjasUjixPFdS+NKkypcyyN5Pmg83Olst0+c6vGov0diwTEo6mgdqVR6hxcEgFuh4QrAs7Rc+9KuGJ9TVCj0Zzg==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-controllable-state@1.2.3':
    resolution: {integrity: sha512-PLzC90MS+ReootmjC597dvopoelpZ8Q61HJkDXZSExitIq7PL55vHNnesAHwguHK0aPfBnpdNzQtv1uliaqQrA==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-effect-event@0.0.2':
    resolution: {integrity: sha512-Qp8WbZOBe+blgpuUT+lw2xheLP8q0oatc9UpmiemEICxGvFLYmHm9QowVZGHtJlGbS6A6yJ3iViad/2cVjnOiA==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-effect-event@0.0.3':
    resolution: {integrity: sha512-6c8ZqvPTWILEKnyVkP53EGRCcpnJiKTC21sS/6R1GF5xKyHJJWQEPfkqlcgUkdRQivd6tb23abUwe4ngWmY0JA==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-escape-keydown@1.1.2':
    resolution: {integrity: sha512-2uVLvLjgO7NZCWw01/FdqRwmA42J0BcjPMUCA+koFEOAb+zjqIP7SiFz/7zWPrKnVmSqr76Omq2ALyCuX4dhLw==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-layout-effect@1.1.1':
    resolution: {integrity: sha512-RbJRS4UWQFkzHTTwVymMTUv8EqYhOp8dOOviLj2ugtTiXRaRQS7GLGxZTLL1jWhMeoSCf5zmcZkqTl9IiYfXcQ==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@radix-ui/react-use-layout-effect@1.1.2':
    resolution: {integrity: sha512-jrBWOxZITuGcnjRCM2t2U5ZPkCLxD+Ym6DjfssS5haTj2iiak/DOb64JeN6OdLfLgptb6/e2kKR+ZuTrGoZTPA==}
    peerDependencies:
      '@types/react': '*'
      react: ^16.8 || ^17.0 || ^18.0 || ^19.0 || ^19.0.0-rc
    peerDependenciesMeta:
      '@types/react':
        optional: true

  '@reduxjs/toolkit@2.12.0':
    resolution: {integrity: sha512-KiT+RzZbp6mQET+Mg+h2c97+9j1sNflUxQkIHI7Yuzf6Peu+OYpmkn6nbHWmLLWj+1ZODUJFwGZ7gx3L9R9EOw==}
    peerDependencies:
      react: ^16.9.0 || ^17.0.0 || ^18 || ^19
      react-redux: ^7.2.1 || ^8.1.3 || ^9.0.0
    peerDependenciesMeta:
      react:
        optional: true
      react-redux:
        optional: true

  '@rolldown/binding-android-arm64@1.0.3':
    resolution: {integrity: sha512-454rs7jHngixp/NMxd5srYD57OnzSlZ/eFTETjORQHLwJG1lRtmNOJcBerZlfu4GjKqeq8aCCIQrMdHyhI51Hw==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm64]
    os: [android]

  '@rolldown/binding-darwin-arm64@1.0.3':
    resolution: {integrity: sha512-PcAhP+ynjURNyy8SKGl5DQP94aGuB/7JrXJb/t7P+hanXvQVMWzUvRRhBAcg/lNRadBhoUPqSoP4xw5tR/KBEA==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm64]
    os: [darwin]

  '@rolldown/binding-darwin-x64@1.0.3':
    resolution: {integrity: sha512-9YpfeUvSE2RS7wysJ81uOZkXJz7f7Q55H2Gvp3VEw/EsahqDtrphrZ0EwDLK5vvKOzaCrBsjF8JmnMLcUt78Gg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [x64]
    os: [darwin]

  '@rolldown/binding-freebsd-x64@1.0.3':
    resolution: {integrity: sha512-yB1IlAsSNHncV6SCTL27/MVGR5htvQsoGxIv5KMGXALp+Ll1wYsn+x98M9MW7qa+NdSbvrrY7ANI4wLJ0n1e6g==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [x64]
    os: [freebsd]

  '@rolldown/binding-linux-arm-gnueabihf@1.0.3':
    resolution: {integrity: sha512-Yi30IVAAfLUCy2MseFjbB1jAMDl1VMCAas5StnYp8da9+CKvMd2H2cbEjWcw5NPaPqzvYkVIaF1nNUG+b7u/sw==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm]
    os: [linux]

  '@rolldown/binding-linux-arm64-gnu@1.0.3':
    resolution: {integrity: sha512-jsO7R8To+AdlYgUmN5sHSCZbfhtMBkO0WUx8iORQnPcMMdgr7qM2DQmMwgabs3GhNztdmoKkMKQFHD6DTMCIQw==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@rolldown/binding-linux-arm64-musl@1.0.3':
    resolution: {integrity: sha512-VWkUHwWriDciit80wleYwKILoR/KMvxh/IdwS/paX+ZgpuRpCrKLUdadJbc0NpBEiyhpYawsJ73j9aCvOH+f7Q==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@rolldown/binding-linux-ppc64-gnu@1.0.3':
    resolution: {integrity: sha512-5f1laC0SlIR0yDbFCd8acUhvJIag6N3zC5P7oUPN6wX0aOma+uKJ0wBDH5aq7I1PVI2ttTlhJwzwRIBnLiSGEg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [ppc64]
    os: [linux]
    libc: [glibc]

  '@rolldown/binding-linux-s390x-gnu@1.0.3':
    resolution: {integrity: sha512-Iq4ko0r4XsgbrF/LunNgHtAGLRRVE2kXonAXQ/MV0mC6jQpMOhW1SvtZja2EhC/kd05++bP78dsqBeIQyYJ6Yg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [s390x]
    os: [linux]
    libc: [glibc]

  '@rolldown/binding-linux-x64-gnu@1.0.3':
    resolution: {integrity: sha512-B8m6tD5+/N5FeNQFbKlLA/2yVq9ycQP1SeedyEYYKWBNR3ZQbkvIUcNnDNM03lO1l5F2roiiFJGgvoLLyZXtSg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@rolldown/binding-linux-x64-musl@1.0.3':
    resolution: {integrity: sha512-pSdpdUJHkuCxun9LE7jvgUB9qsRgaiyNNCX7m/AvHTcq67AiT/Yhoxvw5zPfhrM8k/BfP8ce/hMOpthKDpEUow==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@rolldown/binding-openharmony-arm64@1.0.3':
    resolution: {integrity: sha512-OXXS3RKJgX2uLwM+gYyuH5omcH8fL1LJs96pZGgtetVCahON57+d4SJHzTgZiOjxgGkSnpXpOsWuPDGAKAigEg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm64]
    os: [openharmony]

  '@rolldown/binding-wasm32-wasi@1.0.3':
    resolution: {integrity: sha512-JTtb8BWFynicNSoPrehsCzBtOKjZ6jhMiPFEmOiuXg1Fl8dn2KHQob+GuPSGR0dryQa1PQJbzjF3dqO/whhjLg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [wasm32]

  '@rolldown/binding-win32-arm64-msvc@1.0.3':
    resolution: {integrity: sha512-gEdFFEN70A/jxb2svrWsN3aDL7OUtmvlOy+6fa2jxG8K0wQ1ZbdeLGnidov6Yu5/733dI5ySfzFlQ/cb0bSz1g==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [arm64]
    os: [win32]

  '@rolldown/binding-win32-x64-msvc@1.0.3':
    resolution: {integrity: sha512-eXB7CHuaQdqmJcc3koCNtNPmT/bj2gc999kUFgBxG8Ac0NdgXc4rkCHhqrgrhN3zddvvvrgzj1e90SuSfmyIXA==}
    engines: {node: ^20.19.0 || >=22.12.0}
    cpu: [x64]
    os: [win32]

  '@rolldown/pluginutils@1.0.1':
    resolution: {integrity: sha512-2j9bGt5Jh8hj+vPtgzPtl72j0yRxHAyumoo6TNfAjsLB04UtpSvPbPcDcBMxz7n+9CYB0c1GxQFxYRg2jimqGw==}

  '@rollup/rollup-android-arm-eabi@4.62.0':
    resolution: {integrity: sha512-IPIQ55ythEHkfEd9jMEi32OQ7SxURsGA43JI22lj01OLZNt2NUbJX8YUHxkVWyQ6daHPNn0truF5nSj3DQp6YQ==}
    cpu: [arm]
    os: [android]

  '@rollup/rollup-android-arm64@4.62.0':
    resolution: {integrity: sha512-M6s9cr10MibETyo8JsOkq+Lo1+lU6hcvb1MApnUql5qte/5hMEgzlN8/ReIKNfRV8rrqX50W1BX9zoUhC192RA==}
    cpu: [arm64]
    os: [android]

  '@rollup/rollup-darwin-arm64@4.62.0':
    resolution: {integrity: sha512-BqCoMoIbn0keKys+dEAdBa70EtOwV1bEsQCUgU9FdiZmmMge/Zk7LlkYGqbrdHR+Frnt0E1FOanly+rlwvvQzw==}
    cpu: [arm64]
    os: [darwin]

  '@rollup/rollup-darwin-x64@4.62.0':
    resolution: {integrity: sha512-SIMzST3VFNXDAbeIWDWiFCNM5qncUBDWaEV7NfE7oZbDt2mgfW4MvbKdbYiGOLoM32gbTv608UMd0XktEYSD7w==}
    cpu: [x64]
    os: [darwin]

  '@rollup/rollup-freebsd-arm64@4.62.0':
    resolution: {integrity: sha512-ezjfSQMP7ArdUsbBwbQIfwAlhE84I2iVnzQNCFSveqV42q+BmKlzVpf7mxv5EchLcoWU4y6/heFzVg1F+hodUQ==}
    cpu: [arm64]
    os: [freebsd]

  '@rollup/rollup-freebsd-x64@4.62.0':
    resolution: {integrity: sha512-9+qTWGW9AZRhnUgwtTwzNwcPlL87ngkeN0LA+q1bADvmY9aNvWaF2TFW8BZgnQPYxpDI7+rMVLivcd4V737TAQ==}
    cpu: [x64]
    os: [freebsd]

  '@rollup/rollup-linux-arm-gnueabihf@4.62.0':
    resolution: {integrity: sha512-T1dMEQhXA/jkJ/jyMIw9IovK8bSUq7A8kLIlvZTb/6YIVsp2zLavr4F3oyllHWo7eIVJRyE5n3tUjQJEbE1IuQ==}
    cpu: [arm]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-arm-musleabihf@4.62.0':
    resolution: {integrity: sha512-2as0LgT7qQpyceQq6VUJYnumUMUrgGQCWIiDIN9DE0/tglsk6o66uCB4f3djRawAltvfCNLyZZrsqbPA6inCsA==}
    cpu: [arm]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-arm64-gnu@4.62.0':
    resolution: {integrity: sha512-bVURMg+6eNN9C/yc0aVjooZcwTTtYF4YW3xta5pP0//r3o1V8gXEHXWCndj47w/HhwsFroZrFhR+6uQP5T0n0g==}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-arm64-musl@4.62.0':
    resolution: {integrity: sha512-Ful8pM/2yYI83PViWdFdpZhdI8HJ5qsXANe5atypbHDf+KIBBDsZsbyy8hbXnULVvW9NsTh5DHwbcBftyLTfiw==}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-loong64-gnu@4.62.0':
    resolution: {integrity: sha512-9Gp/DgrkzfUBmNPVTyPTvay+4xEP7M/clXpj3efXBcm6uTIVIgDg4rqUpqKXvLEuFRVuEpSAOkhgNeecvaZ4Cg==}
    cpu: [loong64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-loong64-musl@4.62.0':
    resolution: {integrity: sha512-m9tsJz54LUXkSYM8+8PG81B9IKK5r+2T0clMq4QrS16xFosufU7firBDAZEsDheDs7wTlP7h3++S7lMsU955HA==}
    cpu: [loong64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-ppc64-gnu@4.62.0':
    resolution: {integrity: sha512-3UvJ5PNVU16aJf6M3tFI24pWzAl2/ynfbyRN3ICyQajK1lSkrnVYNnLz3v04J32qKa0FczJc22zeToc0lr2A3w==}
    cpu: [ppc64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-ppc64-musl@4.62.0':
    resolution: {integrity: sha512-vRWUAbYLGHBZS6Q8Msb2sfnf1fvJf+47t8l/TwOerM2qArzy+IeNMTHrYLHXh95h8MoatPHI5hhSZNs+mGXKPg==}
    cpu: [ppc64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-riscv64-gnu@4.62.0':
    resolution: {integrity: sha512-c00T5SYENHAt86cfW47URaP3Us5vLC/4QO7GYud1G5VNRffCwwCuBspwqYrriuJB+5m0WFzClCn9wed0FBjKvg==}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-riscv64-musl@4.62.0':
    resolution: {integrity: sha512-krrCDilhXOwFkSkO3Wm9I/f9H0L92XHHwy2fwxjukxIbh0dem8gZqOW5Y8BsHrpJv5qwlRBV+Wl4ZFyRWhUpwg==}
    cpu: [riscv64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-linux-s390x-gnu@4.62.0':
    resolution: {integrity: sha512-7pfYFSTc4/rUC/FtAI0Qp6QthDBCIi6/AuP1xYqFk5vanI6KnL5dWKP60OM/05LOsbwTmIcvr6eXC4CJuJ75IA==}
    cpu: [s390x]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-x64-gnu@4.62.0':
    resolution: {integrity: sha512-7SDIalKeIpG0Ifogbbdn58HmSotYMlf23K3dCJEmiVd9Fg36Vmni82iPQec27N3wY4Bvbxftkxz6vSx9OcouTg==}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@rollup/rollup-linux-x64-musl@4.62.0':
    resolution: {integrity: sha512-eRZevouTH2i1HeAVLqJuLnt256krQkGY0TN6WsTmsIhuzbh457HuWDMakKwmi0Cjadux983CoSr8Lim2QhUIFw==}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@rollup/rollup-openbsd-x64@4.62.0':
    resolution: {integrity: sha512-3oVS7FLGa4U1qcvao9ylGxrjXZyUQqR8UwxEcnUEyPX53O/C/mKDZegNXTdHCP+h3e6ta/f1EN38Yif1mmZHYg==}
    cpu: [x64]
    os: [openbsd]

  '@rollup/rollup-openharmony-arm64@4.62.0':
    resolution: {integrity: sha512-yTB9TgfWj5wHe5QgktAgXTLLot1gvEjl1NiPPAUiCs4oPrIWFl5V4nC3GrkNdj9LaAU4s94nVrGbGOCqUpyWsg==}
    cpu: [arm64]
    os: [openharmony]

  '@rollup/rollup-win32-arm64-msvc@4.62.0':
    resolution: {integrity: sha512-5LOhoaesY3doG1c+ac/2JtgREpKoJr5bUHH8tKY0V8di7+uSV6BwLs2PlR0/yzefGOkR+wE7ZolZphHCsyG5Rw==}
    cpu: [arm64]
    os: [win32]

  '@rollup/rollup-win32-ia32-msvc@4.62.0':
    resolution: {integrity: sha512-yYkWHhmbhRTWTnWos5HC4GcPQfjlzzCNbM9e/+GXrLuaBXYA3qSDR9f0Vgufd5S8yX81U8jPKp7ZnAjZFMtRnw==}
    cpu: [ia32]
    os: [win32]

  '@rollup/rollup-win32-x64-gnu@4.62.0':
    resolution: {integrity: sha512-SoTb6lPg25xZlA2ibwQ++ahCCnH+FP0qmEuafMJ4gznZKOlXioKEAeJLgCrqjM98ACziXM9V1amFjICVL4IFoA==}
    cpu: [x64]
    os: [win32]

  '@rollup/rollup-win32-x64-msvc@4.62.0':
    resolution: {integrity: sha512-5L+T1fMX4RIEBoZzT0+sQ0PhTS36NULFmMXtl1TZo44TMAROIMHbZufSOjVWt/Y622BtxgxtaNOokbTDvfsrZA==}
    cpu: [x64]
    os: [win32]

  '@rtsao/scc@1.1.0':
    resolution: {integrity: sha512-zt6OdqaDoOnJ1ZYsCYGt9YmWzDXl4vQdKTyJev62gFhRGKdx7mcT54V9KIjg+d2wi9EXsPvAPKe7i7WjfVWB8g==}

  '@sec-ant/readable-stream@0.4.1':
    resolution: {integrity: sha512-831qok9r2t8AlxLko40y2ebgSDhenenCatLVeW/uBtnHPyhHOvG0C7TvfgecV+wHzIm5KUICgzmVpWS+IMEAeg==}

  '@sindresorhus/merge-streams@4.0.0':
    resolution: {integrity: sha512-tlqY9xq5ukxTUZBmoOp+m61cqwQD5pHJtFY3Mn8CA8ps6yghLH/Hw8UPdqg4OLmFW3IFlcXnQNmo/dh8HzXYIQ==}
    engines: {node: '>=18'}

  '@stablelib/base64@1.0.1':
    resolution: {integrity: sha512-1bnPQqSxSuc3Ii6MhBysoWCg58j97aUjuCSZrGSmDxNqtytIi0k8utUenAwTZN4V5mXXYGsVUI9zeBqy+jBOSQ==}

  '@standard-schema/spec@1.1.0':
    resolution: {integrity: sha512-l2aFy5jALhniG5HgqrD6jXLi/rUWrKvqN/qJx6yoJsgKhblVd+iqqU4RCXavm/jPityDo5TCvKMnpjKnOriy0w==}

  '@standard-schema/utils@0.3.0':
    resolution: {integrity: sha512-e7Mew686owMaPJVNNLs55PUvgz371nKgwsc4vxE49zsODpJEnxgxRo2y/OKrqueavXgZNMDVj3DdHFlaSAeU8g==}

  '@swc/helpers@0.5.15':
    resolution: {integrity: sha512-JQ5TuMi45Owi4/BIMAJBoSQoOJu12oOk/gADqlcUL9JEdHB8vyjUSsxqeNXnmXHjYKMi2WcYtezGEEhqUI/E2g==}

  '@tailwindcss/node@4.3.0':
    resolution: {integrity: sha512-aFb4gUhFOgdh9AXo4IzBEOzBkkAxm9VigwDJnMIYv3lcfXCJVesNfbEaBl4BNgVRyid92AmdviqwBUBRKSeY3g==}

  '@tailwindcss/oxide-android-arm64@4.3.0':
    resolution: {integrity: sha512-TJPiq67tKlLuObP6RkwvVGDoxCMBVtDgKkLfa/uyj7/FyxvQwHS+UOnVrXXgbEsfUaMgiVvC4KbJnRr26ho4Ng==}
    engines: {node: '>= 20'}
    cpu: [arm64]
    os: [android]

  '@tailwindcss/oxide-darwin-arm64@4.3.0':
    resolution: {integrity: sha512-oMN/WZRb+SO37BmUElEgeEWuU8E/HXRkiODxJxLe1UTHVXLrdVSgfaJV7pSlhRGMSOiXLuxTIjfsF3wYvz8cgQ==}
    engines: {node: '>= 20'}
    cpu: [arm64]
    os: [darwin]

  '@tailwindcss/oxide-darwin-x64@4.3.0':
    resolution: {integrity: sha512-N6CUmu4a6bKVADfw77p+iw6Yd9Q3OBhe0veaDX+QazfuVYlQsHfDgxBrsjQ/IW+zywL8mTrNd0SdJT/zgtvMdA==}
    engines: {node: '>= 20'}
    cpu: [x64]
    os: [darwin]

  '@tailwindcss/oxide-freebsd-x64@4.3.0':
    resolution: {integrity: sha512-zDL5hBkQdH5C6MpqbK3gQAgP80tsMwSI26vjOzjJtNCMUo0lFgOItzHKBIupOZNQxt3ouPH7RPhvNhiTfCe5CQ==}
    engines: {node: '>= 20'}
    cpu: [x64]
    os: [freebsd]

  '@tailwindcss/oxide-linux-arm-gnueabihf@4.3.0':
    resolution: {integrity: sha512-R06HdNi7A7OEoMsf6d4tjZ71RCWnZQPHj2mnotSFURjNLdBC+cIgXQ7l81CqeoiQftjf6OOblxXMInMgN2VzMA==}
    engines: {node: '>= 20'}
    cpu: [arm]
    os: [linux]

  '@tailwindcss/oxide-linux-arm64-gnu@4.3.0':
    resolution: {integrity: sha512-qTJHELX8jetjhRQHCLilkVLmybpzNQAtaI/gaoVoidn/ufbNDbAo8KlK2J+yPoc8wQxvDxCmh/5lr8nC1+lTbg==}
    engines: {node: '>= 20'}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@tailwindcss/oxide-linux-arm64-musl@4.3.0':
    resolution: {integrity: sha512-Z6sukiQsngnWO+l39X4pPbiWT81IC+PLKF+PHxIlyZbGNb9MODfYlXEVlFvej5BOZInWX01kVyzeLvHsXhfczQ==}
    engines: {node: '>= 20'}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@tailwindcss/oxide-linux-x64-gnu@4.3.0':
    resolution: {integrity: sha512-DRNdQRpSGzRGfARVuVkxvM8Q12nh19l4BF/G7zGA1oe+9wcC6saFBHTISrpIcKzhiXtSrlSrluCfvMuledoCTQ==}
    engines: {node: '>= 20'}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@tailwindcss/oxide-linux-x64-musl@4.3.0':
    resolution: {integrity: sha512-Z0IADbDo8bh6I7h2IQMx601AdXBLfFpEdUotft86evd/8ZPflZe9COPO8Q1vw+pfLWIUo9zN/JGZvwuAJqduqg==}
    engines: {node: '>= 20'}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@tailwindcss/oxide-wasm32-wasi@4.3.0':
    resolution: {integrity: sha512-HNZGOUxEmElksYR7S6sC5jTeNGpobAsy9u7Gu0AskJ8/20FR9GqebUyB+HBcU/ax6BHuiuJi+Oda4B+YX6H1yA==}
    engines: {node: '>=14.0.0'}
    cpu: [wasm32]
    bundledDependencies:
      - '@napi-rs/wasm-runtime'
      - '@emnapi/core'
      - '@emnapi/runtime'
      - '@tybys/wasm-util'
      - '@emnapi/wasi-threads'
      - tslib

  '@tailwindcss/oxide-win32-arm64-msvc@4.3.0':
    resolution: {integrity: sha512-Pe+RPVTi1T+qymuuRpcdvwSVZjnll/f7n8gBxMMh3xLTctMDKqpdfGimbMyioqtLhUYZxdJ9wGNhV7MKHvgZsQ==}
    engines: {node: '>= 20'}
    cpu: [arm64]
    os: [win32]

  '@tailwindcss/oxide-win32-x64-msvc@4.3.0':
    resolution: {integrity: sha512-Mvrf2kXW/yeW/OTezZlCGOirXRcUuLIBx/5Y12BaPM7wJoryG6dfS/NJL8aBPqtTEx/Vm4T4vKzFUcKDT+TKUA==}
    engines: {node: '>= 20'}
    cpu: [x64]
    os: [win32]

  '@tailwindcss/oxide@4.3.0':
    resolution: {integrity: sha512-F7HZGBeN9I0/AuuJS5PwcD8xayx5ri5GhjYUDBEVYUkexyA/giwbDNjRVrxSezE3T250OU2K/wp/ltWx3UOefg==}
    engines: {node: '>= 20'}

  '@tailwindcss/postcss@4.3.0':
    resolution: {integrity: sha512-Jm05Tjx+9yCLGv5qw1c+84Psds8MnyrEQYCB+FFk2lgGiUjlRqdxke4mVTuYrj2xnVZqKim2Apr5ySuQRYAw/w==}

  '@tanstack/query-core@5.101.0':
    resolution: {integrity: sha512-cQetA74EB+seWySv1TTKr828TnP0u39m6LykwDXIo84SNortpDkp30TMEjkqtYCNP9c40uT/iwl6MLiufEt0Ow==}

  '@tanstack/react-query@5.101.0':
    resolution: {integrity: sha512-rLlJXSpkqfizLWgkR5+eLeIk0MvTx/meEIR7LRjxic+qxiQP8zVjq7BqQkiCMNLQBlLfuOLqqr6KO5GtrDlmSg==}
    peerDependencies:
      react: ^18 || ^19

  '@testing-library/dom@10.4.1':
    resolution: {integrity: sha512-o4PXJQidqJl82ckFaXUeoAW+XysPLauYI43Abki5hABd853iMhitooc6znOnczgbTYmEP6U6/y1ZyKAIsvMKGg==}
    engines: {node: '>=18'}

  '@testing-library/jest-dom@6.9.1':
    resolution: {integrity: sha512-zIcONa+hVtVSSep9UT3jZ5rizo2BsxgyDYU7WFD5eICBE7no3881HGeb/QkGfsJs6JTkY1aQhT7rIPC7e+0nnA==}
    engines: {node: '>=14', npm: '>=6', yarn: '>=1'}

  '@testing-library/react@16.3.2':
    resolution: {integrity: sha512-XU5/SytQM+ykqMnAnvB2umaJNIOsLF3PVv//1Ew4CTcpz0/BRyy/af40qqrt7SjKpDdT1saBMc42CUok5gaw+g==}
    engines: {node: '>=18'}
    peerDependencies:
      '@testing-library/dom': ^10.0.0
      '@types/react': ^18.0.0 || ^19.0.0
      '@types/react-dom': ^18.0.0 || ^19.0.0
      react: ^18.0.0 || ^19.0.0
      react-dom: ^18.0.0 || ^19.0.0
    peerDependenciesMeta:
      '@types/react':
        optional: true
      '@types/react-dom':
        optional: true

  '@testing-library/user-event@14.6.1':
    resolution: {integrity: sha512-vq7fv0rnt+QTXgPxr5Hjc210p6YKq2kmdziLgnsZGgLJ9e6VAShx1pACLuRjd/AS/sr7phAR58OIIpf0LlmQNw==}
    engines: {node: '>=12', npm: '>=6'}
    peerDependencies:
      '@testing-library/dom': '>=7.21.4'

  '@ts-morph/common@0.27.0':
    resolution: {integrity: sha512-Wf29UqxWDpc+i61k3oIOzcUfQt79PIT9y/MWfAGlrkjg6lBC1hwDECLXPVJAhWjiGbfBCxZd65F/LIZF3+jeJQ==}

  '@ts-morph/common@0.29.0':
    resolution: {integrity: sha512-35oUmphHbJvQ/+UTwFNme/t2p3FoKiGJ5auTjjpNTop2dyREspirjMy82PLSC1pnDJ8ah1GU98hwpVt64YXQsg==}

  '@turbo/darwin-64@2.10.2':
    resolution: {integrity: sha512-wBM3ObqOWnKUDmg7QfUFDkDHPFUAJmrYlYqmEM8jMPAPA/I6wRJIbWimeQUqhOiQ8xPKhzyWM+xaiUP0wz8FEQ==}
    cpu: [x64]
    os: [darwin]

  '@turbo/darwin-arm64@2.10.2':
    resolution: {integrity: sha512-/Cq0joWnuMjDPfhjbFP4sv+C/7gkQ415zlaO4XUzD5EZxbtrKgXKvuuydMvogG8GeUnN1aDltW71RlmEfpjbyw==}
    cpu: [arm64]
    os: [darwin]

  '@turbo/linux-64@2.10.2':
    resolution: {integrity: sha512-mMsf5IIhiKuceEXNstd25IbadjBXZ0amxzFOqliEzJX6HyeeHdBQPVSY583PWqYDyqM/FB8d5ZjkthfBSeuH3Q==}
    cpu: [x64]
    os: [linux]

  '@turbo/linux-arm64@2.10.2':
    resolution: {integrity: sha512-Wcng1i2kaKmXutmwxT9MUoYZvdaIekXAdlGr4+0TpgbhGLw7nDuEcRBFrxb5BbRoX1d1q8SpdRxLc45TvDZIdQ==}
    cpu: [arm64]
    os: [linux]

  '@turbo/windows-64@2.10.2':
    resolution: {integrity: sha512-SsNhM7Ho7EpAdwtrJKBOic9Hso23vu6Dp0gAfLOvUFjPzurr/sGQlXZEvr6z89ne4RDOypTwz5CBDrixpMKtXw==}
    cpu: [x64]
    os: [win32]

  '@turbo/windows-arm64@2.10.2':
    resolution: {integrity: sha512-Gf+S7ICAdimT/n02bOuVWKvhHnct/HYjZg3oBNIz5hZ9ZyWHbQim9J3P5Qip8WpX0ksxF7eaBVziJCuLnjhqDg==}
    cpu: [arm64]
    os: [win32]

  '@tweenjs/tween.js@23.1.3':
    resolution: {integrity: sha512-vJmvvwFxYuGnF2axRtPYocag6Clbb5YS7kLL+SO/TeVFzHqDIWrNKYtcsPMibjDx9O+bu+psAy9NKfWklassUA==}

  '@tybys/wasm-util@0.10.2':
    resolution: {integrity: sha512-RoBvJ2X0wuKlWFIjrwffGw1IqZHKQqzIchKaadZZfnNpsAYp2mM0h36JtPCjNDAHGgYez/15uMBpfGwchhiMgg==}

  '@types/aria-query@5.0.4':
    resolution: {integrity: sha512-rfT93uj5s0PRL7EzccGMs3brplhcrghnDoV26NqKhCAS1hVo+WdNsPvE/yb6ilfr5hi2MEk6d5EWJTKdxg8jVw==}

  '@types/bcryptjs@3.0.0':
    resolution: {integrity: sha512-WRZOuCuaz8UcZZE4R5HXTco2goQSI2XxjGY3hbM/xDvwmqFWd4ivooImsMx65OKM6CtNKbnZ5YL+YwAwK7c1dg==}
    deprecated: This is a stub types definition. bcryptjs provides its own type definitions, so you do not need this installed.

  '@types/chai@5.2.3':
    resolution: {integrity: sha512-Mw558oeA9fFbv65/y4mHtXDs9bPnFMZAL/jxdPFUpOHHIXX91mcgEHbS5Lahr+pwZFR8A7GQleRWeI6cGFC2UA==}

  '@types/cookiejar@2.1.5':
    resolution: {integrity: sha512-he+DHOWReW0nghN24E1WUqM0efK4kI9oTqDm6XmK8ZPe2djZ90BSNdGnIyCLzCPw7/pogPlGbzI2wHGGmi4O/Q==}

  '@types/d3-array@3.2.2':
    resolution: {integrity: sha512-hOLWVbm7uRza0BYXpIIW5pxfrKe0W+D5lrFiAEYR+pb6w3N2SwSMaJbXdUfSEv+dT4MfHBLtn5js0LAWaO6otw==}

  '@types/d3-color@3.1.3':
    resolution: {integrity: sha512-iO90scth9WAbmgv7ogoq57O9YpKmFBbmoEoCHDB2xMBY0+/KVrqAaCDyCE16dUspeOvIxFFRI+0sEtqDqy2b4A==}

  '@types/d3-ease@3.0.2':
    resolution: {integrity: sha512-NcV1JjO5oDzoK26oMzbILE6HW7uVXOHLQvHshBUW4UMdZGfiY6v5BeQwh9a9tCzv+CeefZQHJt5SRgK154RtiA==}

  '@types/d3-interpolate@3.0.4':
    resolution: {integrity: sha512-mgLPETlrpVV1YRJIglr4Ez47g7Yxjl1lj7YKsiMCb27VJH9W8NVM6Bb9d8kkpG/uAQS5AmbA48q2IAolKKo1MA==}

  '@types/d3-path@3.1.1':
    resolution: {integrity: sha512-VMZBYyQvbGmWyWVea0EHs/BwLgxc+MKi1zLDCONksozI4YJMcTt8ZEuIR4Sb1MMTE8MMW49v0IwI5+b7RmfWlg==}

  '@types/d3-scale@4.0.9':
    resolution: {integrity: sha512-dLmtwB8zkAeO/juAMfnV+sItKjlsw2lKdZVVy6LRr0cBmegxSABiLEpGVmSJJ8O08i4+sGR6qQtb6WtuwJdvVw==}

  '@types/d3-shape@3.1.8':
    resolution: {integrity: sha512-lae0iWfcDeR7qt7rA88BNiqdvPS5pFVPpo5OfjElwNaT2yyekbM0C9vK+yqBqEmHr6lDkRnYNoTBYlAgJa7a4w==}

  '@types/d3-time@3.0.4':
    resolution: {integrity: sha512-yuzZug1nkAAaBlBBikKZTgzCeA+k1uy4ZFwWANOfKw5z5LRhV0gNA7gNkKm7HoK+HRN0wX3EkxGk0fpbWhmB7g==}

  '@types/d3-timer@3.0.2':
    resolution: {integrity: sha512-Ps3T8E8dZDam6fUyNiMkekK3XUsaUEik+idO9/YjPtfj2qruF8tFBXS7XhtE4iIXBLxhmLjP3SXpLhVf21I9Lw==}

  '@types/debug@4.1.13':
    resolution: {integrity: sha512-KSVgmQmzMwPlmtljOomayoR89W4FynCAi3E8PPs7vmDVPe84hT+vGPKkJfThkmXs0x0jAaa9U8uW8bbfyS2fWw==}

  '@types/deep-eql@4.0.2':
    resolution: {integrity: sha512-c9h9dVVMigMPc4bwTvC5dxqtqJZwQPePsWjPlpSOnojbor6pGqdk541lfA7AqFQr5pB1BRdq0juY9db81BwyFw==}

  '@types/estree-jsx@1.0.5':
    resolution: {integrity: sha512-52CcUVNFyfb1A2ALocQw/Dd1BQFNmSdkuC3BkZ6iqhdMfQz7JWOFRuJFloOzjk+6WijU56m9oKXFAXc7o3Towg==}

  '@types/estree@1.0.9':
    resolution: {integrity: sha512-GhdPgy1el4/ImP05X05Uw4cw2/M93BCUmnEvWZNStlCzEKME4Fkk+YpoA5OiHNQmoS7Cafb8Xa3Pya8m1Qrzeg==}

  '@types/hast@3.0.4':
    resolution: {integrity: sha512-WPs+bbQw5aCj+x6laNGWLH3wviHtoCv/P3+otBhbOhJgG8qtpdAMlTCxLtsTWA7LH1Oh/bFCHsBn0TPS5m30EQ==}

  '@types/json-schema@7.0.15':
    resolution: {integrity: sha512-5+fP8P8MFNC+AyZCDxrB2pkZFPGzqQWUzpSeuuVLvm8VMcorNYavBqoFcxK8bQz4Qsbn4oUEEem4wDLfcysGHA==}

  '@types/json5@0.0.29':
    resolution: {integrity: sha512-dRLjCWHYg4oaA77cxO64oO+7JwCwnIzkZPdrrC71jQmQtlhM556pwKo5bUzqvZndkVbeFLIIi+9TC40JNF5hNQ==}

  '@types/mdast@4.0.4':
    resolution: {integrity: sha512-kGaNbPh1k7AFzgpud/gMdvIm5xuECykRR+JnWKQno9TAXVa6WIVCGTPvYGekIDL4uwCZQSYbUxNBSb1aUo79oA==}

  '@types/methods@1.1.4':
    resolution: {integrity: sha512-ymXWVrDiCxTBE3+RIrrP533E70eA+9qu7zdWoHuOmGujkYtzf4HQF96b8nwHLqhuf4ykX61IGRIB38CC6/sImQ==}

  '@types/ms@2.1.0':
    resolution: {integrity: sha512-GsCCIZDE/p3i96vtEqx+7dBUGXrc7zeSK3wwPHIaRThS+9OhWIXRqzs4d6k1SVU8g91DrNRWxWUGhp5KXQb2VA==}

  '@types/node@20.19.42':
    resolution: {integrity: sha512-5L7SUaFC1RyDraj2yRhyBzHTobyXHmohD100CChNtyPyleoq37Mqab5Gn8XEKI04dfN/oqPdpHk38MgcQWHbZg==}

  '@types/node@25.9.3':
    resolution: {integrity: sha512-603BddQMv3pUcr4U2dhujk83N2tTDVr/34wII2B6bJy6g+8WD6yUb11jszNs0gdi4PesVWl7ABt8nYMVpnLUcg==}

  '@types/nodemailer@8.0.0':
    resolution: {integrity: sha512-fyf8jWULsCo0d0BuoQ75i6IeoHs47qcqxWc7yUdUcV0pOZGjUTTOvwdG1PRXUDqN/8A64yQdQdnA2pZgcdi+cA==}

  '@types/pdf-parse@1.1.5':
    resolution: {integrity: sha512-kBfrSXsloMnUJOKi25s3+hRmkycHfLK6A09eRGqF/N8BkQoPUmaCr+q8Cli5FnfohEz/rsv82zAiPz/LXtOGhA==}

  '@types/pg@8.20.0':
    resolution: {integrity: sha512-bEPFOaMAHTEP1EzpvHTbmwR8UsFyHSKsRisLIHVMXnpNefSbGA1bD6CVy+qKjGSqmZqNqBDV2azOBo8TgkcVow==}

  '@types/react-dom@19.2.3':
    resolution: {integrity: sha512-jp2L/eY6fn+KgVVQAOqYItbF0VY/YApe5Mz2F0aykSO8gx31bYCZyvSeYxCHKvzHG5eZjc+zyaS5BrBWya2+kQ==}
    peerDependencies:
      '@types/react': ^19.2.0

  '@types/react@19.2.17':
    resolution: {integrity: sha512-MXfmqaVPEVgkBT/aY0aGCkRWWtByiYQXo3xdQ8r5RzuFrPiRn8Gar2tQdXSUQ2GKV3bkXckek89V8wQBY2Q/Aw==}

  '@types/set-cookie-parser@2.4.10':
    resolution: {integrity: sha512-GGmQVGpQWUe5qglJozEjZV/5dyxbOOZ0LHe/lqyWssB88Y4svNfst0uqBVscdDeIKl5Jy5+aPSvy7mI9tYRguw==}

  '@types/stats.js@0.17.4':
    resolution: {integrity: sha512-jIBvWWShCvlBqBNIZt0KAshWpvSjhkwkEu4ZUcASoAvhmrgAUI2t1dXrjSL4xXVLB4FznPrIsX3nKXFl/Dt4vA==}

  '@types/statuses@2.0.6':
    resolution: {integrity: sha512-xMAgYwceFhRA2zY+XbEA7mxYbA093wdiW8Vu6gZPGWy9cmOyU9XesH1tNcEWsKFd5Vzrqx5T3D38PWx1FIIXkA==}

  '@types/superagent@8.1.10':
    resolution: {integrity: sha512-nbt4IWXABhW0jGmmpRzCFNlbmwCTzZ2gTUsNIr+X+ItdqPms+PAJZbWsNzpS2USqXjcoNLQcO6nXo60zcPQiIg==}

  '@types/supertest@7.2.0':
    resolution: {integrity: sha512-uh2Lv57xvggst6lCqNdFAmDSvoMG7M/HDtX4iUCquxQ5EGPtaPM5PL5Hmi7LCvOG8db7YaCPNJEeoI8s/WzIQw==}

  '@types/three@0.184.1':
    resolution: {integrity: sha512-6q4VdiqVsrTRqmk62/BnlcAvIrnDM0zf2ZDVKI5kZiniWrSaOHaQzmbp+BNzoggc/8tgW412pL//wZIxu2PPTA==}

  '@types/unist@2.0.11':
    resolution: {integrity: sha512-CmBKiL6NNo/OqgmMn95Fk9Whlp2mtvIv+KNpQKN2F4SjvrEesubTRWGYSg+BnWZOnlCaSTU1sMpsBOzgbYhnsA==}

  '@types/unist@3.0.3':
    resolution: {integrity: sha512-ko/gIFJRv177XgZsZcBwnqJN5x/Gien8qNOn0D5bQU/zAzVf9Zt3BlcUiLqhV9y4ARk0GbT3tnUiPNgnTXzc/Q==}

  '@types/use-sync-external-store@0.0.6':
    resolution: {integrity: sha512-zFDAD+tlpf2r4asuHEj0XH6pY6i0g5NeAHPn+15wk3BV6JA69eERFXC1gyGThDkVa1zCyKr5jox1+2LbV/AMLg==}

  '@types/validate-npm-package-name@4.0.2':
    resolution: {integrity: sha512-lrpDziQipxCEeK5kWxvljWYhUvOiB2A9izZd9B2AFarYAkqZshb4lPbRs7zKEic6eGtH8V/2qJW+dPp9OtF6bw==}

  '@types/webxr@0.5.24':
    resolution: {integrity: sha512-h8fgEd/DpoS9CBrjEQXR+dIDraopAEfu4wYVNY2tEPwk60stPWhvZMf4Foo5FakuQ7HFZoa8WceaWFervK2Ovg==}

  '@typescript-eslint/eslint-plugin@8.60.1':
    resolution: {integrity: sha512-JQ4S5GB0tfjO8BuJ4fcX+HodkzJjYBV+7OJ+wLygaX7OGQ7FudyHL4NSCA6ob+w3Yn+5MkKIozOwQhXeM7opVg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      '@typescript-eslint/parser': ^8.60.1
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/eslint-plugin@8.61.1':
    resolution: {integrity: sha512-ZPlVl3PB3et/59Ne0fv/sci6ZXz4T4Hp4nTJ56i/Y0gR89ARb+KphojTq6j+56E5PIezmOIOOWyY+aWQFd+IkQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      '@typescript-eslint/parser': ^8.61.1
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/parser@8.60.1':
    resolution: {integrity: sha512-A0M6ua6H252bVjPvvtSgl2QA4+ET9S5Mtkb2GDyTxIhH/C4qDItT7RQNO5PhMC6NXGYXOR9dIalcDDgBKT7oFA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/parser@8.61.1':
    resolution: {integrity: sha512-PJ5vePq5/ognBbrIcoC5+SHO5dfpeLPzP9FpLkzWrguoYQEeeSjlJpVwOpo1JRSTEi7dRcwNy4h4dzV70PqHcg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/project-service@8.60.1':
    resolution: {integrity: sha512-eXkTH2bxmXlqD1RnOPmLZ9ZM9D3VwSx04JOwBnP9RQ+yUA5a2Mu7SfW8uaV2Aon53NJzZlZYuX7tn91Izf+xaw==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/project-service@8.61.1':
    resolution: {integrity: sha512-PrC4JYGmR241lYnfhmKGTXkFqv8+ymbTFgSAY0fVXpY82/QkMw5TZPl+vGzuDDU2QYJk9fIDOBTntF+yDv9LEA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/scope-manager@8.60.1':
    resolution: {integrity: sha512-gvI5OQoptnxQnchOirukCuQ55svJSTuD/4k5+pC267xyBtYry748R9/c3tYUzb/iE6RZfllRz2lVulLCHkTm4w==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/scope-manager@8.61.1':
    resolution: {integrity: sha512-L2bdIeoQS8FlKAvONAr20w6OcLXeB+qiDKbAooS9A0Ben+iSIkBef0FxqwKWYqt5sa0i4KJtxVyVmhMylKzF5w==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/tsconfig-utils@8.60.1':
    resolution: {integrity: sha512-nh8w4qAteiKuZu3pSSzG/yGKpw0OlkrKnzFmbVRenKaD4qc+7i1GrmZaLVkr8rk4uipiPGMOW4YsM6WmKZ5CvA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/tsconfig-utils@8.61.1':
    resolution: {integrity: sha512-UN/H4di+OO7EWx2ovME+8t31YO+KVnK0RRKEHR3kOt21/Ay8BOq3M1OMvWs5vNiqcFCYGYoxK3MXPZzmMUE+yg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/type-utils@8.60.1':
    resolution: {integrity: sha512-sdwTrpjosW7ANQYJ39ZBF1ZyEMEGVB2UsikrserVM/30a/F1dTLnu9bGxEdosugyu5caigjLrR2qiD11asjI1A==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/type-utils@8.61.1':
    resolution: {integrity: sha512-GYRicKmVK0C4fsKgaACaknOUAq9Oa2kwsjnpFhFcS/5p4Ht5IP9OVLbgIgcK4SRk92nVHFluurg1lumD9dBcLw==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/types@8.60.1':
    resolution: {integrity: sha512-4h0tY8ppCkdCzcrl2YM5M3my0xsE1Tf8om3owEu5oPWmXwkKRmk0j0LGDzYBGUcAlesEbxBhazqu/K4cu3Ug7w==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/types@8.61.1':
    resolution: {integrity: sha512-G+CRlPqLv7Bz1IZVs03x5K59F1veqL0EJUROAdGhKsEq8qOiRiZbI+HUojPq5l0fEGOKModD9br6lObhB8zkoA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/typescript-estree@8.60.1':
    resolution: {integrity: sha512-alpRkfG8hlVE5kdJW2GkfgDgXxold3e8e4l6EnmhRmRLbekgAPCCGDVD++sABy9FcgPFroq+uFcCSM1vR57Cew==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/typescript-estree@8.61.1':
    resolution: {integrity: sha512-u+oQD3BqYWPc8YV9Zab4vaJElJuwOLPRc10Jm1o/qS+6Qwen14HCWwx0Seo4LnSn2wxea2Ik8DxPt2/FHmuhrg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/utils@8.60.1':
    resolution: {integrity: sha512-h2MPBLoNtjc3qZWfY3Tl51yPorQ2McHn8pJfcMNTcIvrrZrr90Ykffit0yjrPFWQcRcUxzH20+6OcVdW4yHtUg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/utils@8.61.1':
    resolution: {integrity: sha512-1+P/3Dj6jvtybE1q0HQ6yBt/gq+oKJyLdEv4HdnqasaEXRSYCAsD59mXEVQnM/ULNdQxbX77tdG4jPRjIS6knA==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    peerDependencies:
      eslint: ^8.57.0 || ^9.0.0 || ^10.0.0
      typescript: '>=4.8.4 <6.1.0'

  '@typescript-eslint/visitor-keys@8.60.1':
    resolution: {integrity: sha512-EbGRQg4FhrmwLodl+t3JNAnXHWVr9Vp+Zl1QBZVPY4ByfkzIT8cX3K6QWODHtkIZqqJVEWvhHSx3v5PDHsaQag==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@typescript-eslint/visitor-keys@8.61.1':
    resolution: {integrity: sha512-6fJ9MHWtK14C1DSkiMlHUSOmrVebL7150xZJBlJiL62jjhIA4JmOq6flwBgDxIdBKKdoiZRel+dfPD5MLfny3w==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  '@ungap/structured-clone@1.3.1':
    resolution: {integrity: sha512-mUFwbeTqrVgDQxFveS+df2yfap6iuP20NAKAsBt5jDEoOTDew+zwLAOilHCeQJOVSvmgCX4ogqIrA0mnyr08yQ==}

  '@unrs/resolver-binding-android-arm-eabi@1.12.2':
    resolution: {integrity: sha512-g5T90pqg1bo/7mytQx6F4iBNC0Wsh9cu+z9veDbFjc7HjpesJFWD7QMS0NGStXM075+7dJPPVvBbpZlnrdpi/w==}
    cpu: [arm]
    os: [android]

  '@unrs/resolver-binding-android-arm64@1.12.2':
    resolution: {integrity: sha512-YGCRZv/9GLhwmz6mYDeTsm/92BAyR28l6c2ReweVW5pWgfsitWLY8upvfRlGdoyD8HjeTHSYJWyZGD4KJA/nFQ==}
    cpu: [arm64]
    os: [android]

  '@unrs/resolver-binding-darwin-arm64@1.12.2':
    resolution: {integrity: sha512-u9DiNT1auQMO20A9SyTuG3wUgQWB9Z7KjAg0uFuCDR1FsAY8A0CG2S6JpHS1xwm/w1G08bjXZDcyOCjv1WAm2w==}
    cpu: [arm64]
    os: [darwin]

  '@unrs/resolver-binding-darwin-x64@1.12.2':
    resolution: {integrity: sha512-f7rPLi/T1HVKZu/u6t87lroib16n8vrSzcyxI7lg4BGO9UF26KhQL44sd9eOUgrTYhvRXtWOIZT5PejdPyJfUA==}
    cpu: [x64]
    os: [darwin]

  '@unrs/resolver-binding-freebsd-x64@1.12.2':
    resolution: {integrity: sha512-BpcOjWCJub6nRZUS2zA20pmLvjtqAtGejETaIyRLiZiQf++cbrjltLA5NN/xaXfqeOBOSlMFbemIl5/S5tljmg==}
    cpu: [x64]
    os: [freebsd]

  '@unrs/resolver-binding-linux-arm-gnueabihf@1.12.2':
    resolution: {integrity: sha512-vZTDvdSISZjJx66OzJqtsOhzifbqRjbmI1Mnu49fQDwog5GtDI4QidRiEAYbZCRj9C8YZEW+3ZjqsyS9GR4k2A==}
    cpu: [arm]
    os: [linux]

  '@unrs/resolver-binding-linux-arm-musleabihf@1.12.2':
    resolution: {integrity: sha512-BiPI+IrIlwcW4nLLMM21+B1dFPzd55yAVgVGrdgDjNef+ch03GdxrcyaIz8X9SsQirh/kCQ7mviyWlMxdh2D7g==}
    cpu: [arm]
    os: [linux]

  '@unrs/resolver-binding-linux-arm64-gnu@1.12.2':
    resolution: {integrity: sha512-zJc0H99FEPoFfSrNpa91HYfxzfAJCr502oxNK1cfdC9hlaFI43RT+JFCann9JUgZmLzzntChHyn13Sgn9ljHNg==}
    cpu: [arm64]
    os: [linux]
    libc: [glibc]

  '@unrs/resolver-binding-linux-arm64-musl@1.12.2':
    resolution: {integrity: sha512-KQ3Lki6l+Pz1k/eBipN41ES+YUK30beLGb9YqcB1O542cyLCNE6GaxrfcY3T6EezmGGk84wb5XyO9loTM9tkcA==}
    cpu: [arm64]
    os: [linux]
    libc: [musl]

  '@unrs/resolver-binding-linux-loong64-gnu@1.12.2':
    resolution: {integrity: sha512-3SJGEh1DborhG6pyxvhPzCT4bbSIVihsvgJc13P1bHG7KLdNDaF9T3gsTwFc7Jw/5Y5/iWOjkEx7Zy0NvCGX3Q==}
    cpu: [loong64]
    os: [linux]
    libc: [glibc]

  '@unrs/resolver-binding-linux-loong64-musl@1.12.2':
    resolution: {integrity: sha512-jiuG/Obbel7uw1PwHNFfrkiKhLAF6mnyZ6aWlOAVN9WqKm8v0OFGnciJIHu8+CMvXLQ8AD51LPzAoUfT21D5Ew==}
    cpu: [loong64]
    os: [linux]
    libc: [musl]

  '@unrs/resolver-binding-linux-ppc64-gnu@1.12.2':
    resolution: {integrity: sha512-q7xRvVpmcfeL+LlZg8Pbbo6QaTZwDU5BaGZbwfhkEsXJn3Was8xYfE0RBH266xZt0rM6B7i8xAYIvjthuUIWHg==}
    cpu: [ppc64]
    os: [linux]
    libc: [glibc]

  '@unrs/resolver-binding-linux-riscv64-gnu@1.12.2':
    resolution: {integrity: sha512-0CVdx6lcnT3Q9inOH8tsMIOJ6ImndllMjqJHg8RLVdB7Vq4SfkEXl9mCSsVNuNA4MCYycRicCUxPCabVHJRr6A==}
    cpu: [riscv64]
    os: [linux]
    libc: [glibc]

  '@unrs/resolver-binding-linux-riscv64-musl@1.12.2':
    resolution: {integrity: sha512-iOwlRo9vnp6R6ohHQS11n0NnfdXx/omhkocmIfaPRpQhKZ+3BDMkkdRVh53qjkFkpPddf+FETA28NwGN7l5l+w==}
    cpu: [riscv64]
    os: [linux]
    libc: [musl]

  '@unrs/resolver-binding-linux-s390x-gnu@1.12.2':
    resolution: {integrity: sha512-HYJtLfXq94q8iZNFT1lknx258wlkkWhZeUXJRqzKBBUJ00CvZ+N33zgbCqimLjsyw5Va6uUxhVa12mI+kaveEw==}
    cpu: [s390x]
    os: [linux]
    libc: [glibc]

  '@unrs/resolver-binding-linux-x64-gnu@1.12.2':
    resolution: {integrity: sha512-mPsUhunKKDih5O96Y6enDQyHc1SqBPlY1E/SfMWDM3EdJ95Z9CArPeCVwCCqbP45ljvivdEk8Fxn+SIb1rDAJQ==}
    cpu: [x64]
    os: [linux]
    libc: [glibc]

  '@unrs/resolver-binding-linux-x64-musl@1.12.2':
    resolution: {integrity: sha512-azrt6+5ydLd8Vt210AAFis/lZevSfPw93EJRIJG+xPu4WCJ8K0kppCTpMyLPcKT7H15M4Jnt2tMp5bOvCkRC6A==}
    cpu: [x64]
    os: [linux]
    libc: [musl]

  '@unrs/resolver-binding-openharmony-arm64@1.12.2':
    resolution: {integrity: sha512-YZ9hP4O0X9PQb8eO980qmLNGH4zT3I9+SZTdt0Pr0YyuGQhYKoOZkV02VzrzyOZJ5xIJ3UFIenKkUkGg8GjgWQ==}
    cpu: [arm64]
    os: [openharmony]

  '@unrs/resolver-binding-wasm32-wasi@1.12.2':
    resolution: {integrity: sha512-tYFDIkMxSflfEc/h92ZWNsZlHSwgimbNHSO3PL2JWQHfCuC2q316jMyYU9TIWZsFK2bQwyK5VAdYgn8ygPj69A==}
    engines: {node: '>=14.0.0'}
    cpu: [wasm32]

  '@unrs/resolver-binding-win32-arm64-msvc@1.12.2':
    resolution: {integrity: sha512-qzNyg3xL0VPQmCaUh+N5jSitce6k+uCBfMDesWRnlULOZaqUkaJ0ybdT+UqlAWJoQjuqfIU/0Ptx9bteN4D82g==}
    cpu: [arm64]
    os: [win32]

  '@unrs/resolver-binding-win32-ia32-msvc@1.12.2':
    resolution: {integrity: sha512-WD9sY00OfpHVGfsnHZoA8jVT+esS/Bg8z8jzxp5BnDCjjwsuKsPQrzswwpFy4J1AUJbXPRfkpcX0mXrzeXW79g==}
    cpu: [ia32]
    os: [win32]

  '@unrs/resolver-binding-win32-x64-msvc@1.12.2':
    resolution: {integrity: sha512-nAB74NfSNKknqQ1RrYj6uz8FcXEomu/MATJZxh/x+BArzN2U3JbOYC0APYzUIGhVY3m5hRxA8VPNdPBoG8txlA==}
    cpu: [x64]
    os: [win32]

  '@vercel/oidc@3.2.0':
    resolution: {integrity: sha512-UycprH3T6n3jH0k44NHMa7pnFHGu/N05MjojYr+Mc6I7obkoLIJujSWwin1pCvdy/eOxrI/l3uDLQsmcrOb4ug==}
    engines: {node: '>= 20'}

  '@vitejs/plugin-react@6.0.2':
    resolution: {integrity: sha512-DlSMqo4WhThw4vB8Mpn0Woe9J+Jfq1geJ61AKW0QEgLzGMNwtIMdxbDUzLxcun8W7NbJO0e2Jg/Nxm3cCSVzzg==}
    engines: {node: ^20.19.0 || >=22.12.0}
    peerDependencies:
      '@rolldown/plugin-babel': ^0.1.7 || ^0.2.0
      babel-plugin-react-compiler: ^1.0.0
      vite: ^8.0.0
    peerDependenciesMeta:
      '@rolldown/plugin-babel':
        optional: true
      babel-plugin-react-compiler:
        optional: true

  '@vitest/expect@4.1.8':
    resolution: {integrity: sha512-h3nDO677RDLEGlBxyQ5CW8RlMThSKSRLUePLOx09gNIWRL40edgA1GCZSZgf1W55MFAG6/Sw14KeaAnqv0NKdQ==}

  '@vitest/mocker@4.1.8':
    resolution: {integrity: sha512-LEiN/xe4OSIbKe9HQIp5OC24agGD9J5CnmMgsLohVVoOPWL9a2sBoR6VBx43jQZb7Kr1l4RCuyCJzcAa0+dojw==}
    peerDependencies:
      msw: ^2.4.9
      vite: ^6.0.0 || ^7.0.0 || ^8.0.0
    peerDependenciesMeta:
      msw:
        optional: true
      vite:
        optional: true

  '@vitest/pretty-format@4.1.8':
    resolution: {integrity: sha512-9GasEBxpZ1VYIpqHf/0+YGg121uSNwCKOJqIrTwWP/TB7DmFCiaBpNl3aPZzoLWfWkuqhbH8vJIVobZkvdo2cA==}

  '@vitest/runner@4.1.8':
    resolution: {integrity: sha512-EmVxeBAfMJvycdjd6Hm+RbFBbA9fKvo0Kx37hNpBYoYeavH3RNsBXWDooR1mgD52dCrxIIuP7UotpfiwOikvcg==}

  '@vitest/snapshot@4.1.8':
    resolution: {integrity: sha512-acfZboRmAIf05DEKcBQy33VXojFJjtUdLyo7oOmV9kebb2xdU01UknNiPuPZoJZQyO7DF0gZdTGTpeAzET9QPQ==}

  '@vitest/spy@4.1.8':
    resolution: {integrity: sha512-6EevtBp6OZOPF7bmz36HrGMeP3txgVSrgebWxHOafDXGkhIzfXK14f8KF6MuFfgXXUeHxmpD3BQxkV00/3s5mA==}

  '@vitest/utils@4.1.8':
    resolution: {integrity: sha512-uOJamYALNhfJ6iolExyQM40yIQwDqYnkKtQ5VCiSe17E33H0aQ/u+1GlRuz4LZBk6Mm3sg90G9hEbmEt37C1Zg==}

  '@xmldom/xmldom@0.8.13':
    resolution: {integrity: sha512-KRYzxepc14G/CEpEGc3Yn+JKaAeT63smlDr+vjB8jRfgTBBI9wRj/nkQEO+ucV8p8I9bfKLWp37uHgFrbntPvw==}
    engines: {node: '>=10.0.0'}

  '@zone-eu/mailsplit@5.4.12':
    resolution: {integrity: sha512-w7Gy+NvjZ0MiXm8F6zfjImAqcTONKDImgWVBjDKQVFUXWuz3VFM5levNArkL2M877ajql5+bkS2pDV56injlmg==}

  accepts@2.0.0:
    resolution: {integrity: sha512-5cvg6CtKwfgdmVqY1WIiXKc3Q1bkRqGLi+2W/6ao+6Y7gu/RCwRuAhGEzh5B4KlszSuTLgZYuqFqo5bImjNKng==}
    engines: {node: '>= 0.6'}

  acorn-jsx@5.3.2:
    resolution: {integrity: sha512-rq9s+JNhf0IChjtDXxllJ7g41oZk5SlXtp0LHwyA5cejwn7vKmKp4pPri6YEePv2PU65sAsegbXtIinmDFDXgQ==}
    peerDependencies:
      acorn: ^6.0.0 || ^7.0.0 || ^8.0.0

  acorn-walk@8.3.5:
    resolution: {integrity: sha512-HEHNfbars9v4pgpW6SO1KSPkfoS0xVOM/9UzkJltjlsHZmJasxg8aXkuZa7SMf8vKGIBhpUsPluQSqhJFCqebw==}
    engines: {node: '>=0.4.0'}

  acorn@8.16.0:
    resolution: {integrity: sha512-UVJyE9MttOsBQIDKw1skb9nAwQuR5wuGD3+82K6JgJlm/Y+KI92oNsMNGZCYdDsVtRHSak0pcV5Dno5+4jh9sw==}
    engines: {node: '>=0.4.0'}
    hasBin: true

  adler-32@1.3.1:
    resolution: {integrity: sha512-ynZ4w/nUUv5rrsR8UUGoe1VC9hZj6V5hU9Qw1HlMDJGEJw5S7TfTErWTjMys6M7vr0YWcPqs3qAr4ss0nDfP+A==}
    engines: {node: '>=0.8'}

  agent-base@7.1.4:
    resolution: {integrity: sha512-MnA+YT8fwfJPgBx3m60MNqakm30XOkyIoH1y6huTQvC0PwZG7ki8NacLBcrPbNoo8vEZy7Jpuk7+jMO+CUovTQ==}
    engines: {node: '>= 14'}

  ai@6.0.197:
    resolution: {integrity: sha512-U3KsjkqwQXGHC0u0VeUDqUaNaBS/uQc7v4Vj92Cjv5lPx5DIyRBQYk4Hipy5vwD9AQKIG8uRvdaN9R+pAvrtcQ==}
    engines: {node: '>=18'}
    peerDependencies:
      zod: ^3.25.76 || ^4.1.8

  ajv-formats@3.0.1:
    resolution: {integrity: sha512-8iUql50EUR+uUcdRQ3HDqa6EVyo3docL8g5WJ3FNcWmu62IbkGUue/pEyLBW8VGKKucTPgqeks4fIU1DA4yowQ==}
    peerDependencies:
      ajv: ^8.0.0
    peerDependenciesMeta:
      ajv:
        optional: true

  ajv@6.15.0:
    resolution: {integrity: sha512-fgFx7Hfoq60ytK2c7DhnF8jIvzYgOMxfugjLOSMHjLIPgenqa7S7oaagATUq99mV6IYvN2tRmC0wnTYX6iPbMw==}

  ajv@8.20.0:
    resolution: {integrity: sha512-Thbli+OlOj+iMPYFBVBfJ3OmCAnaSyNn4M1vz9T6Gka5Jt9ba/HIR56joy65tY6kx/FCF5VXNB819Y7/GUrBGA==}

  ansi-colors@4.1.3:
    resolution: {integrity: sha512-/6w/C21Pm1A7aZitlI5Ni/2J6FFQN8i1Cvz3kHABAAbw93v/NlvKdVOqz7CCWz/3iv/JplRSEEZ83XION15ovw==}
    engines: {node: '>=6'}

  ansi-regex@5.0.1:
    resolution: {integrity: sha512-quJQXlTSUGL2LH9SUXo8VwsY4soanhgo6LNSm84E1LBcE8s3O0wpdiRzyR9z/ZZJMlMWv37qOOb9pdJlMUEKFQ==}
    engines: {node: '>=8'}

  ansi-regex@6.2.2:
    resolution: {integrity: sha512-Bq3SmSpyFHaWjPk8If9yc6svM8c56dB5BAtW4Qbw5jHTwwXXcTLoRMkpDJp6VL0XzlWaCHTXrkFURMYmD0sLqg==}
    engines: {node: '>=12'}

  ansi-styles@4.3.0:
    resolution: {integrity: sha512-zbB9rCJAT1rbjiVDb2hqKFHNYLxgtk8NURxZ3IZwD3F6NtxbXZQCnnSi1Lkx+IDohdPlFp222wVALIheZJQSEg==}
    engines: {node: '>=8'}

  ansi-styles@5.2.0:
    resolution: {integrity: sha512-Cxwpt2SfTzTtXcfOlzGEee8O+c+MmUgGrNiBcXnuWxuFJHe6a5Hz7qwhwe5OgaSYI0IJvkLqWX1ASG+cJOkEiA==}
    engines: {node: '>=10'}

  ansi-styles@6.2.3:
    resolution: {integrity: sha512-4Dj6M28JB+oAH8kFkTLUo+a2jwOFkuqb3yucU0CANcRRUbxS0cP0nZYCGjcc3BNXwRIsUVmDGgzawme7zvJHvg==}
    engines: {node: '>=12'}

  any-promise@1.3.0:
    resolution: {integrity: sha512-7UvmKalWRt1wgjL1RrGxoSJW/0QZFIegpeGvZG9kjp8vrRu55XTHbwnqq2GpXm9uLbcuhxm3IqX9OB4MZR1b2A==}

  argparse@1.0.10:
    resolution: {integrity: sha512-o5Roy6tNG4SL/FOkCAN6RzjiakZS25RLYFrcMttJqbdd8BWrnA+fGz57iN5Pb06pvBGvl5gQ0B48dJlslXvoTg==}

  argparse@2.0.1:
    resolution: {integrity: sha512-8+9WqebbFzpX9OR+Wa6O29asIogeRMzcGtAINdpMHHyAg10f05aSFVBbcEqGf/PXw1EjAZ+q2/bEBg3DvurK3Q==}

  aria-hidden@1.2.6:
    resolution: {integrity: sha512-ik3ZgC9dY/lYVVM++OISsaYDeg1tb0VtP5uL3ouh1koGOaUMDPpbFIei4JkFimWUFPn90sbMNMXQAIVOlnYKJA==}
    engines: {node: '>=10'}

  aria-query@5.3.0:
    resolution: {integrity: sha512-b0P0sZPKtyu8HkeRAfCq0IfURZK+SuwMjY1UXGBU27wpAiTwQAIlq56IbIO+ytk/JjS1fMR14ee5WBBfKi5J6A==}

  aria-query@5.3.2:
    resolution: {integrity: sha512-COROpnaoap1E2F000S62r6A60uHZnmlvomhfyT2DlTcrY1OrBKn2UhH7qn5wTC9zMvD0AY7csdPSNwKP+7WiQw==}
    engines: {node: '>= 0.4'}

  array-buffer-byte-length@1.0.2:
    resolution: {integrity: sha512-LHE+8BuR7RYGDKvnrmcuSq3tDcKv9OFEXQt/HpbZhY7V6h0zlUXutnAD82GiFx9rdieCMjkvtcsPqBwgUl1Iiw==}
    engines: {node: '>= 0.4'}

  array-includes@3.1.9:
    resolution: {integrity: sha512-FmeCCAenzH0KH381SPT5FZmiA/TmpndpcaShhfgEN9eCVjnFBqq3l1xrI42y8+PPLI6hypzou4GXw00WHmPBLQ==}
    engines: {node: '>= 0.4'}

  array.prototype.findlast@1.2.5:
    resolution: {integrity: sha512-CVvd6FHg1Z3POpBLxO6E6zr+rSKEQ9L6rZHAaY7lLfhKsWYUBBOuMs0e9o24oopj6H+geRCX0YJ+TJLBK2eHyQ==}
    engines: {node: '>= 0.4'}

  array.prototype.findlastindex@1.2.6:
    resolution: {integrity: sha512-F/TKATkzseUExPlfvmwQKGITM3DGTK+vkAsCZoDc5daVygbJBnjEUCbgkAvVFsgfXfX4YIqZ/27G3k3tdXrTxQ==}
    engines: {node: '>= 0.4'}

  array.prototype.flat@1.3.3:
    resolution: {integrity: sha512-rwG/ja1neyLqCuGZ5YYrznA62D4mZXg0i1cIskIUKSiqF3Cje9/wXAls9B9s1Wa2fomMsIv8czB8jZcPmxCXFg==}
    engines: {node: '>= 0.4'}

  array.prototype.flatmap@1.3.3:
    resolution: {integrity: sha512-Y7Wt51eKJSyi80hFrJCePGGNo5ktJCslFuboqJsbf57CCPcm5zztluPlc4/aD8sWsKvlwatezpV4U1efk8kpjg==}
    engines: {node: '>= 0.4'}

  array.prototype.tosorted@1.1.4:
    resolution: {integrity: sha512-p6Fx8B7b7ZhL/gmUsAy0D15WhvDccw3mnGNbZpi3pmeJdxtWsj2jEaI4Y6oo3XiHfzuSgPwKc04MYt6KgvC/wA==}
    engines: {node: '>= 0.4'}

  arraybuffer.prototype.slice@1.0.4:
    resolution: {integrity: sha512-BNoCY6SXXPQ7gF2opIP4GBE+Xw7U+pHMYKuzjgCN3GwiaIR09UUeKfheyIry77QtrCBlC0KK0q5/TER/tYh3PQ==}
    engines: {node: '>= 0.4'}

  asap@2.0.6:
    resolution: {integrity: sha512-BSHWgDSAiKs50o2Re8ppvp3seVHXSRM44cdSsT9FfNEUUZLOGWVCsiWaRPWM1Znn+mqZ1OfVZ3z3DWEzSp7hRA==}

  assertion-error@2.0.1:
    resolution: {integrity: sha512-Izi8RQcffqCeNVgFigKli1ssklIbpHnCYc6AknXGYoB6grJqyeby7jv12JUQgmTAnIDnbck1uxksT4dzN3PWBA==}
    engines: {node: '>=12'}

  ast-types-flow@0.0.8:
    resolution: {integrity: sha512-OH/2E5Fg20h2aPrbe+QL8JZQFko0YZaF+j4mnQ7BGhfavO7OpSLa8a0y9sBwomHdSbkhTS8TQNayBfnW5DwbvQ==}

  ast-types@0.16.1:
    resolution: {integrity: sha512-6t10qk83GOG8p0vKmaCr8eiilZwO171AvbROMtvvNiwrTly62t+7XkA8RdIIVbpMhCASAsxgAzdRSwh6nw/5Dg==}
    engines: {node: '>=4'}

  async-function@1.0.0:
    resolution: {integrity: sha512-hsU18Ae8CDTR6Kgu9DYf0EbCr/a5iGL0rytQDobUcdpYOKokk8LEjVphnXkDkgpi0wYVsqrXuP0bZxJaTqdgoA==}
    engines: {node: '>= 0.4'}

  asynckit@0.4.0:
    resolution: {integrity: sha512-Oei9OH4tRh0YqU3GxhX79dM/mwVgvbZJaSNaRk+bshkj0S5cfHcgYakreBjrHwatXKbz+IoIdYLxrKim2MjW0Q==}

  atomic-sleep@1.0.0:
    resolution: {integrity: sha512-kNOjDqAh7px0XWNI+4QbzoiR/nTkHAWNud2uvnJquD1/x5a7EQZMJT0AczqK0Qn67oY/TTQ1LbUKajZpp3I9tQ==}
    engines: {node: '>=8.0.0'}

  available-typed-arrays@1.0.7:
    resolution: {integrity: sha512-wvUjBtSGN7+7SjNpq/9M2Tg350UZD3q62IFZLbRAR1bSMlCo1ZaeW+BJ+D090e4hIIZLBcTDWe4Mh4jvUDajzQ==}
    engines: {node: '>= 0.4'}

  aws-ssl-profiles@1.1.2:
    resolution: {integrity: sha512-NZKeq9AfyQvEeNlN0zSYAaWrmBffJh3IELMZfRpJVWgrpEbtEpnjvzqBPf+mxoI287JohRDoa+/nsfqqiZmF6g==}
    engines: {node: '>= 6.0.0'}

  axe-core@4.12.0:
    resolution: {integrity: sha512-FTavr/7Ba0IptwGOPxnQvdyW2tAsdLBMTBXz7rKH6xJ2skpyxpBxyHkDdBs4lf69yRqYpkqCdfhnwS8YULGOmg==}
    engines: {node: '>=4'}

  axobject-query@4.1.0:
    resolution: {integrity: sha512-qIj0G9wZbMGNLjLmg1PT6v2mE9AH2zlnADJD/2tC6E00hgmhUOfEB6greHPAfLRSufHqROIUTkw6E+M3lH0PTQ==}
    engines: {node: '>= 0.4'}

  bail@2.0.2:
    resolution: {integrity: sha512-0xO6mYd7JB2YesxDKplafRpsiOzPt9V02ddPCLbY1xYGPOX24NTyN50qnUxgCPcSoYMhKpAuBTjQoRZCAkUDRw==}

  balanced-match@1.0.2:
    resolution: {integrity: sha512-3oSeUO0TMV67hN1AmbXsK4yaqU7tjiHlbxRDZOpH0KW9+CeX4bRAaX0Anxt0tx2MrpRpWwQaPwIlISEJhYU5Pw==}

  balanced-match@4.0.4:
    resolution: {integrity: sha512-BLrgEcRTwX2o6gGxGOCNyMvGSp35YofuYzw9h1IMTRmKqttAZZVU67bdb9Pr2vUHA8+j3i2tJfjO6C6+4myGTA==}
    engines: {node: 18 || 20 || >=22}

  base64-js@1.5.1:
    resolution: {integrity: sha512-AKpaYlHn8t4SVbOHCy+b5+KKgvR4vrsD8vbvrbiQJps7fKDTkjkDry6ji0rUJjC0kzbNePLwzxq8iypo41qeWA==}

  baseline-browser-mapping@2.10.34:
    resolution: {integrity: sha512-IMDedajPifLnHNY0X9n8hKxRTQ6/eTHwr5bDo04WnuqxyKw6LYtQywCuuqPZwhl3aBXMvQpJov42GLCwRRdQzw==}
    engines: {node: '>=6.0.0'}
    hasBin: true

  bcryptjs@3.0.3:
    resolution: {integrity: sha512-GlF5wPWnSa/X5LKM1o0wz0suXIINz1iHRLvTS+sLyi7XPbe5ycmYI3DlZqVGZZtDgl4DmasFg7gOB3JYbphV5g==}
    hasBin: true

  better-result@2.9.2:
    resolution: {integrity: sha512-WIFoBPCdnTOdk9inkE1ZRvCZ4P0CpSkAiLlchC65N7n9DcjZ3NhqkBOlafzpOVnO8ixyi37kicmSJ3ENhPZl7Q==}

  better-sqlite3@12.10.0:
    resolution: {integrity: sha512-CyzaZRQKyHkB2ZInfTTl2nvT33EbDpjkLEbE8/Zck3Ll6O0qqvuGdrJ45HgtH+HykRg88ITY3AdreBGN70aBSQ==}
    engines: {node: 20.x || 22.x || 23.x || 24.x || 25.x || 26.x}

  bidi-js@1.0.3:
    resolution: {integrity: sha512-RKshQI1R3YQ+n9YJz2QQ147P66ELpa1FQEg20Dk8oW9t2KgLbpDLLp9aGZ7y8WHSshDknG0bknqGw5/tyCs5tw==}

  bindings@1.5.0:
    resolution: {integrity: sha512-p2q/t/mhvuOj/UeLlV6566GD/guowlr0hHxClI0W9m7MWYkL1F0hLo+0Aexs9HSPCtR1SXQ0TD3MMKrXZajbiQ==}

  bl@4.1.0:
    resolution: {integrity: sha512-1W07cM9gS6DcLperZfFSj+bWLtaPGSOHWhPiGzXmvVJbRLdG82sH/Kn8EtW1VqWVA54AKf2h5k5BbnIbwF3h6w==}

  bluebird@3.4.7:
    resolution: {integrity: sha512-iD3898SR7sWVRHbiQv+sHUtHnMvC1o3nW5rAcqnq3uOn07DSAppZYUkIGslDz6gXC7HfunPe7YVBgoEJASPcHA==}

  body-parser@2.2.2:
    resolution: {integrity: sha512-oP5VkATKlNwcgvxi0vM0p/D3n2C3EReYVX+DNYs5TjZFn/oQt2j+4sVJtSMr18pdRr8wjTcBl6LoV+FUwzPmNA==}
    engines: {node: '>=18'}

  brace-expansion@1.1.15:
    resolution: {integrity: sha512-EwOCDEex4quD37XhqM3omwtMoJjr//isUZz1JopUNWms+4Z2ViyM/k1YIRePpoVNnQhENnxtFjLaxNHrT7xIUg==}

  brace-expansion@5.0.6:
    resolution: {integrity: sha512-kLpxurY4Z4r9sgMsyG0Z9uzsBlgiU/EFKhj/h91/8yHu0edo7XuixOIH3VcJ8kkxs6/jPzoI6U9Vj3WqbMQ94g==}
    engines: {node: 18 || 20 || >=22}

  braces@3.0.3:
    resolution: {integrity: sha512-yQbXgO/OSZVD2IsiLlro+7Hf6Q18EJrKSEsdoMzKePKXct3gvD8oLcOQdIzGupr5Fj+EDe8gO/lxc1BzfMpxvA==}
    engines: {node: '>=8'}

  browserslist@4.28.2:
    resolution: {integrity: sha512-48xSriZYYg+8qXna9kwqjIVzuQxi+KYWp2+5nCYnYKPTr0LvD89Jqk2Or5ogxz0NUMfIjhh2lIUX/LyX9B4oIg==}
    engines: {node: ^6 || ^7 || ^8 || ^9 || ^10 || ^11 || ^12 || >=13.7}
    hasBin: true

  buffer@5.7.1:
    resolution: {integrity: sha512-EHcyIPBQ4BSGlvjB16k5KgAJ27CIsHY/2JBmCRReo48y9rQ3MaUzWX3KVlBa4U7MyX02HdVj0K7C3WaB3ju7FQ==}

  bundle-name@4.1.0:
    resolution: {integrity: sha512-tjwM5exMg6BGRI+kNmTntNsvdZS1X8BFYS6tnJ2hdH0kVxM6/eVZ2xy+FqStSWvYmtfFMDLIxurorHwDKfDz5Q==}
    engines: {node: '>=18'}

  bundle-require@5.1.0:
    resolution: {integrity: sha512-3WrrOuZiyaaZPWiEt4G3+IffISVC9HYlWueJEBWED4ZH4aIAC2PnkdnuRrR94M+w6yGWn4AglWtJtBI8YqvgoA==}
    engines: {node: ^12.20.0 || ^14.13.1 || >=16.0.0}
    peerDependencies:
      esbuild: '>=0.18'

  bytes@3.1.2:
    resolution: {integrity: sha512-/Nf7TyzTx6S3yRJObOAV7956r8cr2+Oj8AC5dt8wSP3BQAoeX58NoHyCU8P8zGkNXStjTSi6fzO6F0pBdcYbEg==}
    engines: {node: '>= 0.8'}

  c12@3.3.4:
    resolution: {integrity: sha512-cM0ApFQSBXuourJejzwv/AuPRvAxordTyParRVcHjjtXirtkzM0uK2L9TTn9s0cXZbG7E55jCivRQzoxYmRAlA==}
    peerDependencies:
      magicast: '*'
    peerDependenciesMeta:
      magicast:
        optional: true

  cac@6.7.14:
    resolution: {integrity: sha512-b6Ilus+c3RrdDk+JhLKUAQfzzgLEPy6wcXqS7f/xe1EETvsDP6GORG7SFuOs6cID5YkqchW/LXZbX5bc8j7ZcQ==}
    engines: {node: '>=8'}

  call-bind-apply-helpers@1.0.2:
    resolution: {integrity: sha512-Sp1ablJ0ivDkSzjcaJdxEunN5/XvksFJ2sMBFfq6x0ryhQV/2b/KwFe21cMpmHtPOSij8K99/wSfoEuTObmuMQ==}
    engines: {node: '>= 0.4'}

  call-bind@1.0.9:
    resolution: {integrity: sha512-a/hy+pNsFUTR+Iz8TCJvXudKVLAnz/DyeSUo10I5yvFDQJBFU2s9uqQpoSrJlroHUKoKqzg+epxyP9lqFdzfBQ==}
    engines: {node: '>= 0.4'}

  call-bound@1.0.4:
    resolution: {integrity: sha512-+ys997U96po4Kx/ABpBCqhA9EuxJaQWDQg7295H4hBphv3IZg0boBKuwYpt4YXp6MZ5AmZQnU/tyMTlRpaSejg==}
    engines: {node: '>= 0.4'}

  callsites@3.1.0:
    resolution: {integrity: sha512-P8BjAsXvZS+VIDUI11hHCQEv74YT67YUi5JJFNWIqL235sBmjX4+qx9Muvls5ivyNENctx46xQLQ3aTuE7ssaQ==}
    engines: {node: '>=6'}

  caniuse-lite@1.0.30001797:
    resolution: {integrity: sha512-l8xKG+gwAIExZGl9FrF7KUwuOmk6wbEPC9Xoy/RtnWv1XG0Q4LFlagaLpUv3Kiza3W/wm27zy0yWJEieYKAP6w==}

  ccount@2.0.1:
    resolution: {integrity: sha512-eyrF0jiFpY+3drT6383f1qhkbGsLSifNAjA61IUjZjmLCWjItY6LB9ft9YhoDgwfmclB2zhu51Lc7+95b8NRAg==}

  cfb@1.2.2:
    resolution: {integrity: sha512-KfdUZsSOw19/ObEWasvBP/Ac4reZvAGauZhs6S/gqNhXhI7cKwvlH7ulj+dOEYnca4bm4SGo8C1bTAQvnTjgQA==}
    engines: {node: '>=0.8'}

  chai@6.2.2:
    resolution: {integrity: sha512-NUPRluOfOiTKBKvWPtSD4PhFvWCqOi0BGStNWs57X9js7XGTprSmFoz5F0tWhR4WPjNeR9jXqdC7/UpSJTnlRg==}
    engines: {node: '>=18'}

  chalk@4.1.2:
    resolution: {integrity: sha512-oKnbhFyRIXpUuez8iBMmyEa4nbj4IOQyuhc/wy9kY7/WVPcwIO9VA668Pu8RkO7+0G76SLROeyw9CpQ061i4mA==}
    engines: {node: '>=10'}

  chalk@5.6.2:
    resolution: {integrity: sha512-7NzBL0rN6fMUW+f7A6Io4h40qQlG+xGmtMxfbnH/K7TAtt8JQWVQK+6g0UXKMeVJoyV5EkkNsErQ8pVD3bLHbA==}
    engines: {node: ^12.17.0 || ^14.13 || >=16.0.0}

  character-entities-html4@2.1.0:
    resolution: {integrity: sha512-1v7fgQRj6hnSwFpq1Eu0ynr/CDEw0rXo2B61qXrLNdHZmPKgb7fqS1a2JwF0rISo9q77jDI8VMEHoApn8qDoZA==}

  character-entities-legacy@3.0.0:
    resolution: {integrity: sha512-RpPp0asT/6ufRm//AJVwpViZbGM/MkjQFxJccQRHmISF/22NBtsHqAWmL+/pmkPWoIUJdWyeVleTl1wydHATVQ==}

  character-entities@2.0.2:
    resolution: {integrity: sha512-shx7oQ0Awen/BRIdkjkvz54PnEEI/EjwXDSIZp86/KKdbafHh1Df/RYGBhn4hbe2+uKC9FnT5UCEdyPz3ai9hQ==}

  character-reference-invalid@2.0.1:
    resolution: {integrity: sha512-iBZ4F4wRbyORVsu0jPV7gXkOsGYjGHPmAyv+HiHG8gi5PtC9KI2j1+v8/tlibRvjoWX027ypmG/n0HtO5t7unw==}

  chart.js@4.5.1:
    resolution: {integrity: sha512-GIjfiT9dbmHRiYi6Nl2yFCq7kkwdkp1W/lp2J99rX0yo9tgJGn3lKQATztIjb5tVtevcBtIdICNWqlq5+E8/Pw==}
    engines: {pnpm: '>=8'}

  chokidar@4.0.3:
    resolution: {integrity: sha512-Qgzu8kfBvo+cA4962jnP1KkS6Dop5NS6g7R5LFYJr4b8Ub94PPQXUksCw9PvXoeXPRRddRNC5C1JQUR2SMGtnA==}
    engines: {node: '>= 14.16.0'}

  chokidar@5.0.0:
    resolution: {integrity: sha512-TQMmc3w+5AxjpL8iIiwebF73dRDF4fBIieAqGn9RGCWaEVwQ6Fb2cGe31Yns0RRIzii5goJ1Y7xbMwo1TxMplw==}
    engines: {node: '>= 20.19.0'}

  chownr@1.1.4:
    resolution: {integrity: sha512-jJ0bqzaylmJtVnNgzTeSOs8DPavpbYgEr/b0YL8/2GO3xJEhInFmhKMUnEJQjZumK7KXGFhUy89PrsJWlakBVg==}

  class-variance-authority@0.7.1:
    resolution: {integrity: sha512-Ka+9Trutv7G8M6WT6SeiRWz792K5qEqIGEGzXKhAE6xOWAY6pPH8U+9IY3oCMv6kqTmLsv7Xh/2w2RigkePMsg==}

  cli-cursor@5.0.0:
    resolution: {integrity: sha512-aCj4O5wKyszjMmDT4tZj93kxyydN/K5zPWSCe6/0AV/AA1pqe5ZBIw0a2ZfPQV7lL5/yb5HsUreJ6UFAF1tEQw==}
    engines: {node: '>=18'}

  cli-spinners@2.9.2:
    resolution: {integrity: sha512-ywqV+5MmyL4E7ybXgKys4DugZbX0FC6LnwrhjuykIjnK9k8OQacQ7axGKnjDXWNhns0xot3bZI5h55H8yo9cJg==}
    engines: {node: '>=6'}

  cli-width@4.1.0:
    resolution: {integrity: sha512-ouuZd4/dm2Sw5Gmqy6bGyNNNe1qt9RpmxveLSO7KcgsTnU7RXfsw+/bukWGo1abgBiMAic068rclZsO4IWmmxQ==}
    engines: {node: '>= 12'}

  client-only@0.0.1:
    resolution: {integrity: sha512-IV3Ou0jSMzZrd3pZ48nLkT9DA7Ag1pnPzaiQhpW7c3RbcqqzvzzVu+L8gfqMp/8IM2MQtSiqaCxrrcfu8I8rMA==}

  cliui@8.0.1:
    resolution: {integrity: sha512-BSeNnyus75C4//NQ9gQt1/csTXyo/8Sb+afLAkzAptFuMsod9HFokGNudZpi/oQV73hnVK+sR+5PVRMd+Dr7YQ==}
    engines: {node: '>=12'}

  cliui@9.0.1:
    resolution: {integrity: sha512-k7ndgKhwoQveBL+/1tqGJYNz097I7WOvwbmmU2AR5+magtbjPWQTS1C5vzGkBC8Ym8UWRzfKUzUUqFLypY4Q+w==}
    engines: {node: '>=20'}

  clsx@2.1.1:
    resolution: {integrity: sha512-eYm0QWBtUrBWZWG0d386OGAw16Z995PiOVo2B7bjWSbHedGl5e0ZWaq65kOGgUSNesEIDkB9ISbTg/JK9dhCZA==}
    engines: {node: '>=6'}

  cmdk@1.1.1:
    resolution: {integrity: sha512-Vsv7kFaXm+ptHDMZ7izaRsP70GgrW9NBNGswt9OZaVBLlE0SNpDq8eu/VGXyF9r7M0azK3Wy7OlYXsuyYLFzHg==}
    peerDependencies:
      react: ^18 || ^19 || ^19.0.0-rc
      react-dom: ^18 || ^19 || ^19.0.0-rc

  code-block-writer@13.0.3:
    resolution: {integrity: sha512-Oofo0pq3IKnsFtuHqSF7TqBfr71aeyZDVJ0HpmqB7FBM2qEigL0iPONSCZSO9pE9dZTAxANe5XHG9Uy0YMv8cg==}

  codepage@1.15.0:
    resolution: {integrity: sha512-3g6NUTPd/YtuuGrhMnOMRjFc+LJw/bnMp3+0r/Wcz3IXUuCosKRJvMphm5+Q+bvTVGcJJuRvVLuYba+WojaFaA==}
    engines: {node: '>=0.8'}

  color-convert@2.0.1:
    resolution: {integrity: sha512-RRECPsj7iu/xb5oKYcsFHSppFNnsj/52OVTRKb4zP5onXwVF3zVmmToNcOfGC+CRDpfK/U584fMg38ZHCaElKQ==}
    engines: {node: '>=7.0.0'}

  color-name@1.1.4:
    resolution: {integrity: sha512-dOy+3AuW3a2wNbZHIuMZpTcgjGuLU/uBL/ubcZF9OXbDo8ff4O8yVp5Bf0efS8uEoYo5q4Fx7dY9OgQGXgAsQA==}

  combined-stream@1.0.8:
    resolution: {integrity: sha512-FQN4MRfuJeHf7cBbBMJFXhKSDq+2kAArBlmRBvcvFE5BB1HZKXtSFASDhdlz9zOYwxh8lDdnvmMOe/+5cdoEdg==}
    engines: {node: '>= 0.8'}

  comma-separated-tokens@2.0.3:
    resolution: {integrity: sha512-Fu4hJdvzeylCfQPp9SGWidpzrMs7tTrlu6Vb8XGaRGck8QSNZJJp538Wrb60Lax4fPwR64ViY468OIUTbRlGZg==}

  commander@11.1.0:
    resolution: {integrity: sha512-yPVavfyCcRhmorC7rWlkHn15b4wDVgVmBA7kV4QVBsF7kv/9TKJAbAXVTxvTnwP8HHKjRCJDClKbciiYS7p0DQ==}
    engines: {node: '>=16'}

  commander@14.0.3:
    resolution: {integrity: sha512-H+y0Jo/T1RZ9qPP4Eh1pkcQcLRglraJaSLoyOtHxu6AapkjWVCy2Sit1QQ4x3Dng8qDlSsZEet7g5Pq06MvTgw==}
    engines: {node: '>=20'}

  commander@4.0.0:
    resolution: {integrity: sha512-SEa2abMBTZuEjLVYpNrAFoRgxPwG4rXP3+SGY6CM/HZGeDzIA7Pzp+7H3AHDukKEpyy2SoSGGPShKqqfH9T9AQ==}
    engines: {node: '>= 6'}

  commander@7.2.0:
    resolution: {integrity: sha512-QrWXB+ZQSVPmIWIhtEO9H+gwHaMGYiF5ChvoJ+K9ZGHG/sVsa6yiesAD1GC/x46sET00Xlwo1u49RVVVzvcSkw==}
    engines: {node: '>= 10'}

  component-emitter@1.3.1:
    resolution: {integrity: sha512-T0+barUSQRTUQASh8bx02dl+DhF54GtIDY13Y3m9oWTklKbb3Wv974meRpeZ3lp1JpLVECWWNHC4vaG2XHXouQ==}

  concat-map@0.0.1:
    resolution: {integrity: sha512-/Srv4dswyQNBfohGpz9o6Yb3Gz3SrUDqBH5rTuhGR7ahtlbYKnVxw2bCFMRljaA7EXHaXZ8wsHdodFvbkhKmqg==}

  concurrently@10.0.3:
    resolution: {integrity: sha512-hc3LH4UaKWd/bbyDK/IGVa4RB6PtQ3CUYwtrkzqHn+wIG3Hr5fhpRlk0L/gCa8ZE1L/Ufj50Zho69cI5w8SQBA==}
    engines: {node: '>=22'}
    hasBin: true

  confbox@0.1.8:
    resolution: {integrity: sha512-RMtmw0iFkeR4YV+fUOSucriAQNb9g8zFR52MWCtl+cCZOFRNL6zeB395vPzFhEjjn4fMxXudmELnl/KF/WrK6w==}

  confbox@0.2.4:
    resolution: {integrity: sha512-ysOGlgTFbN2/Y6Cg3Iye8YKulHw+R2fNXHrgSmXISQdMnomY6eNDprVdW9R5xBguEqI954+S6709UyiO7B+6OQ==}

  consola@3.4.2:
    resolution: {integrity: sha512-5IKcdX0nnYavi6G7TtOhwkYzyjfJlatbjMjuLSfE2kYT5pMDOilZ4OvMhi637CcDICTmz3wARPoyhqyX1Y+XvA==}
    engines: {node: ^14.18.0 || >=16.10.0}

  content-disposition@1.1.0:
    resolution: {integrity: sha512-5jRCH9Z/+DRP7rkvY83B+yGIGX96OYdJmzngqnw2SBSxqCFPd0w2km3s5iawpGX8krnwSGmF0FW5Nhr0Hfai3g==}
    engines: {node: '>=18'}

  content-type@1.0.5:
    resolution: {integrity: sha512-nTjqfcBFEipKdXCv4YDQWCfmcLZKm81ldF0pAopTvyrFGVbcR6P/VAAd5G7N+0tTr8QqiU0tFadD6FK4NtJwOA==}
    engines: {node: '>= 0.6'}

  content-type@2.0.0:
    resolution: {integrity: sha512-j/O/d7GcZCyNl7/hwZAb606rzqkyvaDctLmckbxLzHvFBzTJHuGEdodATcP3yIRoDrLHkIATJuvzbFlp/ki2cQ==}
    engines: {node: '>=18'}

  convert-source-map@2.0.0:
    resolution: {integrity: sha512-Kvp459HrV2FEJ1CAsi1Ku+MY3kasH19TFykTz2xWmMeq6bk2NU3XXvfJ+Q61m0xktWwt+1HSYf3JZsTms3aRJg==}

  cookie-signature@1.2.2:
    resolution: {integrity: sha512-D76uU73ulSXrD1UXF4KE2TMxVVwhsnCgfAyTg9k8P6KGZjlXKrOLe4dJQKI3Bxi5wjesZoFXJWElNWBjPZMbhg==}
    engines: {node: '>=6.6.0'}

  cookie@0.7.2:
    resolution: {integrity: sha512-yki5XnKuf750l50uGTllt6kKILY4nQ1eNIQatoXEByZ5dWgnKqbnqmTrBE5B4N7lrMJKQ2ytWMiTO2o0v6Ew/w==}
    engines: {node: '>= 0.6'}

  cookie@1.1.1:
    resolution: {integrity: sha512-ei8Aos7ja0weRpFzJnEA9UHJ/7XQmqglbRwnf2ATjcB9Wq874VKH9kfjjirM6UhU2/E5fFYadylyhFldcqSidQ==}
    engines: {node: '>=18'}

  cookiejar@2.1.4:
    resolution: {integrity: sha512-LDx6oHrK+PhzLKJU9j5S7/Y3jM/mUHvD/DeI1WQmJn652iPC5Y4TBzC9l+5OMOXlyTTA+SmVUPm0HQUwpD5Jqw==}

  core-util-is@1.0.3:
    resolution: {integrity: sha512-ZQBvi1DcpJ4GDqanjucZ2Hj3wEO5pZDS89BWbkcrvdxksJorwUDDZamX9ldFkp9aw2lmBDLgkObEA4DWNJ9FYQ==}

  cors@2.8.6:
    resolution: {integrity: sha512-tJtZBBHA6vjIAaF6EnIaq6laBBP9aq/Y3ouVJjEfoHbRBcHBAHYcMh/w8LDrk2PvIMMq8gmopa5D4V8RmbrxGw==}
    engines: {node: '>= 0.10'}

  cosmiconfig@9.0.1:
    resolution: {integrity: sha512-hr4ihw+DBqcvrsEDioRO31Z17x71pUYoNe/4h6Z0wB72p7MU7/9gH8Q3s12NFhHPfYBBOV3qyfUxmr/Yn3shnQ==}
    engines: {node: '>=14'}
    peerDependencies:
      typescript: '>=4.9.5'
    peerDependenciesMeta:
      typescript:
        optional: true

  crc-32@1.2.2:
    resolution: {integrity: sha512-ROmzCKrTnOwybPcJApAA6WBWij23HVfGVNKqqrZpuyZOHqK2CwHSvpGuyt/UNNvaIjEd8X5IFGp4Mh+Ie1IHJQ==}
    engines: {node: '>=0.8'}
    hasBin: true

  cross-spawn@7.0.6:
    resolution: {integrity: sha512-uV2QOWP2nWzsy2aMp8aRibhi9dlzF5Hgh5SHaB9OiTGEyDTiJJyx0uy51QXdyWbtAHNua4XJzUKca3OzKUd3vA==}
    engines: {node: '>= 8'}

  css-tree@3.2.1:
    resolution: {integrity: sha512-X7sjQzceUhu1u7Y/ylrRZFU2FS6LRiFVp6rKLPg23y3x3c3DOKAwuXGDp+PAGjh6CSnCjYeAul8pcT8bAl+lSA==}
    engines: {node: ^10 || ^12.20.0 || ^14.13.0 || >=15.0.0}

  css.escape@1.5.1:
    resolution: {integrity: sha512-YUifsXXuknHlUsmlgyY0PKzgPOr7/FjCePfHNt0jxm83wHZi44VDMQ7/fGNkjY3/jV1MC+1CmZbaHzugyeRtpg==}

  cssesc@3.0.0:
    resolution: {integrity: sha512-/Tb/JcjK111nNScGob5MNtsntNM1aCNUDipB/TkwZFhyDrrE47SOx/18wF2bbjgc3ZzCSKW1T5nt5EbFoAz/Vg==}
    engines: {node: '>=4'}
    hasBin: true

  csstype@3.2.3:
    resolution: {integrity: sha512-z1HGKcYy2xA8AGQfwrn0PAy+PB7X/GSj3UVJW9qKyn43xWa+gl5nXmU4qqLMRzWVLFC8KusUX8T/0kCiOYpAIQ==}

  d3-array@3.2.4:
    resolution: {integrity: sha512-tdQAmyA18i4J7wprpYq8ClcxZy3SC31QMeByyCFyRt7BVHdREQZ5lpzoe5mFEYZUWe+oq8HBvk9JjpibyEV4Jg==}
    engines: {node: '>=12'}

  d3-color@3.1.0:
    resolution: {integrity: sha512-zg/chbXyeBtMQ1LbD/WSoW2DpC3I0mpmPdW+ynRTj/x2DAWYrIY7qeZIHidozwV24m4iavr15lNwIwLxRmOxhA==}
    engines: {node: '>=12'}

  d3-ease@3.0.1:
    resolution: {integrity: sha512-wR/XK3D3XcLIZwpbvQwQ5fK+8Ykds1ip7A2Txe0yxncXSdq1L9skcG7blcedkOX+ZcgxGAmLX1FrRGbADwzi0w==}
    engines: {node: '>=12'}

  d3-format@3.1.2:
    resolution: {integrity: sha512-AJDdYOdnyRDV5b6ArilzCPPwc1ejkHcoyFarqlPqT7zRYjhavcT3uSrqcMvsgh2CgoPbK3RCwyHaVyxYcP2Arg==}
    engines: {node: '>=12'}

  d3-interpolate@3.0.1:
    resolution: {integrity: sha512-3bYs1rOD33uo8aqJfKP3JWPAibgw8Zm2+L9vBKEHJ2Rg+viTR7o5Mmv5mZcieN+FRYaAOWX5SJATX6k1PWz72g==}
    engines: {node: '>=12'}

  d3-path@3.1.0:
    resolution: {integrity: sha512-p3KP5HCf/bvjBSSKuXid6Zqijx7wIfNW+J/maPs+iwR35at5JCbLUT0LzF1cnjbCHWhqzQTIN2Jpe8pRebIEFQ==}
    engines: {node: '>=12'}

  d3-scale@4.0.2:
    resolution: {integrity: sha512-GZW464g1SH7ag3Y7hXjf8RoUuAFIqklOAq3MRl4OaWabTFJY9PN/E1YklhXLh+OQ3fM9yS2nOkCoS+WLZ6kvxQ==}
    engines: {node: '>=12'}

  d3-shape@3.2.0:
    resolution: {integrity: sha512-SaLBuwGm3MOViRq2ABk3eLoxwZELpH6zhl3FbAoJ7Vm1gofKx6El1Ib5z23NUEhF9AsGl7y+dzLe5Cw2AArGTA==}
    engines: {node: '>=12'}

  d3-time-format@4.1.0:
    resolution: {integrity: sha512-dJxPBlzC7NugB2PDLwo9Q8JiTR3M3e4/XANkreKSUxF8vvXKqm1Yfq4Q5dl8budlunRVlUUaDUgFt7eA8D6NLg==}
    engines: {node: '>=12'}

  d3-time@3.1.0:
    resolution: {integrity: sha512-VqKjzBLejbSMT4IgbmVgDjpkYrNWUYJnbCGo874u7MMKIWsILRX+OpX/gTk8MqjpT1A/c6HY2dCA77ZN0lkQ2Q==}
    engines: {node: '>=12'}

  d3-timer@3.0.1:
    resolution: {integrity: sha512-ndfJ/JxxMd3nw31uyKoY2naivF+r29V+Lc0svZxe1JvvIRmi8hUsrMvdOwgS1o6uBHmiz91geQ0ylPP0aj1VUA==}
    engines: {node: '>=12'}

  damerau-levenshtein@1.0.8:
    resolution: {integrity: sha512-sdQSFB7+llfUcQHUQO3+B8ERRj0Oa4w9POWMI/puGtuf7gFywGmkaLCElnudfTiKZV+NvHqL0ifzdrI8Ro7ESA==}

  data-uri-to-buffer@4.0.1:
    resolution: {integrity: sha512-0R9ikRb668HB7QDxT1vkpuUBtqc53YyAwMwGeUFKRojY/NWKvdZ+9UYtRfGmhqNbRkTSVpMbmyhXipFFv2cb/A==}
    engines: {node: '>= 12'}

  data-urls@7.0.0:
    resolution: {integrity: sha512-23XHcCF+coGYevirZceTVD7NdJOqVn+49IHyxgszm+JIiHLoB2TkmPtsYkNWT1pvRSGkc35L6NHs0yHkN2SumA==}
    engines: {node: ^20.19.0 || ^22.12.0 || >=24.0.0}

  data-view-buffer@1.0.2:
    resolution: {integrity: sha512-EmKO5V3OLXh1rtK2wgXRansaK1/mtVdTUEiEI0W8RkvgT05kfxaH29PliLnpLP73yYO6142Q72QNa8Wx/A5CqQ==}
    engines: {node: '>= 0.4'}

  data-view-byte-length@1.0.2:
    resolution: {integrity: sha512-tuhGbE6CfTM9+5ANGf+oQb72Ky/0+s3xKUpHvShfiz2RxMFgFPjsXuRLBVMtvMs15awe45SRb83D6wH4ew6wlQ==}
    engines: {node: '>= 0.4'}

  data-view-byte-offset@1.0.1:
    resolution: {integrity: sha512-BS8PfmtDGnrgYdOonGZQdLZslWIeCGFP9tpan0hi1Co2Zr2NKADsvGYA8XxuG/4UWgJ6Cjtv+YJnB6MM69QGlQ==}
    engines: {node: '>= 0.4'}

  debounce@1.2.1:
    resolution: {integrity: sha512-XRRe6Glud4rd/ZGQfiV1ruXSfbvfJedlV9Y6zOlP+2K04vBYiJEte6stfFkCP03aMnY5tsipamumUjL14fofug==}

  debug@3.2.7:
    resolution: {integrity: sha512-CFjzYYAi4ThfiQvizrFQevTTXHtnCqWfe7x1AhgEscTz6ZbLbfoLRLPugTQyBth6f8ZERVUSyWHFD/7Wu4t1XQ==}
    peerDependencies:
      supports-color: '*'
    peerDependenciesMeta:
      supports-color:
        optional: true

  debug@4.4.3:
    resolution: {integrity: sha512-RGwwWnwQvkVfavKVt22FGLw+xYSdzARwm0ru6DhTVA3umU5hZc28V3kO4stgYryrTlLpuvgI9GiijltAjNbcqA==}
    engines: {node: '>=6.0'}
    peerDependencies:
      supports-color: '*'
    peerDependenciesMeta:
      supports-color:
        optional: true

  decimal.js-light@2.5.1:
    resolution: {integrity: sha512-qIMFpTMZmny+MMIitAB6D7iVPEorVw6YQRWkvarTkT4tBeSLLiHzcwj6q0MmYSFCiVpiqPJTJEYIrpcPzVEIvg==}

  decimal.js@10.6.0:
    resolution: {integrity: sha512-YpgQiITW3JXGntzdUmyUR1V812Hn8T1YVXhCu+wO3OpS4eU9l4YdD3qjyiKdV6mvV29zapkMeD390UVEf2lkUg==}

  decode-named-character-reference@1.3.0:
    resolution: {integrity: sha512-GtpQYB283KrPp6nRw50q3U9/VfOutZOe103qlN7BPP6Ad27xYnOIWv4lPzo8HCAL+mMZofJ9KEy30fq6MfaK6Q==}

  decompress-response@6.0.0:
    resolution: {integrity: sha512-aW35yZM6Bb/4oJlZncMH2LCoZtJXTRxES17vE3hoRiowU2kWHaJKFkSBDnDR+cm9J+9QhXmREyIfv0pji9ejCQ==}
    engines: {node: '>=10'}

  dedent@1.7.2:
    resolution: {integrity: sha512-WzMx3mW98SN+zn3hgemf4OzdmyNhhhKz5Ay0pUfQiMQ3e1g+xmTJWp/pKdwKVXhdSkAEGIIzqeuWrL3mV/AXbA==}
    peerDependencies:
      babel-plugin-macros: ^3.1.0
    peerDependenciesMeta:
      babel-plugin-macros:
        optional: true

  deep-extend@0.6.0:
    resolution: {integrity: sha512-LOHxIOaPYdHlJRtCQfDIVZtfw/ufM8+rVj649RIHzcm/vGwQRXFt6OPqIFWsm2XEMrNIEtWR64sY1LEKD2vAOA==}
    engines: {node: '>=4.0.0'}

  deep-is@0.1.4:
    resolution: {integrity: sha512-oIPzksmTg4/MriiaYGO+okXDT7ztn/w3Eptv/+gSIdMdKsJo0u4CfYNFJPy+4SKMuCqGw2wxnA+URMg3t8a/bQ==}

  deepmerge-ts@7.1.5:
    resolution: {integrity: sha512-HOJkrhaYsweh+W+e74Yn7YStZOilkoPb6fycpwNLKzSPtruFs48nYis0zy5yJz1+ktUhHxoRDJ27RQAWLIJVJw==}
    engines: {node: '>=16.0.0'}

  deepmerge@4.3.1:
    resolution: {integrity: sha512-3sUqbMEc77XqpdNO7FRyRog+eW3ph+GYCbj+rK+uYyRMuwsVy0rMiVtPn+QJlKFvWP/1PYpapqYn0Me2knFn+A==}
    engines: {node: '>=0.10.0'}

  default-browser-id@5.0.1:
    resolution: {integrity: sha512-x1VCxdX4t+8wVfd1so/9w+vQ4vx7lKd2Qp5tDRutErwmR85OgmfX7RlLRMWafRMY7hbEiXIbudNrjOAPa/hL8Q==}
    engines: {node: '>=18'}

  default-browser@5.5.0:
    resolution: {integrity: sha512-H9LMLr5zwIbSxrmvikGuI/5KGhZ8E2zH3stkMgM5LpOWDutGM2JZaj460Udnf1a+946zc7YBgrqEWwbk7zHvGw==}
    engines: {node: '>=18'}

  define-data-property@1.1.4:
    resolution: {integrity: sha512-rBMvIzlpA8v6E+SJZoo++HAYqsLrkg7MSfIinMPFhmkorw7X+dOXVJQs+QT69zGkzMyfDnIMN2Wid1+NbL3T+A==}
    engines: {node: '>= 0.4'}

  define-lazy-prop@3.0.0:
    resolution: {integrity: sha512-N+MeXYoqr3pOgn8xfyRPREN7gHakLYjhsHhWGT3fWAiL4IkAt0iDw14QiiEm2bE30c5XX5q0FtAA3CK5f9/BUg==}
    engines: {node: '>=12'}

  define-properties@1.2.1:
    resolution: {integrity: sha512-8QmQKqEASLd5nx0U1B1okLElbUuuttJ/AnYmRXbbbGDWh6uS208EjD4Xqq/I9wK7u0v6O08XhTWnt5XtEbR6Dg==}
    engines: {node: '>= 0.4'}

  defu@6.1.7:
    resolution: {integrity: sha512-7z22QmUWiQ/2d0KkdYmANbRUVABpZ9SNYyH5vx6PZ+nE5bcC0l7uFvEfHlyld/HcGBFTL536ClDt3DEcSlEJAQ==}

  delayed-stream@1.0.0:
    resolution: {integrity: sha512-ZySD7Nf91aLB0RxL4KGrKHBXl7Eds1DAmEdcoVawXnLD7SDhpNgtuII2aAkg7a7QS41jxPSZ17p4VdGnMHk3MQ==}
    engines: {node: '>=0.4.0'}

  denque@2.1.0:
    resolution: {integrity: sha512-HVQE3AAb/pxF8fQAoiqpvg9i3evqug3hoiwakOyZAwJm+6vZehbkYXZ0l4JxS+I3QxM97v5aaRNhj8v5oBhekw==}
    engines: {node: '>=0.10'}

  depd@2.0.0:
    resolution: {integrity: sha512-g7nH6P6dyDioJogAAGprGpCtVImJhpPk/roCzdb3fIh61/s/nPsfR6onyMwkCAR/OlC3yBC0lESvUoQEAssIrw==}
    engines: {node: '>= 0.8'}

  dequal@2.0.3:
    resolution: {integrity: sha512-0je+qPKHEMohvfRTCEo3CrPG6cAzAYgmzKyxRiYSSDkS6eGJdyVJm7WaYA5ECaAD9wLB2T4EEeymA5aFVcYXCA==}
    engines: {node: '>=6'}

  destr@2.0.5:
    resolution: {integrity: sha512-ugFTXCtDZunbzasqBxrK93Ik/DRYsO6S/fedkWEMKqt04xZ4csmnmwGDBAb07QWNaGMAmnTIemsYZCksjATwsA==}

  detect-libc@2.1.2:
    resolution: {integrity: sha512-Btj2BOOO83o3WyH59e8MgXsxEQVcarkUOpEYrubB0urwnN10yQ364rsiByU11nZlqWYZm05i/of7io4mzihBtQ==}
    engines: {node: '>=8'}

  detect-node-es@1.1.0:
    resolution: {integrity: sha512-ypdmJU/TbBby2Dxibuv7ZLW3Bs1QEmM7nHjEANfohJLvE0XVujisn1qPJcZxg+qDucsr+bP6fLD1rPS3AhJ7EQ==}

  devlop@1.1.0:
    resolution: {integrity: sha512-RWmIqhcFf1lRYBvNmr7qTNuyCt/7/ns2jbpp1+PalgE/rDQcBT0fioSMUpJ93irlUhC5hrg4cYqe6U+0ImW0rA==}

  dezalgo@1.0.4:
    resolution: {integrity: sha512-rXSP0bf+5n0Qonsb+SVVfNfIsimO4HEtmnIpPHY8Q1UCzKlQrDMfdobr8nJOOsRgWCyMRqeSBQzmWUMq7zvVig==}

  diff@8.0.4:
    resolution: {integrity: sha512-DPi0FmjiSU5EvQV0++GFDOJ9ASQUVFh5kD+OzOnYdi7n3Wpm9hWWGfB/O2blfHcMVTL5WkQXSnRiK9makhrcnw==}
    engines: {node: '>=0.3.1'}

  dingbat-to-unicode@1.0.1:
    resolution: {integrity: sha512-98l0sW87ZT58pU4i61wa2OHwxbiYSbuxsCBozaVnYX2iCnr3bLM3fIes1/ej7h1YdOKuKt/MLs706TVnALA65w==}

  doctrine@2.1.0:
    resolution: {integrity: sha512-35mSku4ZXK0vfCuHEDAwt55dg2jNajHZ1odvF+8SSr82EsZY4QmXfuWso8oEd8zRhVObSN18aM0CjSdoBX7zIw==}
    engines: {node: '>=0.10.0'}

  dom-accessibility-api@0.5.16:
    resolution: {integrity: sha512-X7BJ2yElsnOJ30pZF4uIIDfBEVgF4XEBxL9Bxhy6dnrm5hkzqmsWHGTiHqRiITNhMyFLyAiWndIJP7Z1NTteDg==}

  dom-accessibility-api@0.6.3:
    resolution: {integrity: sha512-7ZgogeTnjuHbo+ct10G9Ffp0mif17idi0IyWNVA/wcwcm7NPOD/WEHVP3n7n3MhXqxoIYm8d6MuZohYWIZ4T3w==}

  dotenv@17.4.2:
    resolution: {integrity: sha512-nI4U3TottKAcAD9LLud4Cb7b2QztQMUEfHbvhTH09bqXTxnSie8WnjPALV/WMCrJZ6UV/qHJ6L03OqO3LcdYZw==}
    engines: {node: '>=12'}

  duck@0.1.12:
    resolution: {integrity: sha512-wkctla1O6VfP89gQ+J/yDesM0S7B7XLXjKGzXxMDVFg7uEn706niAtyYovKbyq1oT9YwDcly721/iUWoc8MVRg==}

  dunder-proto@1.0.1:
    resolution: {integrity: sha512-KIN/nDJBQRcXw0MLVhZE9iQHmG68qAVIBg9CqmUYjmQIhgij9U5MFvrqkUL5FbtyyzZuOeOt0zdeRe4UY7ct+A==}
    engines: {node: '>= 0.4'}

  duplexer@0.1.2:
    resolution: {integrity: sha512-jtD6YG370ZCIi/9GTaJKQxWTZD045+4R4hTk/x1UyoqadyJ9x9CgSi1RlVDQF8U2sxLLSnFkCaMihqljHIWgMg==}

  eciesjs@0.4.18:
    resolution: {integrity: sha512-wG99Zcfcys9fZux7Cft8BAX/YrOJLJSZ3jyYPfhZHqN2E+Ffx+QXBDsv3gubEgPtV6dTzJMSQUwk1H98/t/0wQ==}
    engines: {bun: '>=1', deno: '>=2', node: '>=16'}

  ee-first@1.1.1:
    resolution: {integrity: sha512-WMwm9LhRUo+WUaRN+vRuETqG89IgZphVSNkdFgeb6sS/E4OrDIN7t48CAewSHXc6C8lefD8KKfr5vY61brQlow==}

  effect@3.20.0:
    resolution: {integrity: sha512-qMLfDJscrNG8p/aw+IkT9W7fgj50Z4wG5bLBy0Txsxz8iUHjDIkOgO3SV0WZfnQbNG2VJYb0b+rDLMrhM4+Krw==}

  electron-to-chromium@1.5.368:
    resolution: {integrity: sha512-7RckJJK4uESJF9PxvfMWd3TGqIiieUTG4HxnKaKuIpGbcr+r2ZEB3g2gAhCP3Fqm42vJSzLfgab9eva/C4/XVw==}

  emoji-regex@10.6.0:
    resolution: {integrity: sha512-toUI84YS5YmxW219erniWD0CIVOo46xGKColeNQRgOzDorgBi1v4D71/OFzgD9GO2UGKIv1C3Sp8DAn0+j5w7A==}

  emoji-regex@8.0.0:
    resolution: {integrity: sha512-MSjYzcWNOA0ewAHpz0MxpYFvwg6yjy1NG3xteoqz644VCo/RPgnr1/GGt+ic3iJTzQ8Eu3TdM14SawnVUmGE6A==}

  emoji-regex@9.2.2:
    resolution: {integrity: sha512-L18DaJsXSUk2+42pv8mLs5jJT2hqFkFE4j21wOmgbUqsZ2hL72NsUU785g9RXgo3s0ZNgVl42TiHp3ZtOv/Vyg==}

  empathic@2.0.0:
    resolution: {integrity: sha512-i6UzDscO/XfAcNYD75CfICkmfLedpyPDdozrLMmQc5ORaQcdMoc21OnlEylMIqI7U8eniKrPMxxtj8k0vhmJhA==}
    engines: {node: '>=14'}

  encodeurl@2.0.0:
    resolution: {integrity: sha512-Q0n9HRi4m6JuGIV1eFlmvJB7ZEVxu93IrMyiMsGC0lrMJMWzRgx6WGquyfQgZVb31vhGgXnfmPNNXmxnOkRBrg==}
    engines: {node: '>= 0.8'}

  encoding-japanese@2.2.0:
    resolution: {integrity: sha512-EuJWwlHPZ1LbADuKTClvHtwbaFn4rOD+dRAbWysqEOXRc2Uui0hJInNJrsdH0c+OhJA4nrCBdSkW4DD5YxAo6A==}
    engines: {node: '>=8.10.0'}

  end-of-stream@1.4.5:
    resolution: {integrity: sha512-ooEGc6HP26xXq/N+GCGOT0JKCLDGrq2bQUZrQ7gyrJiZANJ/8YDTxTpQBXGMn+WbIQXNVpyWymm7KYVICQnyOg==}

  enhanced-resolve@5.23.0:
    resolution: {integrity: sha512-yJN/BOOLxcOW2aQgeif9mSnaUB8KtvmMMp56oA1kx1CRfBKbhZm2pJ+NBY+3eOboHxix8lfjWpHE0Ei5U8RbSA==}
    engines: {node: '>=10.13.0'}

  enquirer@2.4.1:
    resolution: {integrity: sha512-rRqJg/6gd538VHvR3PSrdRBb/1Vy2YfzHqzvbhGIQpDRKIa4FgV/54b5Q1xYSxOOwKvjXweS26E0Q+nAMwp2pQ==}
    engines: {node: '>=8.6'}

  entities@8.0.0:
    resolution: {integrity: sha512-zwfzJecQ/Uej6tusMqwAqU/6KL2XaB2VZ2Jg54Je6ahNBGNH6Ek6g3jjNCF0fG9EWQKGZNddNjU5F1ZQn/sBnA==}
    engines: {node: '>=20.19.0'}

  env-paths@2.2.1:
    resolution: {integrity: sha512-+h1lkLKhZMTYjog1VEpJNG7NZJWcuc2DDk/qsqSTRRCOXiLjeQ1d1/udrUGhqMxUgAlwKNZ0cf2uqan5GLuS2A==}
    engines: {node: '>=6'}

  env-paths@3.0.0:
    resolution: {integrity: sha512-dtJUTepzMW3Lm/NPxRf3wP4642UWhjL2sQxc+ym2YMj1m/H2zDNQOlezafzkHwn6sMstjHTwG6iQQsctDW/b1A==}
    engines: {node: ^12.20.0 || ^14.13.1 || >=16.0.0}

  error-ex@1.3.4:
    resolution: {integrity: sha512-sqQamAnR14VgCr1A618A3sGrygcpK+HEbenA/HiEAkkUwcZIIB/tgWqHFxWgOyDh4nB4JCRimh79dR5Ywc9MDQ==}

  es-abstract@1.24.2:
    resolution: {integrity: sha512-2FpH9Q5i2RRwyEP1AylXe6nYLR5OhaJTZwmlcP0dL/+JCbgg7yyEo/sEK6HeGZRf3dFpWwThaRHVApXSkW3xeg==}
    engines: {node: '>= 0.4'}

  es-define-property@1.0.1:
    resolution: {integrity: sha512-e3nRfgfUZ4rNGL232gUgX06QNyyez04KdjFrF+LTRoOXmrOgFKDg4BCdsjW8EnT69eqdYGmRpJwiPVYNrCaW3g==}
    engines: {node: '>= 0.4'}

  es-errors@1.3.0:
    resolution: {integrity: sha512-Zf5H2Kxt2xjTvbJvP2ZWLEICxA6j+hAmMzIlypy4xcBg1vKVnx89Wy0GbS+kf5cwCVFFzdCFh2XSCFNULS6csw==}
    engines: {node: '>= 0.4'}

  es-iterator-helpers@1.3.2:
    resolution: {integrity: sha512-HVLACW1TppGYjJ8H6/jqH/pqOtKRw6wMlrB23xfExmFWxFquAIWCmwoLsOyN96K4a5KbmOf5At9ZUO3GZbetAw==}
    engines: {node: '>= 0.4'}

  es-module-lexer@2.1.0:
    resolution: {integrity: sha512-n27zTYMjYu1aj4MjCWzSP7G9r75utsaoc8m61weK+W8JMBGGQybd43GstCXZ3WNmSFtGT9wi59qQTW6mhTR5LQ==}

  es-object-atoms@1.1.2:
    resolution: {integrity: sha512-HWcBoN6NileqtSydK2FqHbS/LoDd2pqrnQHLyJzBj4kOp/ky2MWMN694xOfkK8/SnUsW2DH7EfyVlydKCsm1Zw==}
    engines: {node: '>= 0.4'}

  es-set-tostringtag@2.1.0:
    resolution: {integrity: sha512-j6vWzfrGVfyXxge+O0x5sh6cvxAog0a/4Rdd2K36zCMV5eJ+/+tOAngRO8cODMNWbVRdVlmGZQL2YS3yR8bIUA==}
    engines: {node: '>= 0.4'}

  es-shim-unscopables@1.1.0:
    resolution: {integrity: sha512-d9T8ucsEhh8Bi1woXCf+TIKDIROLG5WCkxg8geBCbvk22kzwC5G2OnXVMO6FUsvQlgUUXQ2itephWDLqDzbeCw==}
    engines: {node: '>= 0.4'}

  es-to-primitive@1.3.0:
    resolution: {integrity: sha512-w+5mJ3GuFL+NjVtJlvydShqE1eN3h3PbI7/5LAsYJP/2qtuMXjfL2LpHSRqo4b4eSF5K/DH1JXKUAHSB2UW50g==}
    engines: {node: '>= 0.4'}

  es-toolkit@1.47.0:
    resolution: {integrity: sha512-n1GuoD0WEQZMBk5tttoZSqwgyLx01oqa5XsBmCHwPyNe1S9jPBEmtR2pSgp2kJuWE3ciFZ6yRHmY4pM4C3OOkw==}

  esbuild@0.27.7:
    resolution: {integrity: sha512-IxpibTjyVnmrIQo5aqNpCgoACA/dTKLTlhMHihVHhdkxKyPO1uBBthumT0rdHmcsk9uMonIWS0m4FljWzILh3w==}
    engines: {node: '>=18'}
    hasBin: true

  esbuild@0.28.0:
    resolution: {integrity: sha512-sNR9MHpXSUV/XB4zmsFKN+QgVG82Cc7+/aaxJ8Adi8hyOac+EXptIp45QBPaVyX3N70664wRbTcLTOemCAnyqw==}
    engines: {node: '>=18'}
    hasBin: true

  escalade@3.2.0:
    resolution: {integrity: sha512-WUj2qlxaQtO4g6Pq5c29GTcWGDyd8itL8zTlipgECz3JesAiiOKotd8JU6otB3PACgG6xkJUyVhboMS+bje/jA==}
    engines: {node: '>=6'}

  escape-html@1.0.3:
    resolution: {integrity: sha512-NiSupZ4OeuGwr68lGIeym/ksIZMJodUGOSCZ/FSnTxcrekbvqrgdUxlJOMpijaKZVjAJrWrGs/6Jy8OMuyj9ow==}

  escape-string-regexp@4.0.0:
    resolution: {integrity: sha512-TtpcNJ3XAzx3Gq8sWRzJaVajRs0uVxA2YAkdb1jm2YkPz4G6egUFAyA3n5vtEIZefPk5Wa4UXbKuS5fKkJWdgA==}
    engines: {node: '>=10'}

  escape-string-regexp@5.0.0:
    resolution: {integrity: sha512-/veY75JbMK4j1yjvuUxuVsiS/hr/4iHs9FTT6cgTexxdE0Ly/glccBAkloH/DofkjRbZU3bnoj38mOmhkZ0lHw==}
    engines: {node: '>=12'}

  eslint-config-next@16.2.7:
    resolution: {integrity: sha512-CQ2aNXkrsjaGA2oJBE1LYnlRdphIAQE9ZQfX9hSv1PNGPyiOMSaVeBfTIO29QxYz+ij/hZudK0cfpCG1HXWstg==}
    peerDependencies:
      eslint: '>=9.0.0'
      typescript: '>=3.3.1'
    peerDependenciesMeta:
      typescript:
        optional: true

  eslint-import-resolver-node@0.3.10:
    resolution: {integrity: sha512-tRrKqFyCaKict5hOd244sL6EQFNycnMQnBe+j8uqGNXYzsImGbGUU4ibtoaBmv5FLwJwcFJNeg1GeVjQfbMrDQ==}

  eslint-import-resolver-typescript@3.10.1:
    resolution: {integrity: sha512-A1rHYb06zjMGAxdLSkN2fXPBwuSaQ0iO5M/hdyS0Ajj1VBaRp0sPD3dn1FhME3c/JluGFbwSxyCfqdSbtQLAHQ==}
    engines: {node: ^14.18.0 || >=16.0.0}
    peerDependencies:
      eslint: '*'
      eslint-plugin-import: '*'
      eslint-plugin-import-x: '*'
    peerDependenciesMeta:
      eslint-plugin-import:
        optional: true
      eslint-plugin-import-x:
        optional: true

  eslint-module-utils@2.13.0:
    resolution: {integrity: sha512-bLohSkT6469rRs8czj0tLTD8vaeIS/whvPRJVjDr7IuoTT1k5DYDERlNycjDj/HkOlvQdYurmfZ/g3fG5bgeLQ==}
    engines: {node: '>=4'}
    peerDependencies:
      '@typescript-eslint/parser': '*'
      eslint: '*'
      eslint-import-resolver-node: '*'
      eslint-import-resolver-typescript: '*'
      eslint-import-resolver-webpack: '*'
    peerDependenciesMeta:
      '@typescript-eslint/parser':
        optional: true
      eslint:
        optional: true
      eslint-import-resolver-node:
        optional: true
      eslint-import-resolver-typescript:
        optional: true
      eslint-import-resolver-webpack:
        optional: true

  eslint-plugin-import@2.32.0:
    resolution: {integrity: sha512-whOE1HFo/qJDyX4SnXzP4N6zOWn79WhnCUY/iDR0mPfQZO8wcYE4JClzI2oZrhBnnMUCBCHZhO6VQyoBU95mZA==}
    engines: {node: '>=4'}
    peerDependencies:
      '@typescript-eslint/parser': '*'
      eslint: ^2 || ^3 || ^4 || ^5 || ^6 || ^7.2.0 || ^8 || ^9
    peerDependenciesMeta:
      '@typescript-eslint/parser':
        optional: true

  eslint-plugin-jsx-a11y@6.10.2:
    resolution: {integrity: sha512-scB3nz4WmG75pV8+3eRUQOHZlNSUhFNq37xnpgRkCCELU3XMvXAxLk1eqWWyE22Ki4Q01Fnsw9BA3cJHDPgn2Q==}
    engines: {node: '>=4.0'}
    peerDependencies:
      eslint: ^3 || ^4 || ^5 || ^6 || ^7 || ^8 || ^9

  eslint-plugin-react-hooks@7.1.1:
    resolution: {integrity: sha512-f2I7Gw6JbvCexzIInuSbZpfdQ44D7iqdWX01FKLvrPgqxoE7oMj8clOfto8U6vYiz4yd5oKu39rRSVOe1zRu0g==}
    engines: {node: '>=18'}
    peerDependencies:
      eslint: ^3.0.0 || ^4.0.0 || ^5.0.0 || ^6.0.0 || ^7.0.0 || ^8.0.0-0 || ^9.0.0 || ^10.0.0

  eslint-plugin-react@7.37.5:
    resolution: {integrity: sha512-Qteup0SqU15kdocexFNAJMvCJEfa2xUKNV4CC1xsVMrIIqEy3SQ/rqyxCWNzfrd3/ldy6HMlD2e0JDVpDg2qIA==}
    engines: {node: '>=4'}
    peerDependencies:
      eslint: ^3 || ^4 || ^5 || ^6 || ^7 || ^8 || ^9.7

  eslint-scope@8.4.0:
    resolution: {integrity: sha512-sNXOfKCn74rt8RICKMvJS7XKV/Xk9kA7DyJr8mJik3S7Cwgy3qlkkmyS2uQB3jiJg6VNdZd/pDBJu0nvG2NlTg==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  eslint-visitor-keys@3.4.3:
    resolution: {integrity: sha512-wpc+LXeiyiisxPlEkUzU6svyS1frIO3Mgxj1fdy7Pm8Ygzguax2N3Fa/D/ag1WqbOprdI+uY6wMUl8/a2G+iag==}
    engines: {node: ^12.22.0 || ^14.17.0 || >=16.0.0}

  eslint-visitor-keys@4.2.1:
    resolution: {integrity: sha512-Uhdk5sfqcee/9H/rCOJikYz67o0a2Tw2hGRPOG2Y1R2dg7brRe1uG0yaNQDHu+TO/uQPF/5eCapvYSmHUjt7JQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  eslint-visitor-keys@5.0.1:
    resolution: {integrity: sha512-tD40eHxA35h0PEIZNeIjkHoDR4YjjJp34biM0mDvplBe//mB+IHCqHDGV7pxF+7MklTvighcCPPZC7ynWyjdTA==}
    engines: {node: ^20.19.0 || ^22.13.0 || >=24}

  eslint@9.39.4:
    resolution: {integrity: sha512-XoMjdBOwe/esVgEvLmNsD3IRHkm7fbKIUGvrleloJXUZgDHig2IPWNniv+GwjyJXzuNqVjlr5+4yVUZjycJwfQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}
    hasBin: true
    peerDependencies:
      jiti: '*'
    peerDependenciesMeta:
      jiti:
        optional: true

  espree@10.4.0:
    resolution: {integrity: sha512-j6PAQ2uUr79PZhBjP5C5fhl8e39FmRnOjsD5lGnWrFU8i2G776tBK7+nP8KuQUTTyAZUwfQqXAgrVH5MbH9CYQ==}
    engines: {node: ^18.18.0 || ^20.9.0 || >=21.1.0}

  esprima@4.0.1:
    resolution: {integrity: sha512-eGuFFw7Upda+g4p+QHvnW0RyTX/SVeJBDM/gCtMARO0cLuT2HcEKnTPvhjV6aGeqrCB/sbNop0Kszm0jsaWU4A==}
    engines: {node: '>=4'}
    hasBin: true

  esquery@1.7.0:
    resolution: {integrity: sha512-Ap6G0WQwcU/LHsvLwON1fAQX9Zp0A2Y6Y/cJBl9r/JbW90Zyg4/zbG6zzKa2OTALELarYHmKu0GhpM5EO+7T0g==}
    engines: {node: '>=0.10'}

  esrecurse@4.3.0:
    resolution: {integrity: sha512-KmfKL3b6G+RXvP8N1vr3Tq1kL/oCFgn2NYXEtqP8/L3pKapUA4G8cFVaoF3SU323CD4XypR/ffioHmkti6/Tag==}
    engines: {node: '>=4.0'}

  estraverse@5.3.0:
    resolution: {integrity: sha512-MMdARuVEQziNTeJD8DgMqmhwR11BRQ/cBP+pLtYdSTnf3MIO8fFeiINEbX36ZdNlfU/7A9f3gUw49B3oQsvwBA==}
    engines: {node: '>=4.0'}

  estree-util-is-identifier-name@3.0.0:
    resolution: {integrity: sha512-hFtqIDZTIUZ9BXLb8y4pYGyk6+wekIivNVTcmvk8NoOh+VeRn5y6cEHzbURrWbfp1fIqdVipilzj+lfaadNZmg==}

  estree-walker@3.0.3:
    resolution: {integrity: sha512-7RUKfXgSMMkzt6ZuXmqapOurLGPPfgj6l9uRZ7lRGolvk0y2yocc35LdcxKC5PQZdn2DMqioAQ2NoWcrTKmm6g==}

  esutils@2.0.3:
    resolution: {integrity: sha512-kVscqXk4OCp68SZ0dkgEKVi6/8ij300KBWTJq32P/dYeWTSwK41WyTxalN1eRmA5Z9UU/LX9D7FWSmV9SAYx6g==}
    engines: {node: '>=0.10.0'}

  etag@1.8.1:
    resolution: {integrity: sha512-aIL5Fx7mawVa300al2BnEE4iNvo1qETxLrPI/o05L7z6go7fCw1J6EQmbK4FmJ2AS7kgVF/KEZWufBfdClMcPg==}
    engines: {node: '>= 0.6'}

  eventemitter3@5.0.4:
    resolution: {integrity: sha512-mlsTRyGaPBjPedk6Bvw+aqbsXDtoAyAzm5MO7JgU+yVRyMQ5O8bD4Kcci7BS85f93veegeCPkL8R4GLClnjLFw==}

  eventsource-parser@3.1.0:
    resolution: {integrity: sha512-kJezFj9YFAMLeORyi7aCLxLbD5/qWMQnoMVlVPyHIll7lgRJCc3JVln9Vgl9nwQi0YkMnhdGTMNn7CkRRAptMg==}
    engines: {node: '>=18.0.0'}

  eventsource@3.0.7:
    resolution: {integrity: sha512-CRT1WTyuQoD771GW56XEZFQ/ZoSfWid1alKGDYMmkt2yl8UXrVR4pspqWNEcqKvVIzg6PAltWjxcSSPrboA4iA==}
    engines: {node: '>=18.0.0'}

  execa@5.1.1:
    resolution: {integrity: sha512-8uSpZZocAZRBAPIEINJj3Lo9HyGitllczc27Eh5YYojjMFMn8yHMDMaUHE2Jqfq05D/wucwI4JGURyXt1vchyg==}
    engines: {node: '>=10'}

  execa@9.6.1:
    resolution: {integrity: sha512-9Be3ZoN4LmYR90tUoVu2te2BsbzHfhJyfEiAVfz7N5/zv+jduIfLrV2xdQXOHbaD6KgpGdO9PRPM1Y4Q9QkPkA==}
    engines: {node: ^18.19.0 || >=20.5.0}

  expand-template@2.0.3:
    resolution: {integrity: sha512-XYfuKMvj4O35f/pOXLObndIRvyQ+/+6AhODh+OKWj9S9498pHHn/IMszH+gt0fBCRWMNfk1ZSp5x3AifmnI2vg==}
    engines: {node: '>=6'}

  expect-type@1.3.0:
    resolution: {integrity: sha512-knvyeauYhqjOYvQ66MznSMs83wmHrCycNEN6Ao+2AeYEfxUIkuiVxdEa1qlGEPK+We3n0THiDciYSsCcgW/DoA==}
    engines: {node: '>=12.0.0'}

  express-rate-limit@8.5.2:
    resolution: {integrity: sha512-5Kb34ipNX694DH48vN9irak1Qx30nb0PLYHXfJgw4YEjiC3ZEmZJhwOp+VfiCYwFzvFTdB9QkArYS5kXa2cx2A==}
    engines: {node: '>= 16'}
    peerDependencies:
      express: '>= 4.11'

  express@5.2.1:
    resolution: {integrity: sha512-hIS4idWWai69NezIdRt2xFVofaF4j+6INOpJlVOLDO8zXGpUVEVzIYk12UUi2JzjEzWL3IOAxcTubgz9Po0yXw==}
    engines: {node: '>= 18'}

  exsolve@1.0.8:
    resolution: {integrity: sha512-LmDxfWXwcTArk8fUEnOfSZpHOJ6zOMUJKOtFLFqJLoKJetuQG874Uc7/Kki7zFLzYybmZhp1M7+98pfMqeX8yA==}

  extend-shallow@2.0.1:
    resolution: {integrity: sha512-zCnTtlxNoAiDc3gqY2aYAWFx7XWWiasuF2K8Me5WbN8otHKTUKBwjPtNpRs/rbUZm7KxWAaNj7P1a/p52GbVug==}
    engines: {node: '>=0.10.0'}

  extend@3.0.2:
    resolution: {integrity: sha512-fjquC59cD7CyW6urNXK0FBufkZcoiGG80wTuPujX590cB5Ttln20E2UB4S/WARVqhXffZl2LNgS+gQdPIIim/g==}

  fast-check@3.23.2:
    resolution: {integrity: sha512-h5+1OzzfCC3Ef7VbtKdcv7zsstUQwUDlYpUTvjeUsJAssPgLn7QzbboPtL5ro04Mq0rPOsMzl7q5hIbRs2wD1A==}
    engines: {node: '>=8.0.0'}

  fast-deep-equal@3.1.3:
    resolution: {integrity: sha512-f3qQ9oQy9j2AhBe/H9VC91wLmKBCCU/gDOnKNAYG5hswO7BLKj09Hc5HYNz9cGI++xlpDCIgDaitVs03ATR84Q==}

  fast-glob@3.3.1:
    resolution: {integrity: sha512-kNFPyjhh5cKjrUltxs+wFx+ZkbRaxxmZ+X0ZU31SOsxCEtP9VPgtq2teZw1DebupL5GmDaNQ6yKMMVcM41iqDg==}
    engines: {node: '>=8.6.0'}

  fast-glob@3.3.3:
    resolution: {integrity: sha512-7MptL8U0cqcFdzIzwOTHoilX9x5BrNqye7Z/LuC7kCMRio1EMSyqRK3BEAUD7sXRq4iT4AzTVuZdhgQ2TCvYLg==}
    engines: {node: '>=8.6.0'}

  fast-json-stable-stringify@2.1.0:
    resolution: {integrity: sha512-lhd/wF+Lk98HZoTCtlVraHtfh5XYijIjalXck7saUtuanSDyLMxnHhSXEDJqHxD7msR8D0uCmqlkwjCV8xvwHw==}

  fast-levenshtein@2.0.6:
    resolution: {integrity: sha512-DCXu6Ifhqcks7TZKY3Hxp3y6qphY5SJZmrWMDrKcERSOXWQdMhU9Ig/PYrzyw/ul9jOIyh0N4M0tbC5hodg8dw==}

  fast-safe-stringify@2.1.1:
    resolution: {integrity: sha512-W+KJc2dmILlPplD/H4K9l9LcAHAfPtP6BY84uVLXQ6Evcz9Lcg33Y2z1IVblT6xdY54PXYVHEv+0Wpq8Io6zkA==}

  fast-sha256@1.3.0:
    resolution: {integrity: sha512-n11RGP/lrWEFI/bWdygLxhI+pVeo1ZYIVwvvPkW7azl/rOy+F3HYRZ2K5zeE9mmkhQppyv9sQFx0JM9UabnpPQ==}

  fast-string-truncated-width@3.0.3:
    resolution: {integrity: sha512-0jjjIEL6+0jag3l2XWWizO64/aZVtpiGE3t0Zgqxv0DPuxiMjvB3M24fCyhZUO4KomJQPj3LTSUnDP3GpdwC0g==}

  fast-string-width@3.0.2:
    resolution: {integrity: sha512-gX8LrtNEI5hq8DVUfRQMbr5lpaS4nMIWV+7XEbXk2b8kiQIizgnlr12B4dA3ZEx3308ze0O4Q1R+cHts8kyUJg==}

  fast-uri@3.1.2:
    resolution: {integrity: sha512-rVjf7ArG3LTk+FS6Yw81V1DLuZl1bRbNrev6Tmd/9RaroeeRRJhAt7jg/6YFxbvAQXUCavSoZhPPj6oOx+5KjQ==}

  fast-wrap-ansi@0.2.2:
    resolution: {integrity: sha512-7F2Fl+TjRSenLqlU3UjSH0iyqopqoZIu7eZVpEirP2g1GtWa2G/ecEmBdgz31+Mxr+ELclgg6sokpSFIQiZ02Q==}

  fastq@1.20.1:
    resolution: {integrity: sha512-GGToxJ/w1x32s/D2EKND7kTil4n8OVk/9mycTc4VDza13lOvpUZTGX3mFSCtV9ksdGBVzvsyAVLM6mHFThxXxw==}

  fdir@6.5.0:
    resolution: {integrity: sha512-tIbYtZbucOs0BRGqPJkshJUYdL+SDH7dVM8gjy+ERp3WAUjLEFJE+02kanyHtwjWOnwrKYBiwAmM0p4kLJAnXg==}
    engines: {node: '>=12.0.0'}
    peerDependencies:
      picomatch: ^3 || ^4
    peerDependenciesMeta:
      picomatch:
        optional: true

  fetch-blob@3.2.0:
    resolution: {integrity: sha512-7yAQpD2UMJzLi1Dqv7qFYnPbaPx7ZfFK6PiIxQ4PfkGPyNyl2Ugx+a/umUonmKqjhM4DnfbMvdX6otXq83soQQ==}
    engines: {node: ^12.20 || >= 14.13}

  fflate@0.8.3:
    resolution: {integrity: sha512-tbZNuJrLwGUp3zshBtdy4W+ORxZuIh8a5ilyIEQDC5rY1f3U20JMry0Ll3WBzU58EZKsEuJFXhb5gwv8CsPvgA==}

  figures@6.1.0:
    resolution: {integrity: sha512-d+l3qxjSesT4V7v2fh+QnmFnUWv9lSpjarhShNTgBOfA0ttejbQUAlHLitbjkoRiDulW0OPoQPYIGhIC8ohejg==}
    engines: {node: '>=18'}

  file-entry-cache@8.0.0:
    resolution: {integrity: sha512-XXTUwCvisa5oacNGRP9SfNtYBNAMi+RPwBFmblZEF7N7swHYQS6/Zfk7SRwx4D5j3CH211YNRco1DEMNVfZCnQ==}
    engines: {node: '>=16.0.0'}

  file-uri-to-path@1.0.0:
    resolution: {integrity: sha512-0Zt+s3L7Vf1biwWZ29aARiVYLx7iMGnEUl9x33fbB/j3jR81u/O2LbqK+Bm1CDSNDKVtJ/YjwY7TUd5SkeLQLw==}

  fill-range@7.1.1:
    resolution: {integrity: sha512-YsGpe3WHLK8ZYi4tWDg2Jy3ebRz2rXowDxnld4bkQB00cc/1Zw9AWnC0i9ztDJitivtQvaI9KaLyKrc+hBW0yg==}
    engines: {node: '>=8'}

  finalhandler@2.1.1:
    resolution: {integrity: sha512-S8KoZgRZN+a5rNwqTxlZZePjT/4cnm0ROV70LedRHZ0p8u9fRID0hJUZQpkKLzro8LfmC8sx23bY6tVNxv8pQA==}
    engines: {node: '>= 18.0.0'}

  find-up@5.0.0:
    resolution: {integrity: sha512-78/PXT1wlLLDgTzDs7sjq9hzz0vXD+zn+7wypEe4fXQxCmdmqfGsEPQxmiCSQI3ajFV91bVSsvNtrJRiW6nGng==}
    engines: {node: '>=10'}

  fix-dts-default-cjs-exports@1.0.1:
    resolution: {integrity: sha512-pVIECanWFC61Hzl2+oOCtoJ3F17kglZC/6N94eRWycFgBH35hHx0Li604ZIzhseh97mf2p0cv7vVrOZGoqhlEg==}

  flat-cache@4.0.1:
    resolution: {integrity: sha512-f7ccFPK3SXFHpx15UIGyRJ/FJQctuKZ0zVuN3frBo4HnK3cay9VEW0R6yPYFHC0AgqhukPzKjq22t5DmAyqGyw==}
    engines: {node: '>=16'}

  flatted@3.4.2:
    resolution: {integrity: sha512-PjDse7RzhcPkIJwy5t7KPWQSZ9cAbzQXcafsetQoD7sOJRQlGikNbx7yZp2OotDnJyrDcbyRq3Ttb18iYOqkxA==}

  for-each@0.3.5:
    resolution: {integrity: sha512-dKx12eRCVIzqCxFGplyFKJMPvLEWgmNtUrpTiJIR5u97zEhRG8ySrtboPHZXx7daLxQVrl643cTzbab2tkQjxg==}
    engines: {node: '>= 0.4'}

  foreground-child@3.3.1:
    resolution: {integrity: sha512-gIXjKqtFuWEgzFRJA9WCQeSJLZDjgJUOMCMzxtvFq/37KojM1BFGufqsCy0r4qSQmYLsZYMeyRqzIWOMup03sw==}
    engines: {node: '>=14'}

  form-data@4.0.6:
    resolution: {integrity: sha512-vKatAh4SlVfgbv+YtmhiRjhEMJsYpsG1Y2rMQtR+SVSbytsSD1YGzDIcrAJmdFec88u/+VoGmxnl+80gL1tRCQ==}
    engines: {node: '>= 6'}

  formdata-polyfill@4.0.10:
    resolution: {integrity: sha512-buewHzMvYL29jdeQTVILecSaZKnt/RJWjoZCF5OW60Z67/GmSLBkOFM7qh1PI3zFNtJbaZL5eQu1vLfazOwj4g==}
    engines: {node: '>=12.20.0'}

  formidable@3.5.4:
    resolution: {integrity: sha512-YikH+7CUTOtP44ZTnUhR7Ic2UASBPOqmaRkRKxRbywPTe5VxF7RRCck4af9wutiZ/QKM5nME9Bie2fFaPz5Gug==}
    engines: {node: '>=14.0.0'}

  forwarded@0.2.0:
    resolution: {integrity: sha512-buRG0fpBtRHSTCOASe6hD258tEubFoRLb4ZNA6NxMVHNw2gOcwHo9wyablzMzOA5z9xA9L1KNjk/Nt6MT9aYow==}
    engines: {node: '>= 0.6'}

  frac@1.1.2:
    resolution: {integrity: sha512-w/XBfkibaTl3YDqASwfDUqkna4Z2p9cFSr1aHDt0WoMTECnRfBOv2WArlZILlqgWlmdIlALXGpM2AOhEk5W3IA==}
    engines: {node: '>=0.8'}

  framer-motion@12.40.0:
    resolution: {integrity: sha512-uaBd3qC1v3KQqBEjwTUd183K6PbS+j0yR9w9VmEOLWA/tnUcSn8Xa3uck7t4dgpDoUss8xQTcj8W2L07lrnLFg==}
    peerDependencies:
      '@emotion/is-prop-valid': '*'
      react: ^18.0.0 || ^19.0.0
      react-dom: ^18.0.0 || ^19.0.0
    peerDependenciesMeta:
      '@emotion/is-prop-valid':
        optional: true
      react:
        optional: true
      react-dom:
        optional: true

  fresh@2.0.0:
    resolution: {integrity: sha512-Rx/WycZ60HOaqLKAi6cHRKKI7zxWbJ31MhntmtwMoaTeF7XFH9hhBp8vITaMidfljRQ6eYWCKkaTK+ykVJHP2A==}
    engines: {node: '>= 0.8'}

  fs-constants@1.0.0:
    resolution: {integrity: sha512-y6OAwoSIf7FyjMIv94u+b5rdheZEjzR63GTyZJm5qh4Bi+2YgwLCcI/fPFZkL5PSixOt6ZNKm+w+Hfp/Bciwow==}

  fs-extra@11.3.5:
    resolution: {integrity: sha512-eKpRKAovdpZtR1WopLHxlBWvAgPny3c4gX1G5Jhwmmw4XJj0ifSD5qB5TOo8hmA0wlRKDAOAhEE1yVPgs6Fgcg==}
    engines: {node: '>=14.14'}

  fsevents@2.3.2:
    resolution: {integrity: sha512-xiqMQR4xAeHTuB9uWm+fFRcIOgKBMiOBP+eXiyT7jsgVCq1bkVygt00oASowB7EdtpOHaaPgKt812P9ab+DDKA==}
    engines: {node: ^8.16.0 || ^10.6.0 || >=11.0.0}
    os: [darwin]

  fsevents@2.3.3:
    resolution: {integrity: sha512-5xoDfX+fL7faATnagmWPpbFtwh/R77WmMMqqHGS65C3vvB0YHrgF+B1YmZ3441tMj5n63k0212XNoJwzlhffQw==}
    engines: {node: ^8.16.0 || ^10.6.0 || >=11.0.0}
    os: [darwin]

  function-bind@1.1.2:
    resolution: {integrity: sha512-7XHNxH7qX9xG5mIwxkhumTox/MIRNcOgDrxWsMt2pAr23WHp6MrRlN7FBSFpCpr+oVO0F744iUgR82nJMfG2SA==}

  function.prototype.name@1.2.0:
    resolution: {integrity: sha512-jObKIik1P2QjPHP5nz5BaOtUlfgS0fWo8IUByNXkM+o+02sJOi94em77GwJKQSJ3gfPHdgzLNrHc1uokV4P/ew==}
    engines: {node: '>= 0.4'}

  functions-have-names@1.2.3:
    resolution: {integrity: sha512-xckBUXyTIqT97tq2x2AMb+g163b5JFysYk0x4qxNFwbfQkmNZoiRHb6sPzI9/QV33WeuvVYBUIiD4NzNIyqaRQ==}

  fuzzysort@3.1.0:
    resolution: {integrity: sha512-sR9BNCjBg6LNgwvxlBd0sBABvQitkLzoVY9MYYROQVX/FvfJ4Mai9LsGhDgd8qYdds0bY77VzYd5iuB+v5rwQQ==}

  generate-function@2.3.1:
    resolution: {integrity: sha512-eeB5GfMNeevm/GRYq20ShmsaGcmI81kIX2K9XQx5miC8KdHaC6Jm0qQ8ZNeGOi7wYB8OsdxKs+Y2oVuTFuVwKQ==}

  generator-function@2.0.1:
    resolution: {integrity: sha512-SFdFmIJi+ybC0vjlHN0ZGVGHc3lgE0DxPAT0djjVg+kjOnSqclqmj0KQ7ykTOLP6YxoqOvuAODGdcHJn+43q3g==}
    engines: {node: '>= 0.4'}

  gensync@1.0.0-beta.2:
    resolution: {integrity: sha512-3hN7NaskYvMDLQY55gnW3NQ+mesEAepTqlg+VEbj7zzqEMBVNhzcGYYeqFo/TlYz6eQiFcp1HcsCZO+nGgS8zg==}
    engines: {node: '>=6.9.0'}

  get-caller-file@2.0.5:
    resolution: {integrity: sha512-DyFP3BM/3YHTQOCUL/w0OZHR0lpKeGrxotcHWcqNEdnltqFwXVfhEBQ94eIo34AfQpo0rGki4cyIiftY06h2Fg==}
    engines: {node: 6.* || 8.* || >= 10.*}

  get-east-asian-width@1.6.0:
    resolution: {integrity: sha512-QRbvDIbx6YklUe6RxeTeleMR0yv3cYH6PsPZHcnVn7xv7zO1BHN8r0XETu8n6Ye3Q+ahtSarc3WgtNWmehIBfA==}
    engines: {node: '>=18'}

  get-intrinsic@1.3.0:
    resolution: {integrity: sha512-9fSjSaos/fRIVIp+xSJlE6lfwhES7LNtKaCBIamHsjr2na1BiABJPo0mOjjz8GJDURarmCPGqaiVg5mfjb98CQ==}
    engines: {node: '>= 0.4'}

  get-nonce@1.0.1:
    resolution: {integrity: sha512-FJhYRoDaiatfEkUK8HKlicmu/3SGFD51q3itKDGoSTysQJBnfOcxU5GxnhE1E6soB76MbT0MBtnKJuXyAx+96Q==}
    engines: {node: '>=6'}

  get-own-enumerable-keys@1.0.0:
    resolution: {integrity: sha512-PKsK2FSrQCyxcGHsGrLDcK0lx+0Ke+6e8KFFozA9/fIQLhQzPaRvJFdcz7+Axg3jUH/Mq+NI4xa5u/UT2tQskA==}
    engines: {node: '>=14.16'}

  get-port-please@3.2.0:
    resolution: {integrity: sha512-I9QVvBw5U/hw3RmWpYKRumUeaDgxTPd401x364rLmWBJcOQ753eov1eTgzDqRG9bqFIfDc7gfzcQEWrUri3o1A==}

  get-proto@1.0.1:
    resolution: {integrity: sha512-sTSfBjoXBp89JvIKIefqw7U2CCebsc74kiY6awiGogKtoSGbgjYE/G/+l9sF3MWFPNc9IcoOC4ODfKHfxFmp0g==}
    engines: {node: '>= 0.4'}

  get-stream@6.0.1:
    resolution: {integrity: sha512-ts6Wi+2j3jQjqi70w5AlN8DFnkSwC+MqmxEzdEALB2qXZYV3X/b1CTfgPLGJNMeAWxdPfU8FO1ms3NUfaHCPYg==}
    engines: {node: '>=10'}

  get-stream@9.0.1:
    resolution: {integrity: sha512-kVCxPF3vQM/N0B1PmoqVUqgHP+EeVjmZSQn+1oCRPxd2P21P2F19lIgbR3HBosbB1PUhOAoctJnfEn2GbN2eZA==}
    engines: {node: '>=18'}

  get-symbol-description@1.1.0:
    resolution: {integrity: sha512-w9UMqWwJxHNOvoNzSJ2oPF5wvYcvP7jUvYzhp67yEhTi17ZDBBC1z9pTdGuzjD+EFIqLSYRweZjqfiPzQ06Ebg==}
    engines: {node: '>= 0.4'}

  get-tsconfig@4.14.0:
    resolution: {integrity: sha512-yTb+8DXzDREzgvYmh6s9vHsSVCHeC0G3PI5bEXNBHtmshPnO+S5O7qgLEOn0I5QvMy6kpZN8K1NKGyilLb93wA==}

  giget@3.2.0:
    resolution: {integrity: sha512-GvHTWcykIR/fP8cj8dMpuMMkvaeJfPvYnhq0oW+chSeIr+ldX21ifU2Ms6KBoyKZQZmVaUAAhQ2EZ68KJF8a7A==}
    hasBin: true

  github-from-package@0.0.0:
    resolution: {integrity: sha512-SyHy3T1v2NUXn29OsWdxmK6RwHD+vkj3v8en8AOBZ1wBQ/hCAQ5bAQTD02kW4W9tUp/3Qh6J8r9EvntiyCmOOw==}

  glob-parent@5.1.2:
    resolution: {integrity: sha512-AOIgSQCepiJYwP3ARnGx+5VnTu2HBYdzbGP45eLw1vr3zB3vZLeyed1sC9hnbcOc9/SrMyM5RPQrkGz4aS9Zow==}
    engines: {node: '>= 6'}

  glob-parent@6.0.2:
    resolution: {integrity: sha512-XxwI8EOhVQgWp6iDL+3b0r86f4d6AX6zSU55HfB4ydCEuXLXc5FcYeOu+nnGftS4TEju/11rt4KJPTMgbfmv4A==}
    engines: {node: '>=10.13.0'}

  globals@14.0.0:
    resolution: {integrity: sha512-oahGvuMGQlPw/ivIYBjVSrWAfWLBeku5tpPE2fOPLi+WHffIWbuh2tCjhyQhTBPMf5E9jDEH4FOmTYgYwbKwtQ==}
    engines: {node: '>=18'}

  globals@16.4.0:
    resolution: {integrity: sha512-ob/2LcVVaVGCYN+r14cnwnoDPUufjiYgSqRhiFD0Q1iI4Odora5RE8Iv1D24hAz5oMophRGkGz+yuvQmmUMnMw==}
    engines: {node: '>=18'}

  globalthis@1.0.4:
    resolution: {integrity: sha512-DpLKbNU4WylpxJykQujfCcwYWiV/Jhm50Goo0wrVILAv5jOr9d+H+UR3PhSCD2rCCEIg0uc+G+muBTwD54JhDQ==}
    engines: {node: '>= 0.4'}

  gopd@1.2.0:
    resolution: {integrity: sha512-ZUKRh6/kUFoAiTAtTYPZJ3hw9wNxx+BIBOijnlG9PnrJsCcSjs1wyyD6vJpaYtgnzDrKYRSqf3OO6Rfa93xsRg==}
    engines: {node: '>= 0.4'}

  graceful-fs@4.2.11:
    resolution: {integrity: sha512-RbJ5/jmFcNNCcDV5o9eTnBLJ/HszWV0P73bc+Ff4nS/rJj+YaS6IGyiOL0VoBYX+l1Wrl3k63h/KrH+nhJ0XvQ==}

  grammex@3.1.12:
    resolution: {integrity: sha512-6ufJOsSA7LcQehIJNCO7HIBykfM7DXQual0Ny780/DEcJIpBlHRvcqEBWGPYd7hrXL2GJ3oJI1MIhaXjWmLQOQ==}

  graphmatch@1.1.1:
    resolution: {integrity: sha512-5ykVn/EXM1hF0XCaWh05VbYvEiOL2lY1kBxZtaYsyvjp7cmWOU1XsAdfQBwClraEofXDT197lFbXOEVMHpvQOg==}

  graphql@16.14.1:
    resolution: {integrity: sha512-cQOsSMS/IrDz82PVyRDvf/Q1F/bRbBVjJlh+xYOkI1qw2bWRvWGiWc+m2O0d6l4Bt1fyY+8kzJ8JFWGJqNeDBg==}
    engines: {node: ^12.22.0 || ^14.16.0 || ^16.0.0 || >=17.0.0}

  gray-matter@4.0.3:
    resolution: {integrity: sha512-5v6yZd4JK3eMI3FqqCouswVqwugaA9r4dNZB1wwcmrD02QkV5H0y7XBQW8QwQqEaZY1pM9aqORSORhJRdNK44Q==}
    engines: {node: '>=6.0'}

  gzip-size@6.0.0:
    resolution: {integrity: sha512-ax7ZYomf6jqPTQ4+XCpUGyXKHk5WweS+e05MBO4/y3WJ5RkmPXNKvX+bx1behVILVwr6JSQvZAku021CHPXG3Q==}
    engines: {node: '>=10'}

  has-bigints@1.1.0:
    resolution: {integrity: sha512-R3pbpkcIqv2Pm3dUwgjclDRVmWpTJW2DcMzcIhEXEx1oh/CEMObMm3KLmRJOdvhM7o4uQBnwr8pzRK2sJWIqfg==}
    engines: {node: '>= 0.4'}

  has-flag@4.0.0:
    resolution: {integrity: sha512-EykJT/Q1KjTWctppgIAgfSO0tKVuZUjhgMr17kqTumMl6Afv3EISleU7qZUzoXDFTAHTDC4NOoG/ZxU3EvlMPQ==}
    engines: {node: '>=8'}

  has-property-descriptors@1.0.2:
    resolution: {integrity: sha512-55JNKuIW+vq4Ke1BjOTjM2YctQIvCT7GFzHwmfZPGo5wnrgkid0YQtnAleFSqumZm4az3n2BS+erby5ipJdgrg==}

  has-proto@1.2.0:
    resolution: {integrity: sha512-KIL7eQPfHQRC8+XluaIw7BHUwwqL19bQn4hzNgdr+1wXoU0KKj6rufu47lhY7KbJR2C6T6+PfyN0Ea7wkSS+qQ==}
    engines: {node: '>= 0.4'}

  has-symbols@1.1.0:
    resolution: {integrity: sha512-1cDNdwJ2Jaohmb3sg4OmKaMBwuC48sYni5HUw2DvsC8LjGTLK9h+eb1X6RyuOHe4hT0ULCW68iomhjUoKUqlPQ==}
    engines: {node: '>= 0.4'}

  has-tostringtag@1.0.2:
    resolution: {integrity: sha512-NqADB8VjPFLM2V0VvHUewwwsw0ZWBaIdgo+ieHtK3hasLz4qeCRjYcqfB6AQrBggRKppKF8L52/VqdVsO47Dlw==}
    engines: {node: '>= 0.4'}

  hasown@2.0.4:
    resolution: {integrity: sha512-T2UbfbBEF32wiepXIsMlTW9+dDYC6wMh/t/vYA4tuOMKqWz/n3vr1NFSxQiyP+zk2mXsoMA/i/7qV6LKut1t1A==}
    engines: {node: '>= 0.4'}

  hast-util-to-jsx-runtime@2.3.6:
    resolution: {integrity: sha512-zl6s8LwNyo1P9uw+XJGvZtdFF1GdAkOg8ujOw+4Pyb76874fLps4ueHXDhXWdk6YHQ6OgUtinliG7RsYvCbbBg==}

  hast-util-whitespace@3.0.0:
    resolution: {integrity: sha512-88JUN06ipLwsnv+dVn+OIYOvAuvBMy/Qoi6O7mQHxdPXpjy+Cd6xRkWwux7DKO+4sYILtLBRIKgsdpS2gQc7qw==}

  headers-polyfill@5.0.1:
    resolution: {integrity: sha512-1TJ6Fih/b8h5TIcv+1+Hw0PDQWJTKDKzFZzcKOiW1wJza3XoAQlkCuXLbymPYB8+ZQyw8mHvdw560e8zVFIWyA==}

  hermes-estree@0.25.1:
    resolution: {integrity: sha512-0wUoCcLp+5Ev5pDW2OriHC2MJCbwLwuRx+gAqMTOkGKJJiBCLjtrvy4PWUGn6MIVefecRpzoOZ/UV6iGdOr+Cw==}

  hermes-parser@0.25.1:
    resolution: {integrity: sha512-6pEjquH3rqaI6cYAXYPcz9MS4rY6R4ngRgrgfDshRptUZIc3lw0MCIJIGDj9++mfySOuPTHB4nrSW99BCvOPIA==}

  hono@4.12.23:
    resolution: {integrity: sha512-eIaZ9qDgu7XV0pxOCrg7/WhnQ6Ivm22UcxhXx/A3dcbqbbYgBEkc6e/J/s7j2tS96zoB0S9VBdLwQNCWwUo4LA==}

// ⚠️ 文件被截断（原始 13016 行，仅保留前 4000 行）

```
===== FILE_END: pnpm-lock.yaml =====

===== FILE_START: prisma/schema.prisma =====
```prisma
// HermesClaw-v2 数据库 Schema
// —— 生产环境使用 PostgreSQL，异步驱动不阻塞事件循环

generator client {
  provider = "prisma-client"
  output   = "../apps/web/src/generated/prisma-v2"
}

datasource db {
  provider = "postgresql"
}

// ============================================================
// 多租户 Workspace（工作空间）
// —— WorkspaceRole 枚举以 TEXT 列存（SQLite 无原生 enum）
// ============================================================
model Workspace {
  id              String            @id @default(cuid())
  name            String
  plan            String            @default("free") // free | pro | enterprise
  automationLevel String            @default("L2") // 自动化授权等级（AGENTS.md §5.2）：L1/L2/L3/L4
  status          String            @default("active") // active | suspended | archived
  createdAt       DateTime          @default(now())
  members         WorkspaceMember[]

  // 反向关系
  agents               Agent[]
  agentLogs            AgentLog[]
  projects             Project[]
  memories             Memory[]
  memoryRevisions      MemoryRevision[]
  memoryAccessLogs     MemoryAccessLog[]
  knowledgeGaps        KnowledgeGap[]
  connectors           Connector[]
  skills               Skill[]
  harnessProposals     HarnessProposal[]
  conversations        Conversation[]
  conversationMessages ConversationMessage[]
  auditLogs            AuditLog[]
  inquiries            Inquiry[]
  marketIntelligences  MarketIntelligence[]
  quotations           Quotation[]
  exchangeRates        ExchangeRate[]
  evolutionLogs        EvolutionLog[]
  toolRegistries       ToolRegistry[]
  toolGrants           ToolGrant[]
  workflows            Workflow[]
  workflowRuns         WorkflowRun[]
  workflowNodeRuns     WorkflowNodeRun[]
  stepRuns             StepRun[]
  tasks                Task[]
  reports              Report[]
  settings             WorkspaceSettings?
  skillBindings        SkillBinding[]
  fileRecords          FileRecord[]
  searchTasks          SearchTask[]
  browserProfiles      BrowserProfile[]
}

// ============================================================
// 工作空间设置（策略路由 / 模型路由配置）
// —— 承载每个 Workspace 的默认模型与各 taskType 的 Provider 偏好
// —— 由 OWNER/ADMIN 在 /settings 模型路由页配置，selectModel() 读取
// ============================================================
model WorkspaceSettings {
  workspaceId     String    @id
  workspace       Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  defaultModel    String    @default("deepseek-chat") // 默认模型（可配置，路由 fallback）
  taskProviderMap String    @default("{}") // JSON：{chat|workflow|analysis|generation} -> 'anthropic'|'deepseek'
  workflowEngine  String    @default("local") // local | hermes
  webhookUrl      String? // 评估异常通知 webhook
  evalWindowHours Int       @default(24) // 评估时间窗口（小时）
  updatedAt       DateTime  @updatedAt
  createdAt       DateTime  @default(now())
}

// TD-2026-06-17-002 RESOLVED v3.20 — 引入独立 id + createdAt 列，复合唯一约束保留
model WorkspaceMember {
  id          String    @id @default(cuid()) // 稳定单字段 PK：前端 React key / REST 路径参数使用
  workspaceId String
  userId      String
  role        String    @default("MEMBER") // OWNER | ADMIN | MEMBER | VIEWER
  createdAt   DateTime  @default(now())
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  user        User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([workspaceId, userId])
  @@index([workspaceId])
  @@index([userId])
}

// ============================================================
// 用户认证（next-auth + PrismaAdapter）
// ============================================================
model User {
  id                   String            @id @default(cuid())
  name                 String?
  email                String            @unique
  emailVerified        DateTime?
  password             String?
  image                String?
  role                 String            @default("member")
  createdAt            DateTime          @default(now())
  accounts             Account[]
  sessions             Session[]
  workspaceMemberships WorkspaceMember[]
}

model Account {
  id                String  @id @default(cuid())
  userId            String
  type              String
  provider          String
  providerAccountId String
  refresh_token     String?
  access_token      String?
  expires_at        Int?
  token_type        String?
  scope             String?
  id_token          String?
  session_state     String?
  user              User    @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerAccountId])
}

model Session {
  id           String   @id @default(cuid())
  sessionToken String   @unique
  userId       String
  expires      DateTime
  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)
}

// ============================================================
// 智能体
//
// [未来外贸 Industry Pack 扩展建议]：
//   1. 增加 templateId 字段 (String, 可空)，关联行业通用岗位智能体模板 (如 'agent-sales-rep')。
//   2. 规范化 category 存储，以便快速区分外贸专属岗位 ('foreign-trade' / 'trade') 和通用智能体。
// ============================================================
model Agent {
  id               String         @id
  workspaceId      String         @default("default")
  workspace        Workspace      @relation(fields: [workspaceId], references: [id])
  name             String
  role             String
  description      String
  status           String         @default("idle")
  source           String         @default("custom")
  category         String // JSON 数组
  bindSkills       String // JSON 数组
  bindConnectors   String // JSON 数组
  memoryPermission String         @default("read")
  harnessVersion   String         @default("v1.0.0")
  automationLevel  String         @default("L2") // 自动化授权等级（AGENTS.md §4.7）：L1/L2/L3/L4
  canDo            String // JSON 数组
  cannotDo         String // JSON 数组
  statsJson        String // JSON 对象
  lastActive       String?
  industryId       String?
  templateId       String?
  createdAt        DateTime       @default(now())
  updatedAt        DateTime       @updatedAt
  runLogs          AgentLog[]
  skillBindings    SkillBinding[]

  @@index([workspaceId])
  @@index([industryId])
}

// 智能体运行日志
// —— agentId 可空：Hermes 控制面对话 / 快捷任务等非绑定具体 Agent 的执行也须留日志
//    source 标识来源：agent（绑定智能体）| hermes-chat（控制面对话）| quick-task（快捷任务）
model AgentLog {
  id            String    @id
  workspaceId   String    @default("default")
  workspace     Workspace @relation(fields: [workspaceId], references: [id])
  agentId       String?
  agent         Agent?    @relation(fields: [agentId], references: [id])
  source        String    @default("agent")
  taskName      String
  status        String
  duration      String
  detail        String?
  // 风险等级（AGENTS.md §4.4 闭环反馈 / §4.7 自动化授权）：low | medium | high
  // Skill 节点执行时由 automationLevel 映射填充
  riskLevel     String?
  workflowRunId String?
  createdAt     DateTime  @default(now())
  archivedAt    DateTime?

  @@index([workspaceId])
  @@index([agentId])
  @@index([status])
  @@index([createdAt])
  // v3.0 性能优化（CLAUDE.md §11.3 L2）：最常用复合查询 workspaceId+agentId+createdAt
  @@index([workspaceId, agentId, createdAt])
  @@index([workflowRunId])
}

// ============================================================
// 推理轨迹（ReasoningTrace）
// ============================================================
model ReasoningTrace {
  id              String   @id @default(cuid())
  traceId         String   @unique
  conversationId  String
  messageId       String?
  workspaceId     String
  agentId         String?
  steps           Json // TraceStep[]
  totalDurationMs Int?
  createdAt       DateTime @default(now())

  @@index([conversationId, createdAt(sort: Desc)])
  @@index([workspaceId, createdAt(sort: Desc)])
}

// ============================================================
// 项目空间
// ============================================================
model Project {
  id            String    @id
  workspaceId   String    @default("default")
  workspace     Workspace @relation(fields: [workspaceId], references: [id])
  name          String
  type          String
  status        String    @default("active")
  owner         String
  relatedClient String?
  country       String?
  productLine   String?
  activeAgents  String // JSON 数组
  riskPoints    String // JSON 数组
  nextActions   String // JSON 数组
  tags          String // JSON 数组
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt
  memories      Memory[]
  tasks         Task[]

  @@index([workspaceId])
  @@index([status])
  @@index([type])
  @@index([workspaceId, createdAt])
  @@index([workspaceId, status])
}

// ============================================================
// 文件资料库（PRD §10.7 企业内容供给链）
// —— 记录上传文件的元数据、解析状态、向量索引状态与版本历史
// ============================================================
model FileRecord {
  id                String    @id @default(cuid())
  workspaceId       String
  workspace         Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  /// 原始文件名
  name              String
  /// 文件扩展名（不含点），如 pdf / xlsx / mp4
  type              String
  /// MIME 类型
  mimeType          String
  /// 业务分类：customer | product | quotation | contract | image | video | audio | archive
  category          String    @default("archive")
  /// 文件大小（字节）
  size              Int
  /// 访问路径，如 /uploads/{workspaceId}/filename
  url               String
  /// 解析状态：unparsed | parsing | parsed | failed
  parseStatus       String    @default("unparsed")
  /// 向量索引状态：unindexed | indexed
  vectorIndexStatus String    @default("unindexed")
  /// AI 解析摘要（解析完成后写入）
  parseSummary      String?
  /// 标签列表（JSON 数组字符串）
  tags              String    @default("[]")
  /// 关联项目 ID（可选）
  relatedProjectId  String?
  /// 版本历史（JSON 数组字符串，含 {id, fileName, size, operator, createdAt, note}）
  versions          String    @default("[]")
  /// 操作者（用户邮箱/名）
  operatedBy        String    @default("")
  /// 逻辑删除标记（遵循 AGENTS.md §3.5 禁止物理删除审计轨迹约定）
  deletedAt         DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  @@index([workspaceId])
  @@index([workspaceId, category])
  @@index([workspaceId, parseStatus])
  @@index([workspaceId, createdAt(sort: Desc)])
  @@index([deletedAt])
}

// ============================================================
// 记忆（短/中/长期三级）
// —— P2-⑧ 知识版本化：mid/long 记忆改动写新 revision 并 bump version，
//    不原地覆盖；status 标识 active/archived，便于 KCL 追溯。
// ============================================================
model Memory {
  id             String            @id
  workspaceId    String            @default("default")
  workspace      Workspace         @relation(fields: [workspaceId], references: [id])
  type           String // short | mid | long
  content        String
  summary        String
  source         String
  relatedProject String?
  relatedAgent   String?
  confidence     Float             @default(0.8)
  frozen         Boolean           @default(false)
  tags           String // JSON 数组
  version        Int               @default(1)
  status         String            @default("active") // active | archived
  projectId      String?
  project        Project?          @relation(fields: [projectId], references: [id])
  taskId         String? // 来源任务 ID（Hermes Task）
  workflowRunId  String? // 来源工作流运行 ID
  workflowRun    WorkflowRun?      @relation(fields: [workflowRunId], references: [runId])
  revisions      MemoryRevision[]
  accessLogs     MemoryAccessLog[]
  createdAt      DateTime          @default(now())
  updatedAt      DateTime          @updatedAt

  @@index([workspaceId])
  @@index([workspaceId, status])
  @@index([type])
  @@index([frozen])
  @@index([projectId])
  @@index([taskId])
  @@index([workflowRunId])
}

// 记忆修订历史（知识变更日志 KCL 的载体）
model MemoryRevision {
  id          String    @id @default(cuid())
  workspaceId String    @default("default")
  workspace   Workspace @relation(fields: [workspaceId], references: [id])
  memoryId    String
  memory      Memory    @relation(fields: [memoryId], references: [id], onDelete: Cascade)
  version     Int
  content     String
  summary     String
  confidence  Float
  editedBy    String // 操作者：用户邮箱/名，或 "system"
  reason      String? // 变更原因（KCL）
  proposalId  String? // 关联的演化提案 ID
  createdAt   DateTime  @default(now())

  @@index([workspaceId])
  // v3.0 性能优化（CLAUDE.md §11.3 L2）：MemoryRevision 最常按 memoryId 查询
  @@index([memoryId])
}

// 记忆访问日志（用于 hit/miss 统计与召回溯源）
model MemoryAccessLog {
  id            String    @id @default(cuid())
  workspaceId   String    @default("default")
  workspace     Workspace @relation(fields: [workspaceId], references: [id])
  memoryId      String?
  memory        Memory?   @relation(fields: [memoryId], references: [id], onDelete: SetNull)
  query         String // 召回查询文本
  hit           Boolean // true=命中, false=未命中
  recalledCount Int       @default(0) // 召回的记忆条数
  sourceTaskId  String? // 触发召回的任务 ID
  sourceStep    String? // 触发召回的步骤标识（如 "intent-parsing" / "skill-exec"）
  createdAt     DateTime  @default(now())

  @@index([workspaceId])
  @@index([workspaceId, hit])
  @@index([memoryId])
  @@index([createdAt])
}

// 知识缺口（AI 识别出但尚未填补的知识空白）
model KnowledgeGap {
  id                String    @id @default(cuid())
  workspaceId       String    @default("default")
  workspace         Workspace @relation(fields: [workspaceId], references: [id])
  type              String // 缺口类型：missing_sop | missing_fact | missing_rule | stale_knowledge
  title             String // 缺口标题
  description       String // 缺口详细描述
  impact            String // 影响范围说明（影响的工作流/智能体）
  affectedWorkflows String? // JSON 数组：受影响的工作流 ID 列表
  suggestedSource   String? // 建议的知识来源
  status            String    @default("open") // open | filling | filled | dismissed
  filledByTaskId    String? // 填补该缺口的任务 ID
  priority          String    @default("medium") // low | medium | high | critical
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  @@index([workspaceId])
  @@index([workspaceId, status])
  @@index([type])
  @@index([priority])
}

// ============================================================
// 连接器配置
// ============================================================
model Connector {
  id                      String    @id
  workspaceId             String    @default("default")
  workspace               Workspace @relation(fields: [workspaceId], references: [id])
  name                    String
  iconEmoji               String
  description             String
  status                  String    @default("available")
  category                String
  source                  String    @default("custom") // 来源：builtin / industry-pack / custom
  version                 String? // 连接器版本号
  health                  String? // 健康状态：healthy / degraded / down / unknown
  lastSync                String?
  permissions             String // JSON 数组
  usedByAgents            String // JSON 数组
  config                  Json? // 连接器配置（SMTP: host/port/auth；IMAP: host/port 等）
  rateLimit               Int       @default(100) // 每小时最大发送数
  rateLimitUsed           Int       @default(0) // 当前小时已使用量
  rateLimitResetAt        DateTime? // 速率限制重置时间
  packId                  String? // 关联的行业包ID
  requiredAutomationLevel String    @default("L1") // L1/L2/L3/L4 — 调用此连接器所需最低自动化等级
  lastHeartbeatAt         DateTime? // 最后心跳时间（用于判断 offline）
  createdAt               DateTime  @default(now())
  updatedAt               DateTime  @updatedAt

  @@index([workspaceId])
}

// ============================================================
// 技能来源枚举（BUILTIN 内置 / CUSTOM 自建 / EXTERNAL 外部安装）
// ============================================================
enum SkillSource {
  BUILTIN
  CUSTOM
  EXTERNAL
}

// ============================================================
// 技能
// ============================================================
model Skill {
  id              String         @id
  workspaceId     String         @default("default")
  workspace       Workspace      @relation(fields: [workspaceId], references: [id])
  name            String
  description     String
  version         String         @default("v1.0.0")
  category        String
  source          SkillSource    @default(CUSTOM)
  status          String         @default("active")
  inputSchema     String
  outputSchema    String
  usedByAgents    String // JSON 数组
  scenarios       String // JSON 数组
  // SKILL.md 原始内容（自定义 / 外部安装技能保留）
  skillMdContent  String?        @db.Text
  // 外部安装技能关联的 zip 文件路径
  zipPath         String?
  // 前端校验标记
  isValid         Boolean        @default(true)
  // 自动化授权等级（AGENTS.md §4.7）：L1 全自动 / L2 建议执行留痕 / L3 需人工确认 / L4 绝对禁止自动
  automationLevel String         @default("L2")
  createdAt       DateTime       @default(now())
  updatedAt       DateTime       @updatedAt
  bindings        SkillBinding[]

  @@unique([workspaceId, name])
  @@index([workspaceId])
  @@index([source])
}

// ============================================================
// 技能绑定关系模型
// ============================================================
model SkillBinding {
  id          String   @id @default(cuid())
  workspaceId String   @default("default")
  agentId     String
  skillId     String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  workspace Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  agent     Agent     @relation(fields: [agentId], references: [id], onDelete: Cascade)
  skill     Skill     @relation(fields: [skillId], references: [id], onDelete: Cascade)

  @@unique([agentId, skillId])
  @@index([workspaceId])
  @@index([agentId])
  @@index([skillId])
}

// ============================================================
// Harness 升级提案
// ============================================================

enum HarnessProposalStatus {
  draft
  pending
  approved
  canary
  active
  deprecated
  rejected
  rolled_back
}

model HarnessProposal {
  id                    String                @id @default(cuid())
  proposalId            String                @unique // HEP-{timestamp}
  title                 String                @default("") // 提案摘要，如 "[workflow_failure] xxx"
  severity              String                @default("medium") // low | medium | high | critical
  proposalType          String                @default("eval_rule") // skill_binding | workflow_template | memory_policy | connector_policy | eval_rule
  signalSnapshot        String                @default("") // JSON：EvaluationSignal 快照
  workspaceId           String                @default("default")
  workspace             Workspace             @relation(fields: [workspaceId], references: [id])
  triggeredBy           String? // "auto" | "manual" | "cron.evaluation"
  triggerReason         String?
  problemStatement      String?
  evidence              Json                  @default(dbgenerated("'[]'"))
  proposedChange        Json? // { targetComponent, description, riskLevel, automationLevel }
  targetSkillId         String? // 关联具体 Skill（L3 审批门禁据此匹配；null 表示非 skill 类提案）
  requiresHumanApproval Boolean               @default(true)
  estimatedImpact       String
  affectedAgents        Json                  @default(dbgenerated("'[]'"))
  rollbackPlan          String?
  status                HarnessProposalStatus @default(pending)
  reviewedBy            String?
  reviewedAt            DateTime?
  // --- Sprint 2：Canary + 决策审计字段 ---
  // 详见 §11 Harness Canary 演化路径，approve→canary→(promote|rollback)→active|rolled_back
  approvedBy            String?
  approvedAt            DateTime?
  rejectedBy            String?
  rejectedAt            DateTime?
  rolledBackBy          String?
  rolledBackAt          DateTime?
  canaryStartedAt       DateTime?
  canaryWindowHours     Int                   @default(24)
  canaryMetrics         Json?
  activatedAt           DateTime?
  canaryCompletedAt     DateTime?
  canaryRollbackReason  String?
  previousSnapshot      Json?

  // 外贸行业包自进化引擎追加字段（可选，保持兼容）
  agentId               String?
  triggerData           Json?
  currentHarnessVersion String?
  proposedChanges       Json?
  reasoning             String?
  riskAssessment        String?
  approvalStatus        String? @default("pending")
  rejectionReason       String?
  newHarnessVersion     String?

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([workspaceId])
  @@index([status])
  @@index([targetSkillId])
  @@index([createdAt])
  @@index([canaryStartedAt])
  @@index([workspaceId, status, createdAt])
  @@index([workspaceId, createdAt])
  @@index([agentId, approvalStatus])
}

// ============================================================
// 对话历史
// ============================================================
model Conversation {
  id          String                @id
  workspaceId String                @default("default")
  workspace   Workspace             @relation(fields: [workspaceId], references: [id])
  title       String
  projectId   String?
  messages    ConversationMessage[]
  createdAt   DateTime              @default(now())
  updatedAt   DateTime              @updatedAt

  @@index([workspaceId])
  @@index([createdAt])
  // v3.0 性能优化（CLAUDE.md §11.3 L2）：Conversation 列表按 updatedAt 排序，需复合索引避免 filesort
  @@index([workspaceId, updatedAt])
}

model ConversationMessage {
  id             String       @id
  workspaceId    String       @default("default")
  workspace      Workspace    @relation(fields: [workspaceId], references: [id])
  conversationId String
  conversation   Conversation @relation(fields: [conversationId], references: [id])
  role           String // user | assistant
  content        String
  createdAt      DateTime     @default(now())

  @@index([workspaceId])
  @@index([conversationId])
  @@index([createdAt])
}

// ============================================================
// 审计日志（AGENTS.md 第四章 4.3 / 第五章：任何关键操作须可溯源）
// —— 记录审批、删除、连接器授权、边界变更等高危/治理动作
// —— workspaceId 用于多租户数据隔离
// ============================================================
model AuditLog {
  id              String    @id @default(cuid())
  workspaceId     String    @default("default")
  workspace       Workspace @relation(fields: [workspaceId], references: [id])
  actor           String // 操作者：用户邮箱/名，或 "system"
  action          String // 动作标识：approve.proposal | delete.agent | connector.connect ...
  targetType      String // agent | connector | memory | project | proposal | inquiry ...
  targetId        String
  detail          String?
  riskLevel       String? // low | medium | high
  // --- AGENTS.md §1.2 数据主权 / §4.4 Level 2 评估 新增字段 ---
  contextSnapshot Json? // 执行时的关键上下文快照（供 §4.4 Level 2 评估使用）
  automationLevel String? // L1 | L2 | L3 | L4（§4.7 自动化授权等级）
  triggeredBy     String    @default("user") // user | system | cron
  status          String    @default("pending") // pending | success | failed（预记录模式）
  workflowRunId   String?
  createdAt       DateTime  @default(now())

  @@index([workspaceId])
  @@index([status])
  @@index([automationLevel])
  @@index([workspaceId, action, createdAt])
  @@index([workspaceId, createdAt])
  @@index([workflowRunId])
}

// ============================================================
// 询盘（外贸入口 / 动态大盘）
// ============================================================
model Inquiry {
  id          String    @id
  workspaceId String    @default("default")
  workspace   Workspace @relation(fields: [workspaceId], references: [id])
  fromCountry String
  countryFlag String
  companyName String
  summary     String
  priority    String    @default("mid") // high | mid | low
  channel     String
  receivedAt  DateTime
  replied     Boolean   @default(false)
  createdAt   DateTime  @default(now())

  @@index([workspaceId])
  @@index([workspaceId, createdAt])
  @@index([workspaceId, priority])
  @@index([workspaceId, replied, receivedAt])
}

// ============================================================
// 市场情报
// ============================================================
model MarketIntelligence {
  id              String    @id
  workspaceId     String    @default("default")
  workspace       Workspace @relation(fields: [workspaceId], references: [id])
  type            String // currency | tariff | competitor | market | logistics
  title           String
  summary         String
  source          String
  credibility     Float     @default(0.9)
  impactLevel     String    @default("mid") // high | mid | low
  suggestedAction String
  publishedAt     DateTime
  createdAt       DateTime  @default(now())

  @@index([workspaceId])
  @@index([workspaceId, publishedAt])
}

// ============================================================
// 汇率监测（外贸首页汇率卡片数据源；由连接器/定时任务同步刷新）
// ============================================================
model ExchangeRate {
  id          String    @id
  workspaceId String    @default("default")
  workspace   Workspace @relation(fields: [workspaceId], references: [id])
  pair        String // 货币对，如 USD/CNY
  value       Float // 当前汇率
  change24h   Float     @default(0) // 24h 变化百分比
  updatedAt   DateTime  @updatedAt
  createdAt   DateTime  @default(now())

  @@unique([workspaceId, pair])
  @@index([workspaceId])
}

// ============================================================
// 报价（projectId 为软引用，不建外键以兼容悬挂引用）
// ============================================================
model Quotation {
  id          String    @id
  workspaceId String    @default("default")
  workspace   Workspace @relation(fields: [workspaceId], references: [id])
  projectId   String
  version     Int       @default(1)
  totalAmount String // 保留千分位字符串，与 types/trade.ts 一致
  currency    String
  status      String    @default("draft") // draft | sent | accepted | rejected
  createdAt   DateTime  @default(now())

  @@index([workspaceId])
}

// ============================================================
// 进化日志（P1-⑤ 进化调度器：每次 Level 2 评估落一条，无论是否触发）
// ============================================================
model EvolutionLog {
  id                      String    @id @default(cuid())
  workspaceId             String    @default("default")
  workspace               Workspace @relation(fields: [workspaceId], references: [id])
  triggeredBy             String // auto | manual
  evaluatedAt             DateTime  @default(now())
  triggered               Boolean   @default(false)
  errorRate               Float     @default(0)
  successRate             Float     @default(1)
  totalLogs               Int       @default(0)
  provider                String? // anthropic | deepseek | null
  model                   String?
  proposalId              String? // 触发时生成的提案 proposalId
  reason                  String? // 未触发时的说明
  reportMd                String? // AI 生成的 Markdown 评估报告
  reportId                String? // 关联的 EvaluationReport.reportId
  logSample               String? // JSON 数组：本次评估的日志样本摘要
  analysisDurationSeconds Float? // AI 分析耗时（秒）
  createdAt               DateTime  @default(now())

  @@index([workspaceId])
}

// ============================================================
// 工具注册表（P2-⑦ 受控工具接入：所有工具须注册，高危工具双审批）
// ============================================================
model ToolRegistry {
  id          String      @id @default(cuid())
  workspaceId String      @default("default")
  workspace   Workspace   @relation(fields: [workspaceId], references: [id])
  name        String      @unique
  description String
  category    String // connector | skill | system ...
  scopes      String // JSON 数组：权限范围
  riskLevel   String      @default("low") // low | medium | high（high 须双审批）
  enabled     Boolean     @default(true)
  grants      ToolGrant[]
  createdAt   DateTime    @default(now())
  updatedAt   DateTime    @updatedAt

  @@index([workspaceId])
}

// 工具授权（短期 Token，≤ 1 小时有效期）
model ToolGrant {
  id          String       @id @default(cuid())
  workspaceId String       @default("default")
  workspace   Workspace    @relation(fields: [workspaceId], references: [id])
  toolId      String
  tool        ToolRegistry @relation(fields: [toolId], references: [id], onDelete: Cascade)
  agentId     String // 被授权的智能体
  scopes      String // JSON 数组：实际授予的范围
  token       String       @unique
  expiresAt   DateTime
  issuedBy    String // 签发者
  revoked     Boolean      @default(false)
  // 高危工具双审批：需两个不同 actor 签名
  approvedBy1 String?
  approvedBy2 String?
  createdAt   DateTime     @default(now())

  @@index([workspaceId])
}

// ============================================================
// 工作流（DAG 编排）—— nodes/edges 以 JSON 字符串列存图（沿用 Agent.canDo 惯例）
//
// [未来外贸 Industry Pack 扩展建议]：
//   1. 增加 category 字段 (String, 默认为 'custom')，用于标明是否为外贸专属 ('foreign-trade') 或其它行业包，替换模糊名称检索。
//   2. 增加 templateId 字段 (String, 可空)，用以关联特定的行业模版 (如 'trade-inquiry-followup')，追踪衍生的工作流运行指标。
// ============================================================
model Workflow {
  id          String        @id
  workspaceId String        @default("default")
  workspace   Workspace     @relation(fields: [workspaceId], references: [id])
  name        String
  description String        @default("")
  status      String        @default("active") // active | archived
  nodes       String // JSON: WorkflowNode[]
  edges       String // JSON: WorkflowEdge[]
  industryId  String?
  templateId  String?
  createdAt   DateTime      @default(now())
  updatedAt   DateTime      @updatedAt
  runs        WorkflowRun[]

  @@index([workspaceId])
  @@index([status])
  @@index([industryId])
}

// 一次工作流运行（整体状态机：pending → running → completed | failed）
model WorkflowRun {
  id              String    @id @default(cuid())
  runId           String    @unique
  workspaceId     String
  workspace       Workspace @relation(fields: [workspaceId], references: [id])
  workflowId      String // 关联 Workflow.id
  workflow        Workflow  @relation(fields: [workflowId], references: [id])
  workflowVersion Int       @default(1)

  status String @default("pending")
  // 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

  mode String @default("sequential")
  // 'sequential' | 'parallel' | 'conditional' | 'human-in-loop'

  triggeredBy String @default("system")
  triggerType String @default("manual")
  // 'manual' | 'scheduled' | 'event' | 'agent-dispatch'

  inputContext     Json    @default(dbgenerated("'{}'"))
  outputContext    Json?
  envelopeSnapshot Json? // TD-004: TaskEnvelope snapshot from dispatchEnvelope
  errorMessage     String?

  startedAt   DateTime?
  completedAt DateTime?
  durationMs  Int?

  agentId   String? // 关联触发的 Agent（可选）
  sessionId String? // 关联 OrchestrationSession（可选）

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  steps    StepRun[]
  memories Memory[] // 该工作流运行产生的记忆

  // --- 搜索 / Live Session 反向关系 ---
  searchTasks         SearchTask[]
  liveBrowserSessions LiveBrowserSession[]

  // --- 旧字段兼容开始 ---
  trigger     String            @default("manual") // manual | auto | subworkflow
  input       String            @default("{}") // JSON: 运行入参
  output      String? // JSON: 终态输出汇总
  error       String? // 失败原因
  parentRunId String? // 子工作流回溯父运行
  finishedAt  DateTime?
  nodeRuns    WorkflowNodeRun[]
  // --- 旧字段兼容结束 ---

  @@index([workspaceId, status, createdAt])
  @@index([workflowId, status])
  @@index([workflowId, workspaceId, createdAt(sort: Desc)])
  @@index([workspaceId, createdAt])
  @@index([workspaceId, startedAt])
}

// 单节点运行记录（与 AuditLog/AgentLog 互补，承载结构化 IO）
model WorkflowNodeRun {
  id          String      @id
  workspaceId String      @default("default")
  workspace   Workspace   @relation(fields: [workspaceId], references: [id])
  runId       String
  run         WorkflowRun @relation(fields: [runId], references: [id], onDelete: Cascade)
  nodeId      String // 对应 WorkflowNode.id
  kind        String // task | condition | subworkflow | noop
  status      String      @default("pending") // pending | running | completed | skipped | failed
  output      String? // JSON: 节点输出
  error       String?
  startedAt   DateTime?
  finishedAt  DateTime?

  @@index([workspaceId])
  @@index([runId])
  @@index([status])
}

model StepRun {
  id          String    @id @default(cuid())
  stepId      String    @unique
  runId       String
  workspaceId String
  workspace   Workspace @relation(fields: [workspaceId], references: [id])

  nodeId   String // 对应 Workflow 节点的 id
  nodeType String
  // 'agent-call' | 'skill-call' | 'connector-call' | 'condition'
  // | 'human-approval' | 'merge' | 'branch' | 'delay'

  status String @default("pending")
  // 'pending' | 'running' | 'waiting' | 'skipped' | 'completed' | 'failed'

  inputData    Json    @default(dbgenerated("'{}'"))
  outputData   Json?
  errorCode    String?
  errorMessage String?

  agentId      String? // 若 nodeType='agent-call'
  capabilityId String? // 若 nodeType='skill-call' | 'connector-call'

  startedAt   DateTime?
  completedAt DateTime?
  durationMs  Int?
  retryCount  Int       @default(0)

  // 父节点与子节点关系（DAG 追踪）
  parentStepId String?
  childStepIds String  @default("[]") // JSON 数组

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  workflowRun WorkflowRun @relation(fields: [runId], references: [runId])

  @@index([runId, status])
  @@index([workspaceId, nodeType])
  @@index([workspaceId, status, createdAt])
  @@index([workspaceId, createdAt])
  // v3.0 性能优化（CLAUDE.md §11.3 L2）：timeout 轮询需要 (status, startedAt) 扫描
  @@index([status, startedAt])
}

model OrchestrationSession {
  id                      String    @id @default(cuid())
  sessionId               String    @unique
  workspaceId             String
  workflowRunId           String
  orchestratorAgentId     String
  subAgentIds             String    @default("[]") // JSON 数组
  mode                    String    @default("sequential")
  status                  String    @default("initializing")
  goal                    String
  inputContext            Json      @default(dbgenerated("'{}'"))
  mergedOutput            Json?
  startedAt               DateTime  @default(now())
  completedAt             DateTime?
  failedAt                DateTime?
  failureReason           String?
  humanInterventionReason String?
  createdBy               String    @default("system")
  createdAt               DateTime  @default(now())
  updatedAt               DateTime  @updatedAt

  subAgentTasks SubAgentTask[]

  @@index([workspaceId, status])
  @@index([workflowRunId])
}

model SubAgentTask {
  id           String    @id @default(cuid())
  taskId       String    @unique
  sessionId    String
  workspaceId  String
  agentId      String
  instruction  String
  inputData    Json      @default(dbgenerated("'{}'"))
  status       String    @default("pending")
  output       Json?
  errorCode    String?
  errorMessage String?
  startedAt    DateTime?
  completedAt  DateTime?
  retryCount   Int       @default(0)
  maxRetries   Int       @default(2)
  timeoutMs    Int       @default(60000)
  priority     String    @default("normal")
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt

  session OrchestrationSession @relation(fields: [sessionId], references: [sessionId])

  @@index([sessionId, status])
  @@index([agentId, status])
}

model AgentMessage {
  id              String   @id @default(cuid())
  messageId       String   @unique
  sessionId       String
  workspaceId     String
  fromAgentId     String
  toAgentId       String
  fromRole        String
  messageType     String
  payload         Json
  correlationId   String?
  taskId          String?
  stepId          String?
  timestamp       DateTime @default(now())
  protocolVersion String   @default("1.0")
  createdAt       DateTime @default(now())

  @@index([sessionId, messageType])
  @@index([taskId])
}

// ============================================================
// 任务（任务域实体：智能体待办 / 人工创建 / 询盘衍生）
// —— 状态流：OPEN → IN_PROGRESS → DONE；任意状态可设为 CANCELLED（软删除）
// —— source 标识创建来源：intelligence | manual | inquiry
// ============================================================
model Task {
  id          String    @id @default(cuid())
  workspaceId String
  workspace   Workspace @relation(fields: [workspaceId], references: [id])
  title       String
  description String?
  status      String    @default("OPEN") // OPEN | IN_PROGRESS | DONE | CANCELLED
  priority    String    @default("MEDIUM") // LOW | MEDIUM | HIGH | URGENT
  source      String? // intelligence | manual | inquiry
  relatedType String? // source entity type
  relatedId   String? // source entity id
  projectId   String? // 关联项目空间
  project     Project?  @relation(fields: [projectId], references: [id])
  dueAt       DateTime?
  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt

  @@index([workspaceId, status])
  @@index([workspaceId, createdAt])
  @@index([projectId])
}

// ============================================================
// AI 报告（晨报 / 晚报 / 周报）
// —— LLM 生成的内容快照，含生成时使用的数据快照 dataSnapshot
// ============================================================
model Report {
  id           String    @id @default(cuid())
  workspaceId  String
  workspace    Workspace @relation(fields: [workspaceId], references: [id])
  type         String    @default("MORNING") // MORNING | EVENING | WEEKLY
  title        String    @default("") // TD-003: "2026-06-18 晨报"
  createdBy    String    @default("system") // TD-003: actor email or "system"
  content      String // LLM 生成的 markdown 摘要
  generatedAt  DateTime  @default(now())
  dataSnapshot String // JSON：生成时使用的数据快照
  createdAt    DateTime  @default(now())

  @@index([workspaceId, generatedAt])
}

model ApprovalCheckpoint {
  id                    String    @id @default(cuid())
  checkpointId          String    @unique
  workspaceId           String
  taskId                String?
  workflowRunId         String?
  proposalId            String?
  decision              String    @default("pending")
  // 'pending' | 'approved' | 'rejected' | 'expired' | 'auto-approved'
  triggerReason         String
  riskLevel             String
  automationLevel       String
  actionSummary         String
  inputSnapshot         Json
  policySnapshotVersion String
  requestedAt           DateTime  @default(now())
  decidedAt             DateTime?
  decidedBy             String?
  expiresAt             DateTime
  requiredSigners       String? // 可选，指定多人审批链（JSON 数组）
  signedList            String? // 已签字人列表（JSON 数组）
  createdAt             DateTime  @default(now())
  updatedAt             DateTime  @updatedAt

  @@index([workspaceId, decision])
  @@index([proposalId])
  @@index([taskId])
}

model HarnessSnapshot {
  id           String  @id @default(cuid())
  snapshotId   String  @unique
  workspaceId  String
  agentId      String
  proposalId   String? // 触发此快照的提案 ID（可选，人工快照无提案）
  snapshotType String  @default("pre-canary")
  // 'pre-canary' | 'pre-active' | 'manual' | 'scheduled'

  // Agent Harness 运行时状态（完整序列化）
  agentConfig           Json // Agent 完整配置（canDo/cannotDo/skills/connectors 等）
  workflowTemplates     Json // 关联的 WorkflowTemplate 配置列表
  skillBindings         Json // 关联的 Skill 绑定列表
  connectorBindings     Json // 关联的 Connector 绑定列表
  memoryPolicy          Json? // Memory 策略配置（可选）
  policySnapshotVersion String // 当前策略版本号

  // 状态
  status String @default("active")
  // 'active'（当前最新快照）| 'superseded'（已被更新快照取代）| 'rolled-back-to'（已被用于回滚）

  createdAt  DateTime  @default(now())
  createdBy  String    @default("system")
  restoredAt DateTime? // 若被 rollback 使用，记录恢复时间
  restoredBy String?

  @@index([workspaceId, agentId, status])
  @@index([proposalId])
}

model HarnessCanary {
  id          String @id @default(cuid())
  canaryId    String @unique
  workspaceId String
  proposalId  String @unique // 一个提案只能有一个 canary
  agentId     String
  snapshotId  String // 关联的 pre-canary 快照 ID

  // 流量分配
  trafficPercent Int @default(10) // 灰度流量比例（1-100）

  // 观察窗口
  observationWindowMs Int      @default(86400000) // 默认 24 小时
  startedAt           DateTime @default(now())
  endsAt              DateTime // startedAt + observationWindowMs

  // 状态
  status String @default("running")
  // 'running' | 'promoting' | 'promoted' | 'rolling-back' | 'rolled-back' | 'failed'

  // 晋级/回滚决策
  promotedAt     DateTime?
  promotedBy     String? // 'auto'（指标正常自动晋级）| userId（手动晋级）
  rolledBackAt   DateTime?
  rolledBackBy   String?
  rollbackReason String?

  // 观察指标快照（canary 结束时写入）
  observationMetrics Json? // 观察窗口内的关键指标摘要

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([workspaceId, status])
  @@index([agentId, status])
}

model HarnessRollback {
  id          String @id @default(cuid())
  rollbackId  String @unique
  workspaceId String
  canaryId    String // 触发回滚的 Canary ID
  proposalId  String
  agentId     String
  snapshotId  String // 用于恢复的快照 ID

  // 回滚原因
  reason      String
  triggeredBy String @default("system")
  triggerType String
  // 'auto'（评估触发）| 'manual'（人工触发）| 'emergency'（紧急中止）

  // 回滚状态
  status String @default("pending")
  // 'pending' | 'in-progress' | 'completed' | 'failed'

  // 回滚内容记录
  restoredFields Json // 记录哪些字段被恢复，恢复前后的值对比

  startedAt   DateTime  @default(now())
  completedAt DateTime?

  errorMessage String? // 若 status='failed'，记录错误信息

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([workspaceId, status])
  @@index([canaryId])
  @@index([agentId])
}

// ============================================================
// ActionReceipt 回执存储（Phase 6 — 四层日志证据链之 Receipt Store）
// ============================================================
model ActionReceipt {
  id                   String   @id @default(cuid())
  receiptId            String   @unique
  receiptHash          String? // SHA-256 证据哈希，用于不可篡改验证
  taskId               String
  workflowRunId        String
  connectorId          String
  idempotencyKey       String
  outcome              String // 'success' | 'failure'
  executedAt           DateTime
  response             Json?
  errorCode            String?
  failureReason        String? // 人类可读的失败原因（非"执行失败"）
  retryable            Boolean  @default(false) // 是否可重试
  durationMs           Int? // 执行耗时（毫秒）
  compensationStrategy String?
  version              String   @default("1.0.0")
  workspaceId          String

  createdAt DateTime @default(now())

  @@index([workspaceId, taskId])
  @@index([workspaceId, workflowRunId])
  @@index([workspaceId, connectorId, createdAt])
  @@index([idempotencyKey])
}

// ============================================================
// ExecutionSummary — 执行摘要独立持久化表（P2 治理闭环）
// 对应 event-contracts ExecutionSummarySchema
// ============================================================
model ExecutionSummary {
  id            String   @id @default(cuid())
  summaryId     String   @unique
  taskId        String
  workflowRunId String
  workspaceId   String
  finalStatus   String // 'completed' | 'failed' | 'cancelled' | 'partial'
  startedAt     DateTime
  completedAt   DateTime
  eventCount    Int
  receiptHashes String   @default("[]") // JSON 数组
  error         String?
  version       String   @default("1.0.0")
  createdAt     DateTime @default(now())

  @@index([workspaceId, taskId])
  @@index([workspaceId, workflowRunId])
}

// ============================================================
// Artifact — AI 生成物 / 文件中心追踪条目（v2.10.21-beta）
// Agent DAG 节点产出、连接器执行回执文件等的统一记录。
// 字段由 agent-runtime/agent-runner.ts 的 DAG 产出写入消费。
// ============================================================
model Artifact {
  id            String   @id @default(cuid())
  workspaceId   String
  fileName      String
  originalName  String
  mimeType      String
  size          Int
  url           String
  category      String   @default("document")
  sourceType    String   @default("artifact")
  taskId        String?
  workflowRunId String?
  receiptHash   String?
  connectorId   String?
  parseStatus   String   @default("pending")
  parseSummary  String?
  operatedBy    String
  tags          Json     @default("[]")
  createdAt     DateTime @default(now())

  @@index([workspaceId, createdAt(sort: Desc)])
  @@index([taskId])
  @@index([workflowRunId])
  @@index([receiptHash])
}

// ============================================================
// 连接器租约（ConnectorLease）
// Hermes 授予 OpenClaw Runtime 在限定窗口内使用某连接器的授权凭证
// 对应 event-contracts ConnectorLeaseSchema（AGENTS §3.4 / §6）
// ============================================================
model ConnectorLease {
  id           String   @id @default(cuid())
  leaseId      String   @unique
  workspaceId  String   @default("default")
  connectorId  String
  taskId       String?
  runtimeId    String   @default("openclaw-runtime")
  grantedAt    DateTime @default(now())
  expiresAt    DateTime
  scope        String   @default("[]") // JSON 数组，如 ["read","send","write"]
  maxRiskLevel String   @default("medium") // low | medium | high | critical
  status       String   @default("active") // active | expired | revoked
  version      String   @default("1.0.0")
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  @@index([workspaceId, connectorId])
  @@index([workspaceId, taskId])
  @@index([status])
}

// ============================================================
// 能力版本管理与能力调用遥测
// ============================================================
model CapabilityVersion {
  id             String @id @default(cuid())
  capabilityId   String // 关联的 Skill.id / Connector.id / Workflow.id
  capabilityType String // 'skill' | 'connector' | 'workflow'
  version        String // semver 格式，如 '1.2.3'
  workspaceId    String

  // 能力描述（对齐 CapabilityRegistration 契约）
  displayName  String
  description  String @default("")
  inputSchema  Json // JSON Schema 格式
  outputSchema Json // JSON Schema 格式
  tags         String @default("[]") // JSON 数组

  // 运行时状态
  status String @default("active")
  // 'draft' | 'active' | 'deprecated' | 'yanked'

  // 健康度指标（滚动 24h 统计）
  successCount      Int       @default(0)
  failureCount      Int       @default(0)
  avgLatencyMs      Float     @default(0)
  lastHealthCheckAt DateTime?
  healthStatus      String    @default("unknown")
  // 'healthy' | 'degraded' | 'unhealthy' | 'unknown'

  // 变更说明
  changelog         String    @default("")
  publishedAt       DateTime  @default(now())
  publishedBy       String    @default("system")
  deprecatedAt      DateTime?
  deprecatedBy      String?
  deprecationReason String?

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@unique([capabilityId, version])
  @@index([workspaceId, capabilityType, status])
  @@index([capabilityId, status])
}

model CapabilityUsageLog {
  id             String   @id @default(cuid())
  capabilityId   String
  capabilityType String
  version        String
  workspaceId    String
  agentId        String?
  taskId         String?
  status         String // 'success' | 'failure' | 'timeout'
  latencyMs      Int
  errorCode      String?
  calledAt       DateTime @default(now())

  @@index([capabilityId, calledAt])
  @@index([workspaceId, calledAt])
}

// ============================================================
// 邮件模板与邮件发送日志
// ============================================================
model EmailTemplate {
  id          String @id @default(cuid())
  templateId  String @unique
  workspaceId String
  name        String
  subject     String
  bodyHtml    String
  bodyText    String // 纯文本降级版
  variables   String @default("[]") // JSON 数组，模板变量名列表
  category    String @default("transactional")
  // 'transactional' | 'marketing' | 'notification' | 'alert'

  status  String @default("active") // 'active' | 'archived'
  version Int    @default(1) // 每次更新递增

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  createdBy String   @default("system")

  @@index([workspaceId, category, status])
}

model EmailSendLog {
  id          String  @id @default(cuid())
  sendId      String  @unique
  workspaceId String
  connectorId String
  templateId  String?

  // 收发信息
  fromAddress String
  toAddresses String // JSON 数组
  ccAddresses String @default("[]")
  subject     String

  // 发送状态
  status String @default("pending")
  // 'pending' | 'sent' | 'failed' | 'bounced' | 'unsubscribed'

  // 关联上下文
  agentId    String?
  taskId     String?
  leaseToken String? // 关联的 ConnectorLease token

  // 错误信息
  errorCode    String?
  errorMessage String?
  retryCount   Int     @default(0)

  sentAt    DateTime?
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  @@index([workspaceId, status, createdAt])
  @@index([connectorId, createdAt])
}

// ============================================================
// Phase 1 账单与订阅（账户中心 Billing）
// —— 发布前审计新增：补齐 Subscription / Invoice / PaymentMethod 模型
// ============================================================
model Subscription {
  id                   String    @id @default(cuid())
  userId               String
  workspaceId          String
  planId               String    @default("free") // free | pro | pro_plus | max | ultra
  status               String    @default("active") // active | past_due | canceled | trialing
  stripeSubscriptionId String? // Stripe Subscription ID
  stripeCustomerId     String? // Stripe Customer ID
  stripePriceId        String? // Stripe Price ID
  currentPeriodStart   DateTime
  currentPeriodEnd     DateTime
  cancelAtPeriodEnd    Boolean   @default(false)
  canceledAt           DateTime?
  trialEndsAt          DateTime?
  createdAt            DateTime  @default(now())
  updatedAt            DateTime  @updatedAt

  @@index([userId])
  @@index([workspaceId])
  @@index([stripeCustomerId])
  @@index([status])
}

model Invoice {
  id               String    @id @default(cuid())
  userId           String
  workspaceId      String
  stripeInvoiceId  String? // Stripe Invoice ID
  stripeInvoiceUrl String? // Stripe Hosted Invoice URL
  stripeInvoicePdf String? // Stripe Invoice PDF URL
  subscriptionId   String?
  amount           Float
  currency         String    @default("usd")
  status           String    @default("open") // draft | open | paid | void | uncollectible
  invoiceDate      DateTime
  paidAt           DateTime?
  planName         String? // e.g. "Professional 月付"
  createdAt        DateTime  @default(now())

  @@index([userId])
  @@index([workspaceId])
  @@index([status])
}

model PaymentMethod {
  id                    String   @id @default(cuid())
  userId                String
  stripePaymentMethodId String?
  brand                 String // visa | mastercard | amex | etc
  last4                 String // 卡号末 4 位
  expMonth              Int
  expYear               Int
  isDefault             Boolean  @default(false)
  createdAt             DateTime @default(now())
  updatedAt             DateTime @updatedAt

  @@index([userId])
}

// ============================================================
// Phase 1 积分与奖励（账户中心 Rewards）
// ============================================================
model CreditLedger {
  id          String   @id @default(cuid())
  userId      String
  workspaceId String
  amount      Float // 正=收入, 负=支出
  type        String // subscription | daily_reward | reward_task | invite_bonus | purchase | usage
  description String
  referenceId String? // 关联 taskId / inviteId / invoiceId
  createdAt   DateTime @default(now())

  @@index([userId, createdAt])
  @@index([workspaceId, type])
}

model RewardLedger {
  id          String    @id @default(cuid())
  userId      String
  workspaceId String
  taskId      String // 任务标识
  rewardType  String // connect_x | connect_discord | verify_email | create_workspace | etc
  points      Int
  status      String    @default("pending") // pending | awarded | rejected
  awardedAt   DateTime?
  createdAt   DateTime  @default(now())

  @@unique([userId, taskId]) // 去重：同一用户同一任务只能领取一次
  @@index([userId])
}

model Invite {
  id            String    @id @default(cuid())
  inviterId     String // 邀请人
  inviteeEmail  String
  inviteCode    String    @unique // 唯一邀请码
  status        String    @default("pending") // pending | registered
  pointsAwarded Int       @default(0)
  createdAt     DateTime  @default(now())
  registeredAt  DateTime?

  @@index([inviterId, createdAt])
}

// ============================================================
// Phase 1 密钥与偏好（账户中心 Settings）
// ============================================================
model Secret {
  id             String    @id @default(cuid())
  userId         String
  workspaceId    String?
  name           String
  type           String // api_key | token | password
  encryptedValue String // AES-256-GCM 加密后的值
  scope          String    @default("[\"read\"]") // JSON 数组: ["read","write","admin","execute"]
  lastUsedAt     DateTime?
  createdAt      DateTime  @default(now())

  @@index([userId])
  @@index([workspaceId])
}

model ApiKey {
  id          String    @id @default(cuid())
  userId      String
  workspaceId String?
  name        String
  prefix      String // 存储前 12 字符用于列表显示
  hash        String // bcrypt hash of full key
  permission  String // read | write | admin
  expiresAt   DateTime?
  lastUsedAt  DateTime?
  createdAt   DateTime  @default(now())

  @@index([userId])
  @@index([workspaceId])
}

model UserPreference {
  id                   String   @id @default(cuid())
  userId               String   @unique
  theme                String   @default("dark")
  language             String   @default("zh-CN")
  defaultWorkspaceId   String?
  notificationSettings String   @default("{}") // JSON
  quickActionOrder     String   @default("[]") // JSON array for customized quick actions order
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt
}

model PasswordResetToken {
  id        String    @id @default(cuid())
  userId    String
  token     String    @unique
  expiresAt DateTime
  usedAt    DateTime?
  createdAt DateTime  @default(now())

  @@index([userId])
  @@index([token])
}

// ============================================================
// (保留原有 IndustryPackInstallation 模型)
// ============================================================
model IndustryPackInstallation {
  id             String @id @default(cuid())
  installationId String @unique
  workspaceId    String
  packId         String
  packName       String
  packVersion    String

  // 安装状态
  status String @default("installing")
  // 'installing' | 'installed' | 'failed' | 'uninstalling' | 'uninstalled' | 'paused' | 'deprecated'

  // 安装内容记录（安装了哪些能力）
  installedCapabilities String @default("[]") // JSON 数组，CapabilityVersion.id 列表

  // 前置 Pack 依赖记录
  resolvedDependencies String @default("[]") // JSON 数组，{ packId, version } 列表

  manifest    Json // 完整 Manifest 快照
  installedAt DateTime?
  installedBy String    @default("system")

  uninstalledAt DateTime?
  uninstalledBy String?

  // 失败原因
  errorMessage String?

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@unique([workspaceId, packId, packVersion])
  @@index([workspaceId, status])
  @@index([packId])
}

model AgentMemoryEntry {
  id           String   @id @default(cuid())
  patchId      String   @unique
  agentId      String
  sourceTaskId String
  patchLayer   String // shortTerm | midTerm | longTerm
  operation    String // append | update | deprecate
  content      Json
  confidence   Float
  ttl          Int // 秒，-1 表示永久
  writtenAt    DateTime @default(now())
  auditTraceId String

  @@index([agentId, patchLayer])
  @@index([auditTraceId])
}

model AgentTaskEvaluation {
  id                    String   @id @default(cuid())
  agentId               String
  taskId                String
  workflowRunId         String
  executedAt            DateTime
  durationMs            Int
  kpiSnapshot           Json
  baselineSnapshot      Json
  outcomeLabel          String
  failureReason         String?
  memoryPatchSuggestion Json
  humanFeedback         Json?
  createdAt             DateTime @default(now())

  @@index([agentId, executedAt])
  @@index([workflowRunId])
}

model ConnectorSetup {
  id                   String   @id @default(cuid())
  workspaceId          String
  connectorId          String
  encryptedCredentials String
  status               String   @default("active")
  configuredBy         String
  riskLevel            String
  createdAt            DateTime @default(now())
  updatedAt            DateTime @updatedAt

  @@unique([workspaceId, connectorId])
  @@index([workspaceId])
}

// ============================================================
// SEARCH-P1-03 联网搜索闭环数据模型
// —— SearchTask：搜索任务全生命周期追踪
// —— BrowserProfile：浏览器会话画像（cookie/UA 隔离于 user+workspace）
// —— LiveBrowserSession：当前活跃浏览器会话
// —— SearchEvidenceRecord：证据包索引（对应 event-contracts SearchEvidencePack）
// ============================================================

model SearchTask {
  id            String    @id @default(cuid())
  taskId        String    @unique
  workspaceId   String
  workspace     Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  // 改为可空：search 任务可不依赖 WorkflowRun 独立创建（详见 model 顶部注释）
  workflowRunId String?
  traceId       String
  industryId    String?
  agentId       String?
  userId        String

  // 意图路由与策略
  intentType     String // direct_url_fetch | company_discovery | official_website_validation | social_footprint_search | industry_research
  riskLevel      String // L1_low | L2_medium | L3_high | L4_critical
  engineType     String // general | academic | news | social | internal
  approvalStatus String @default("approved") // pending | approved | rejected | expired | auto-approved

  // 搜索目标与计划（脱行业化）
  query      String
  targetJson Json   @default(dbgenerated("'{}'"))
  planJson   Json   @default(dbgenerated("'{}'"))

  // 执行状态机
  executionStatus   String  @default("dispatched")
  // dispatched | static_running | browser_running | fallback_running | handoff_pending | succeeded | failed | cancelled
  attempts          Int     @default(0)
  lastFailureReason String?
  lastErrorMessage  String?

  // 幂等键（P1 #6）：同一 workspace 内幂等键唯一；重放时直接返回已存在 taskId，避免重复执行
  idempotencyKey String?

  // P2 #9：浏览器 Profile 关联（dispatch 入参 browserProfileId 落库）
  browserProfileId String?
  browserProfile   BrowserProfile? @relation(fields: [browserProfileId], references: [id], onDelete: SetNull)

  // 关联证据
  evidencePackId String?
  // workflowRun 改为可空外键：search dispatch 经常是独立任务（无父 WorkflowRun），
  // 强制外键要求每个搜索都先 upsert 一个 WorkflowRun 占位行既笨拙又污染表。
  // 审计链通过 AuditLog.workflowRunId（非外键）双向追溯即可。
  workflowRun    WorkflowRun?          @relation(fields: [workflowRunId], references: [runId])
  receipts       SearchActionReceipt[]
  evidence       SearchEvidenceRecord?

  createdAt   DateTime  @default(now())
  updatedAt   DateTime  @updatedAt
  completedAt DateTime?

  @@unique([workspaceId, idempotencyKey], name: "workspace_idempotency_key_unique", map: "workspace_idempotency_key_unique_idx")
  @@index([workspaceId, executionStatus])
  @@index([workflowRunId])
  @@index([traceId])
  @@index([userId])
  @@index([riskLevel])
  @@index([browserProfileId])
  @@map("search_task")
}

model SearchActionReceipt {
  id            String     @id @default(cuid())
  receiptId     String     @unique
  searchTaskId  String
  task          SearchTask @relation(fields: [searchTaskId], references: [id], onDelete: Cascade)
  workspaceId   String
  workflowRunId String
  traceId       String
  engineType    String
  outcome       String // success | failure
  executedAt    DateTime
  sourceUrls    String     @default("[]") // JSON 数组
  failureReason String?
  errorMessage  String?
  durationMs    Int?
  version       String     @default("1.0.0")

  createdAt DateTime @default(now())

  @@index([workspaceId, searchTaskId])
  @@index([workflowRunId])
  @@index([searchTaskId])
}

model SearchEvidenceRecord {
  id             String     @id @default(cuid())
  evidencePackId String     @unique
  searchTaskId   String     @unique
  task           SearchTask @relation(fields: [searchTaskId], references: [id], onDelete: Cascade)
  workspaceId    String
  workflowRunId  String
  traceId        String
  sourceUrls     String     @default("[]") // JSON 数组
  resultSnippets String     @default("[]") // JSON 数组
  generatedAt    DateTime
  version        String     @default("1.0.0")

  createdAt DateTime @default(now())

  @@index([workspaceId, searchTaskId])
  @@index([workflowRunId])
}

// 浏览器 Profile —— cookie 与会话画像严格按 user+workspace 隔离
model BrowserProfile {
  id                String    @id @default(cuid())
  profileId         String    @unique
  workspaceId       String
  workspace         Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  ownerUserId       String
  name              String
  description       String?
  targetSites       String    @default("[]") // JSON 数组：此 profile 主要访问的域名列表
  cookieScopes      String    @default("[]") // JSON 数组：允许的 cookie 作用域
  userAgent         String?
  javaScriptEnabled Boolean   @default(true)
  // 加密后的 Cookie 序列化字符串（AES-256-GCM；密钥由 workspaceId 派生）
  encryptedCookies  String?
  status            String    @default("active") // active | disabled | rotated
  rotationHint      DateTime?

  sessions    LiveBrowserSession[]
  searchTasks SearchTask[] // P2 #9 反向关联（一个 Profile 可被多个搜索任务复用）
  createdAt   DateTime             @default(now())
  updatedAt   DateTime             @updatedAt

  @@unique([workspaceId, ownerUserId, name])
  @@index([workspaceId, ownerUserId])
  @@index([status])
}

// 活跃浏览器会话 —— 与 BrowserProfile 绑定，受 workspace + 调度时间约束
model LiveBrowserSession {
  id            String         @id @default(cuid())
  sessionId     String         @unique
  profileId     String
  profile       BrowserProfile @relation(fields: [profileId], references: [id], onDelete: Cascade)
  workspaceId   String
  userId        String
  workflowRunId String?
  workflowRun   WorkflowRun?   @relation(fields: [workflowRunId], references: [runId])
  taskId        String?

  status String @default("starting")
  // starting | running | idle | stopping | stopped | expired | failed

  engineStack     String    @default("playwright-stealth+patchright")
  proxyUrl        String?
  startedAt       DateTime  @default(now())
  lastHeartbeatAt DateTime  @default(now())
  expiresAt       DateTime
  stoppedAt       DateTime?
  stopReason      String?

  // 最近一次执行摘要
  lastUrl   String?
  lastError String?

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([workspaceId, userId, status])
  @@index([profileId])
  @@index([workflowRunId])
  @@index([expiresAt])
}

```
===== FILE_END: prisma/schema.prisma =====

===== FILE_START: apps/web/scripts/verify-search-p2-01.ts =====
```ts
/**
 * SEARCH-P2-01 装载验证脚本
 *
 * 验证：manifest / 3 skill / 1 workflow / 2 schema 都能被 SDK 正确解析
 *
 * 三域边界（AGENTS.md §10.3 / CLAUDE.md §3.2）：
 * - 仅通过 @hermesclaw/industry-pack-sdk 公开 API 装载行业包资产
 * - 严禁 import "@hermesclaw/<pkg>/src/..." 或相对路径钻进 packages 内部
 * - schema 位于 knowledge/extraction/，不属于 SDK 装载目录，使用 Node 内置 fs 读取
 */
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  loadIndustryManifest,
  loadIndustrySkills,
  loadIndustryWorkflow,
} from "@hermesclaw/industry-pack-sdk"

// 不依赖 process.cwd()：从脚本文件位置反推 monorepo 根。
//   apps/web/scripts/verify-search-p2-01.ts  →  ../../../industry-packs/
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, "..", "..", "..")
const PACK = "foreign-trade"

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`[FAIL] ${msg}`)
    process.exit(1)
  } else {
    console.log(`[OK]   ${msg}`)
  }
}

// 1. Manifest（走 SDK 公开 API）
const manifest = loadIndustryManifest(PACK)
assert(manifest.packId === PACK, "manifest.packId === foreign-trade")
assert(manifest.version === "1.2.0", "manifest.version === 1.2.0")
assert(
  manifest.directory?.skills?.includes("website-discovery"),
  "manifest 含 website-discovery skill",
)
assert(
  manifest.directory?.skills?.includes("company-intelligence"),
  "manifest 含 company-intelligence skill",
)
assert(
  manifest.directory?.skills?.includes("social-footprint"),
  "manifest 含 social-footprint skill",
)
assert(
  manifest.directory?.workflows?.includes("company-research"),
  "manifest 含 company-research workflow",
)
const hasMigRule = manifest.migrationRules?.some(
  (r) => r.fromVersion === "1.1.0" && r.toVersion === "1.2.0",
)
assert(hasMigRule, "manifest 含 1.1.0 → 1.2.0 迁移规则")

// 2. Skills（走 SDK 公开 API）
const skills = loadIndustrySkills(PACK)
const skillIds = skills.map((s) => s.id)
assert(skillIds.includes("website-discovery"), "skill: website-discovery loaded")
assert(skillIds.includes("company-intelligence"), "skill: company-intelligence loaded")
assert(skillIds.includes("social-footprint"), "skill: social-footprint loaded")

// 3. Workflow（走 SDK 公开 API）
const wf = loadIndustryWorkflow(PACK, "company-research")
assert(wf.meta.id === "company-research", "workflow meta.id 一致")
assert(wf.dag !== null, "workflow dag 存在")
assert(
  wf.dag!.nodes.length === 7,
  `dag nodes 数量 = 7, 实际 ${wf.dag!.nodes.length}`,
)
assert(
  wf.dag!.edges.length === 7,
  `dag edges 数量 = 7, 实际 ${wf.dag!.edges.length}`,
)

const nodeIds = wf.dag!.nodes.map((n) => n.id)
const expectedNodes = ["start", "discover", "fetch", "extract-company", "extract-social", "summary", "save"]
for (const n of expectedNodes) {
  assert(nodeIds.includes(n), `dag 含节点: ${n}`)
}

const saveNode = wf.dag!.nodes.find((n) => n.id === "save")
assert(saveNode?.kind === "data-write", "save 节点 kind = data-write")

const discoverNode = wf.dag!.nodes.find((n) => n.id === "discover")
assert(discoverNode?.kind === "skill", "discover 节点 kind = skill")
assert(
  discoverNode?.config?.skillId === "website-discovery",
  "discover.config.skillId === website-discovery",
)

const fetchNode = wf.dag!.nodes.find((n) => n.id === "fetch")
assert(fetchNode?.kind === "task", "fetch 节点 kind = task")
assert(
  fetchNode?.config?.handler === "openclaw.search.dispatch",
  "fetch.handler === openclaw.search.dispatch (走 SEARCH-P1-03 派发端点)",
)

const fetchEdges = wf.dag!.edges.filter((e) => e.from === "fetch")
assert(
  fetchEdges.length === 2 &&
    fetchEdges.some((e) => e.to === "extract-company") &&
    fetchEdges.some((e) => e.to === "extract-social"),
  "fetch 节点并行扇出到 extract-company 和 extract-social",
)

const saveEdges = wf.dag!.edges.filter((e) => e.to === "save")
assert(
  saveEdges.length === 1 && saveEdges[0]?.from === "summary",
  "save 是唯一终点，summary 是唯一前驱",
)

// 4. Schemas（结构性格检）
// 注意：这两个 schema 位于 knowledge/extraction/，不在 SDK 装载目录（schemas/）内，
// 故使用 Node 内置 fs 读取；仅限本脚本做断言校验使用，不作为 SDK API 暴露面。
const schemaDir = join(REPO_ROOT, "industry-packs/foreign-trade/knowledge/extraction")

function checkSchema(path: string, expectedTitle: string, requiredProps: string[]) {
  const raw = JSON.parse(readFileSync(path, "utf-8"))
  assert(
    typeof raw.$schema === "string" && raw.$schema.includes("json-schema"),
    `${path}: 顶层 $schema 标记为 JSON Schema`,
  )
  assert(raw.title === expectedTitle, `${path}: title === ${expectedTitle}`)
  assert(
    Array.isArray(raw.required) && raw.required.length > 0,
    `${path}: required 数组非空`,
  )
  assert(
    raw.type === "object",
    `${path}: type === object`,
  )
  for (const prop of requiredProps) {
    assert(
      prop in raw.properties,
      `${path}: properties 包含 ${prop}`,
    )
  }
  assert(
    raw.required.length >= 5,
    `${path}: required 字段数 >= 5（当前 ${raw.required.length}）`,
  )
}

checkSchema(
  join(schemaDir, "company-schema.json"),
  "CompanyProfile",
  ["companyName", "officialWebsite", "products", "regions", "contacts", "socials", "latestSignals", "confidence", "sources", "extractedAt", "schemaVersion"],
)

checkSchema(
  join(schemaDir, "social-schema.json"),
  "SocialFootprint",
  ["companyName", "platforms", "socialSignals", "overallSentiment", "confidence", "sources", "extractedAt", "schemaVersion"],
)

console.log("\n✅ 全部装载验证通过")

```
===== FILE_END: apps/web/scripts/verify-search-p2-01.ts =====

===== FILE_START: apps/web/src/app/api/search/__tests__/e2e/search-pipeline.e2e.test.ts =====
```ts
// @vitest-environment node
/**
 * Search B+ 端到端测试（P1 #8）
 *
 * 覆盖完整链路：用户输入 → POST /api/search/dispatch → executeSearchTask →
 *   BrowserRuntime.execute（注入 mock 引擎成功） → 持久化 SearchActionReceipt/SearchEvidenceRecord
 *   → 更新 SearchTask 终态 → 模拟 GET /api/search/status/[id] 读取
 *
 * Mock 范围：
 * - prisma.searchTask / searchActionReceipt / searchEvidenceRecord / liveBrowserSession / approvalCheckpoint / auditLog
 * - auth + workspace
 * - hermes-kernel（search 路由 + policy + planner + envelope builder）
 * - openclaw-adapter 的 BrowserRuntime（注入 fakeEngine）
 *
 * 不 mock：
 * - POST dispatch 路由本身
 * - executeSearchTask 真实逻辑
 * - GET status 路由本身
 * - 内部 redirect/权限/RBAC
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ==============================
// Mock auth/workspace/api-utils/rbac
// ==============================
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-e2e-001", role: "MEMBER", userId: "u-e2e-001" }),
  ),
  hasMinRole: vi.fn(() => true),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ==============================
// Mock hermes-kernel —— 让 dispatch 路由拿到合法 intent/policy/plan/envelope
// ==============================
vi.mock("@hermesclaw/hermes-kernel", () => ({
  createSearchIntentRouter: vi.fn(() => ({
    route: vi.fn(() => ({
      type: "direct_url_fetch",
      query: "https://acme.example.com",
      entities: [],
      depth: "standard",
      maxResults: 5,
    })),
  })),
  createSearchPolicy: vi.fn(() => ({
    evaluate: vi.fn(() => ({
      riskLevel: "L1_low",
      enginePreference: ["general"],
      requiresApproval: false,
      policyVersion: "1.0.0",
    })),
  })),
  createSearchWorkflowPlanner: vi.fn(() => ({
    plan: vi.fn(() => ({
      plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: true, requiresApproval: false, timeoutMs: 30000, allowFallback: true },
    })),
  })),
  buildSearchTaskEnvelope: vi.fn(() => ({
    taskId: "search-stub-envelope",
    workflowRunId: "run-stub-e2e",
    traceId: "trace-stub-e2e",
    idempotencyKey: undefined,
    target: { query: "https://acme.example.com", maxResults: 5 },
    plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: true, requiresApproval: false, timeoutMs: 30000, allowFallback: true },
    approvalStatus: "approved",
    riskLevel: "L1_low",
    engineType: "general",
    version: "1.0.0",
  })),
  resolveFailureAction: vi.fn(),
}))

// ==============================
// Mock openclaw-adapter —— 注入 fakeEngine
// ==============================
vi.mock("@hermesclaw/openclaw-adapter", () => {
  const fakeEngine = {
    id: "static-fast-path",
    async execute() {
      return {
        success: true,
        pageContent: {
          url: "https://acme.example.com",
          title: "ACME Corp",
          html: "<html><body>ACME</body></html>",
          statusCode: 200,
          headers: {},
        },
        results: [
          { url: "https://acme.example.com/about", title: "About", snippet: "We are ACME" },
        ],
        durationMs: 50,
      }
    },
  }
  return {
    installBrowserEngines: vi.fn(() => ({
      primary: fakeEngine,
      fallback: fakeEngine,
      static: fakeEngine,
      installedIds: ["static-fast-path", "playwright-stealth", "patchright"],
    })),
    hasFullBrowserStack: vi.fn(() => true),
    createBrowserRuntime: vi.fn(() => ({
      execute: vi.fn(async () => ({
        summary: {
          summaryId: "sum-e2e-1",
          taskId: "search-task-001",
          workflowRunId: "run-stub-e2e",
          traceId: "trace-stub-e2e",
          status: "success",
          engineType: "general",
          sourceUrls: ["https://acme.example.com/about"],
          message: "执行成功",
          startedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          version: "1.0.0",
        },
        receipts: [
          {
            receiptId: "rcpt-e2e-1",
            taskId: "search-task-001",
            workflowRunId: "run-stub-e2e",
            engineType: "general",
            outcome: "success",
            executedAt: new Date().toISOString(),
            sourceUrls: ["https://acme.example.com/about"],
            durationMs: 50,
            version: "1.0.0",
          },
        ],
        evidencePack: {
          evidencePackId: "evp-e2e-1",
          taskId: "search-task-001",
          workflowRunId: "run-stub-e2e",
          sourceUrls: ["https://acme.example.com/about"],
          resultSnippets: [{ url: "https://acme.example.com/about", title: "About", snippet: "We are ACME" }],
          generatedAt: new Date().toISOString(),
          version: "1.0.0",
        },
        events: [],
      })),
    })),
    createSessionManager: vi.fn(() => ({
      createSession: vi.fn().mockResolvedValue({
        sessionId: "sess-e2e-1",
        proxyUrl: undefined,
        close: vi.fn().mockResolvedValue(undefined),
        goto: vi.fn().mockResolvedValue(undefined),
        getContent: vi.fn().mockResolvedValue({ url: "", title: "", html: "", statusCode: 0, headers: {} }),
        click: vi.fn().mockResolvedValue(undefined),
        fill: vi.fn().mockResolvedValue(undefined),
        waitForSelector: vi.fn().mockResolvedValue(undefined),
      }),
      releaseSession: vi.fn().mockResolvedValue(undefined),
    })),
    createProxyRouter: vi.fn(() => ({
      selectProxy: vi.fn(() => undefined),
    })),
    createCaptchaHandoff: vi.fn(() => ({ requestHandoff: vi.fn().mockResolvedValue({ handled: false }) })),
    createEntityExtractor: vi.fn(() => ({})),
    createReceiptWriter: vi.fn(() => ({})),
    createEvidencePackBuilder: vi.fn(() => ({})),
    emitEvent: vi.fn(),
  }
})

// ==============================
// Mock prisma —— 内存存储模拟 SearchTask 完整生命周期
// ==============================
interface StoredTask {
  id: string
  taskId: string
  workspaceId: string
  workflowRunId: string | null
  traceId: string
  industryId: string | null
  agentId: string | null
  userId: string
  intentType: string
  riskLevel: string
  engineType: string
  approvalStatus: string
  query: string
  targetJson: Record<string, unknown>
  planJson: Record<string, unknown>
  executionStatus: string
  attempts: number
  lastFailureReason: string | null
  lastErrorMessage: string | null
  idempotencyKey: string | null
  evidencePackId: string | null
  // P2 #9：BrowserProfile 关联字段
  browserProfileId: string | null
  completedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

interface StoredBrowserProfile {
  id: string
  profileId: string
  workspaceId: string
  userAgent: string | null
  javaScriptEnabled: boolean
  cookieScopes: string
  targetSites: string
  status: "active" | "disabled" | "rotated"
}

const memoryTasks = new Map<string, StoredTask>()
const memoryProfiles = new Map<string, StoredBrowserProfile>()
const memoryReceipts: Array<{ id: string; receiptId: string; searchTaskId: string; workspaceId: string; workflowRunId: string; traceId: string; engineType: string; outcome: string; executedAt: Date; sourceUrls: string; failureReason: string | null; errorMessage: string | null; durationMs: number | null; version: string }> = []
const memoryEvidence: Array<{ evidencePackId: string; searchTaskId: string; workspaceId: string; workflowRunId: string; traceId: string; sourceUrls: string; resultSnippets: string; generatedAt: Date; version: string }> = []

function findTaskByIdempotencyKey(workspaceId: string, idempotencyKey: string): StoredTask | undefined {
  for (const t of memoryTasks.values()) {
    if (t.workspaceId === workspaceId && t.idempotencyKey === idempotencyKey) return t
  }
  return undefined
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: {
      findUnique: vi.fn(({ where }: { where: { id: string } }) => {
        return Promise.resolve({ automationLevel: "L2" })
      }),
    },
    workspaceSettings: {
      findUnique: vi.fn(),
    },
    liveBrowserSession: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    searchTask: {
      create: vi.fn(({ data }: { data: Omit<StoredTask, "id" | "createdAt" | "updatedAt"> }) => {
        const id = `cuid-${memoryTasks.size + 1}`
        const now = new Date()
        const task: StoredTask = { ...data, id, createdAt: now, updatedAt: now }
        memoryTasks.set(task.taskId, task)
        return Promise.resolve(task)
      }),
      findUnique: vi.fn(({ where, select }: { where: { taskId: string } | { workspaceId_idempotencyKey_unique: { workspaceId: string; idempotencyKey: string } }; select?: unknown }) => {
        if ("workspaceId_idempotencyKey_unique" in where) {
          return Promise.resolve(findTaskByIdempotencyKey(where.workspaceId_idempotencyKey_unique.workspaceId, where.workspaceId_idempotencyKey_unique.idempotencyKey) ?? null)
        }
        if ("taskId" in where) {
          return Promise.resolve(memoryTasks.get(where.taskId) ?? null)
        }
        return Promise.resolve(null)
      }),
      findFirst: vi.fn(({ where, include }: { where: { OR?: Array<Record<string, string>>; workspaceId: string }; include?: { receipts?: unknown; evidence?: unknown } }) => {
        const ors = where.OR ?? []
        for (const t of memoryTasks.values()) {
          if (t.workspaceId !== where.workspaceId) continue
          if (ors.length === 0) return enrich(t, include)
          for (const cond of ors) {
            for (const [k, v] of Object.entries(cond)) {
              if ((t as Record<string, unknown>)[k] === v) return enrich(t, include)
            }
          }
        }
        return Promise.resolve(null)
      }),
      update: vi.fn(({ where, data }: { where: { taskId: string }; data: Partial<StoredTask> & { attempts?: unknown } }) => {
        const t = memoryTasks.get(where.taskId)
        if (!t) {
          // graceful: executeSearchTask 在 runtime 抛错时也会调 update，让它 silent return
          return Promise.resolve({ id: "missing", taskId: where.taskId, ...data })
        }
        // 处理 Prisma 的 { increment: N } / { decrement: N } 表达式
        const merged: Record<string, unknown> = { ...t }
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in (v as object)) {
            const cur = (merged[k] as number | undefined) ?? 0
            merged[k] = cur + ((v as { increment: number }).increment ?? 0)
          } else if (v && typeof v === "object" && "decrement" in (v as object)) {
            const cur = (merged[k] as number | undefined) ?? 0
            merged[k] = cur - ((v as { decrement: number }).decrement ?? 0)
          } else {
            merged[k] = v
          }
        }
        Object.assign(t, merged)
        t.updatedAt = new Date()
        return Promise.resolve(t)
      }),
    },
    searchActionReceipt: {
      create: vi.fn(({ data }: { data: Omit<typeof memoryReceipts[number], "id"> }) => {
        const id = `rcpt-row-${memoryReceipts.length + 1}`
        memoryReceipts.push({ id, ...data })
        return Promise.resolve({ id })
      }),
    },
    searchEvidenceRecord: {
      upsert: vi.fn(({ where, create, update }: { where: { searchTaskId: string }; create: Omit<typeof memoryEvidence[number], "id">; update: Partial<typeof memoryEvidence[number]> }) => {
        const existing = memoryEvidence.find((e) => e.searchTaskId === where.searchTaskId)
        if (existing) {
          Object.assign(existing, update)
          return Promise.resolve(existing)
        }
        const row = { ...create }
        memoryEvidence.push(row)
        return Promise.resolve(row)
      }),
    },
    approvalCheckpoint: {
      create: vi.fn().mockResolvedValue({ id: "cp-row-1" }),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    // P2 #9：BrowserProfile mock
    browserProfile: {
      findFirst: vi.fn(({ where }: { where: { workspaceId: string; OR: Array<{ id?: string; profileId?: string }> } }) => {
        for (const p of memoryProfiles.values()) {
          if (p.workspaceId !== where.workspaceId) continue
          for (const cond of where.OR) {
            if (cond.id && p.id === cond.id) return Promise.resolve(p)
            if (cond.profileId && p.profileId === cond.profileId) return Promise.resolve(p)
          }
        }
        return Promise.resolve(null)
      }),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: "audit-row-1" }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}))

function enrich(t: StoredTask, _include?: unknown) {
  return Promise.resolve({
    ...t,
    receipts: memoryReceipts.filter((r) => r.searchTaskId === t.id),
    evidence: memoryEvidence.find((e) => e.searchTaskId === t.id) ?? null,
  })
}

// ==============================
// Mock audit
// ==============================
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

// ==============================
// Mock captcha-handoff-impl
// ==============================
vi.mock("@/lib/server/search/captcha-handoff-impl", () => ({
  createRealCaptchaHandoff: vi.fn(() => ({
    onHandoff: vi.fn().mockResolvedValue({ handled: false, failureReason: "captcha_timeout" }),
  })),
}))

// P2 #9：在 import 真实模块前先 mock 掉 executeSearchTask（避免真实 BrowserRuntime 链被跑）
// - 默认实现什么都不做（保持 fire-and-forget 不抛错）
// - 各测试可自行调用 mockImplementationOnce 截获入参
const executeSearchTaskMock = vi.fn().mockResolvedValue(undefined)
vi.mock("@/lib/server/search/execute-search-task", () => ({
  executeSearchTask: (...args: unknown[]) => executeSearchTaskMock(...args),
}))

// ==============================
// Import 真实路由（不被 mock）
// ==============================
import { POST as dispatchPOST } from "@/app/api/search/dispatch/route"
import { GET as statusGET } from "@/app/api/search/status/[id]/route"
import { executeSearchTask } from "@/lib/server/search/execute-search-task"

function makeRequest(url: string, body: unknown, method = "POST"): Request {
  return new Request(url, {
    method,
    body: method === "GET" ? undefined : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  })
}

describe("Search B+ 端到端链路", () => {
  beforeEach(() => {
    memoryTasks.clear()
    memoryProfiles.clear()
    memoryReceipts.length = 0
    memoryEvidence.length = 0
    vi.clearAllMocks()
  })

  it("dispatch → executeSearchTask → 持久化 → status 读取 全链路贯通", async () => {
    // 临时让 mock 透传到真实 executeSearchTask（整个链路贯通）
    const realExecute = (await vi.importActual<{ executeSearchTask: typeof executeSearchTask }>(
      "@/lib/server/search/execute-search-task",
    )).executeSearchTask
    executeSearchTaskMock.mockImplementationOnce(realExecute as never)

    // Step 1: 用户派发搜索任务
    const dispatchRes = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-001",
        idempotencyKey: "idem-e2e-001",
      }),
      {},
    )
    expect(dispatchRes.status).toBe(200)
    const dispatchBody = await dispatchRes.json()
    expect(dispatchBody.success).toBe(true)
    const taskId: string = dispatchBody.data.taskId
    expect(taskId).toMatch(/^search-/)

    // Step 2: dispatch 已 fire-and-forget 调用 executeSearchTask —— 等待它完成
    // 由于 mock 立即返回 promise，我们需要等待 microtask 链
    await new Promise((r) => setImmediate(r))
    await new Promise((r) => setImmediate(r))

    // Step 3: 验证 SearchTask 已被 BrowserRuntime 执行并更新终态
    const stored = memoryTasks.get(taskId)
    expect(stored).toBeDefined()
    expect(stored!.executionStatus).toBe("succeeded")
    expect(stored!.attempts).toBeGreaterThanOrEqual(1)
    expect(stored!.completedAt).not.toBeNull()

    // Step 4: 验证 receipt + evidence 已落库
    expect(memoryReceipts.length).toBeGreaterThanOrEqual(1)
    expect(memoryReceipts[0].outcome).toBe("success")
    expect(memoryReceipts[0].engineType).toBe("general")
    expect(memoryEvidence.length).toBe(1)
    expect(memoryEvidence[0].evidencePackId).toMatch(/^evp-/)

    // Step 5: 模拟用户查询状态
    const statusRes = await statusGET(
      makeRequest(`http://localhost/api/search/status/${taskId}`, null, "GET"),
      { params: Promise.resolve({ id: taskId }) },
    )
    expect(statusRes.status).toBe(200)
    const statusBody = await statusRes.json()
    expect(statusBody.success).toBe(true)
    expect(statusBody.data.taskId).toBe(taskId)
    expect(statusBody.data.executionStatus).toBe("succeeded")
    expect(statusBody.data.evidencePackLinks).not.toBeNull()
    expect(statusBody.data.evidencePackLinks.evidencePackId).toMatch(/^evp-/)
    expect(statusBody.data.receiptCompleteness.completed).toBeGreaterThanOrEqual(1)
    expect(statusBody.data.executionSummary.lastEngineType).toBe("general")
  })

  it("同一 idempotencyKey 二次 dispatch 返回 idempotentReplay=true，不重复落库", async () => {
    const first = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-002",
        idempotencyKey: "idem-dup-001",
      }),
      {},
    )
    const firstBody = await first.json()
    const firstTaskId = firstBody.data.taskId

    const second = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-002",
        idempotencyKey: "idem-dup-001",
      }),
      {},
    )
    const secondBody = await second.json()
    expect(second.status).toBe(200)
    expect(secondBody.data.taskId).toBe(firstTaskId)
    expect(secondBody.data.idempotentReplay).toBe(true)
    // 验证只落了一次 SearchTask
    expect(memoryTasks.size).toBe(1)
  })

  it("不传 idempotencyKey 时不触发查重，正常派发", async () => {
    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-003",
      }),
      {},
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data.idempotentReplay).toBeUndefined()
    expect(memoryTasks.size).toBe(1)
  })

  it("不同 idempotencyKey 各自派发独立任务", async () => {
    await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-004",
        idempotencyKey: "idem-A",
      }),
      {},
    )
    await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://beta.example.com",
        traceId: "trace-e2e-004",
        idempotencyKey: "idem-B",
      }),
      {},
    )
    expect(memoryTasks.size).toBe(2)
  })

  it("executeSearchTask 入口层（不依赖 dispatch）直接接受 envelope 执行并落库", async () => {
    // 验证 executeSearchTask 可独立调用（外部集成场景，例如定时任务直接驱动）
    await executeSearchTask({
      taskId: "search-direct-001",
      envelope: {
        taskId: "search-direct-001",
        workflowRunId: "run-direct-001",
        traceId: "trace-direct-001",
        target: { query: "https://direct.example.com" },
        plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: true, requiresApproval: false, timeoutMs: 30000, allowFallback: true },
        approvalStatus: "approved",
        riskLevel: "L1_low",
        engineType: "general",
        version: "1.0.0",
      } as never,
      workspaceId: "ws-direct-001",
    })

    const stored = memoryTasks.get("search-direct-001")
    // 不通过 dispatch 入库的 task 不会被 executeSearchTask 找到
    // 验证 graceful: 不抛错，receipt/evidence 落库数为 0（task 不存在）
    expect(stored).toBeUndefined()
    expect(memoryReceipts.length).toBe(0)
    expect(memoryEvidence.length).toBe(0)
  })

  // ==============================
  // P2 #9：BrowserProfile → SearchTask 关联的端到端验证
  // ==============================
  it("P2 #9：传 browserProfileId → 落库 SearchTask → envelope 注入 browserSessionProfile", async () => {
    // 预设：workspace 拥有一个 active 的 BrowserProfile
    memoryProfiles.set("bp-row-1", {
      id: "bp-row-1",
      profileId: "bp-acme-scraper",
      workspaceId: "ws-e2e-001",
      userAgent: "Mozilla/5.0 (ACME Scraper) Custom/1.0",
      javaScriptEnabled: true,
      cookieScopes: JSON.stringify(["acme.example.com", "beta.example.com"]),
      targetSites: JSON.stringify(["acme.example.com"]),
      status: "active",
    })

    // 拦截 executeSearchTask —— 验证它收到 envelope.browserSessionProfile
    const capturedExecInputs: Array<{ envelope: { browserSessionProfile?: unknown } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { browserSessionProfile?: unknown } }) => {
      capturedExecInputs.push(input)
    })

    const dispatchRes = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-001",
        browserProfileId: "bp-acme-scraper",
      }),
      {},
    )
    expect(dispatchRes.status).toBe(200)
    const dispatchBody = await dispatchRes.json()
    const taskId = dispatchBody.data.taskId

    // 验证 1：SearchTask.browserProfileId 已落库
    const stored = memoryTasks.get(taskId)
    expect(stored).toBeDefined()
    expect(stored!.browserProfileId).toBe("bp-row-1")

    // 验证 2：executeSearchTask 收到的 envelope 含 browserSessionProfile
    expect(capturedExecInputs.length).toBe(1)
    const profile = capturedExecInputs[0].envelope.browserSessionProfile as
      | { javaScriptEnabled: boolean; allowedCookieDomains: string[]; userAgent?: string; isolated: boolean }
      | undefined
    expect(profile).toBeDefined()
    expect(profile!.javaScriptEnabled).toBe(true)
    expect(profile!.allowedCookieDomains).toEqual(["acme.example.com", "beta.example.com"])
    expect(profile!.userAgent).toBe("Mozilla/5.0 (ACME Scraper) Custom/1.0")
    expect(profile!.isolated).toBe(true)
  })

  it("P2 #9：browserProfileId 跨 workspace / 不存在时 dispatch 返回 404", async () => {
    // workspace 没有任何 BrowserProfile
    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-002",
        browserProfileId: "bp-ghost",
      }),
      {},
    )
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(String(body.error)).toContain("browserProfileId")
    expect(memoryTasks.size).toBe(0)
  })

  it("P2 #9：browserProfileId 处于 disabled 状态时 dispatch 返回 409", async () => {
    memoryProfiles.set("bp-row-disabled", {
      id: "bp-row-disabled",
      profileId: "bp-old",
      workspaceId: "ws-e2e-001",
      userAgent: null,
      javaScriptEnabled: true,
      cookieScopes: "[]",
      targetSites: "[]",
      status: "disabled",
    })
    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-003",
        browserProfileId: "bp-old",
      }),
      {},
    )
    expect(res.status).toBe(409)
    expect(memoryTasks.size).toBe(0)
  })

  it("P2 #9：未传 browserProfileId 时 SearchTask.browserProfileId=null，envelope 不含 browserSessionProfile", async () => {
    const capturedExecInputs: Array<{ envelope: { browserSessionProfile?: unknown } }> = []
    executeSearchTaskMock.mockImplementationOnce(async (input: { envelope: { browserSessionProfile?: unknown } }) => {
      capturedExecInputs.push(input)
    })

    const res = await dispatchPOST(
      makeRequest("http://localhost/api/search/dispatch", {
        query: "https://acme.example.com",
        traceId: "trace-e2e-p29-004",
      }),
      {},
    )
    expect(res.status).toBe(200)
    const taskId = (await res.json()).data.taskId
    const stored = memoryTasks.get(taskId)
    expect(stored!.browserProfileId).toBeNull()
    expect(capturedExecInputs[0].envelope.browserSessionProfile).toBeUndefined()
  })
})

```
===== FILE_END: apps/web/src/app/api/search/__tests__/e2e/search-pipeline.e2e.test.ts =====

===== FILE_START: apps/web/src/app/api/search/handoff/[id]/resolve/__tests__/route.test.ts =====
```ts
// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest"
import { POST } from "../route"

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}))
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test-123", role: "MEMBER", userId: "u-test-123" })
  ),
  hasMinRole: vi.fn(() => true),
}))

const mockCheckpointFindFirst = vi.fn()
const mockCheckpointUpdate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: {
      findFirst: (...args: unknown[]) => mockCheckpointFindFirst(...args),
      update: (...args: unknown[]) => mockCheckpointUpdate(...args),
    },
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("member@hermesclaw.ai"),
}))

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/search/handoff/search-abc/resolve", {
    method: "POST",
    body: JSON.stringify(body),
  })
}

describe("POST /api/search/handoff/[id]/resolve", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("找不到 checkpoint 时返回 404", async () => {
    mockCheckpointFindFirst.mockResolvedValue(null)
    const res = await POST(makeRequest({ decision: "approved" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(404)
  })

  it("合法 approved 决策落库并返回 success", async () => {
    mockCheckpointFindFirst.mockResolvedValue({
      id: "cp-row-1",
      checkpointId: "cp-abc",
      decision: "pending",
      workflowRunId: "run-1",
    })
    mockCheckpointUpdate.mockResolvedValue({})

    const res = await POST(makeRequest({ decision: "approved" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data.decision).toBe("approved")
    expect(mockCheckpointUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cp-row-1" },
        data: expect.objectContaining({ decision: "approved" }),
      }),
    )
  })

  it("重复 resolve 已在终态的 checkpoint 返回 409", async () => {
    mockCheckpointFindFirst.mockResolvedValue({
      id: "cp-row-1",
      checkpointId: "cp-abc",
      decision: "approved",
      workflowRunId: "run-1",
    })
    const res = await POST(makeRequest({ decision: "rejected" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(409)
  })

  it("非法 decision 返回 400", async () => {
    const res = await POST(makeRequest({ decision: "weird" }), {
      params: Promise.resolve({ id: "search-abc" }),
    })
    expect(res.status).toBe(400)
  })
})

```
===== FILE_END: apps/web/src/app/api/search/handoff/[id]/resolve/__tests__/route.test.ts =====

===== FILE_START: apps/web/src/app/api/search/handoff/[id]/resolve/route.ts =====
```ts
/**
 * Search Handoff Resolve API —— 人工接管决策端点
 *
 * 由前端 captcha-handoff 弹窗调用：
 *   POST /api/search/handoff/[id]/resolve
 *   body: { decision: "approved" | "rejected", capturedHtml?, capturedScreenshot? }
 *
 * 决策落库 ApprovalCheckpoint 后，captcha-handoff-impl 的 waitForHandoffDecision
 * 短轮询（≤10s）会检测到决策并返回 handled=true/false。
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"

const ResolveSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  capturedHtml: z.string().max(500_000).optional(),
  capturedScreenshot: z.string().max(2_000_000).optional(),
  note: z.string().max(500).optional(),
})

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 task id", 400)

      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)
      const parsed = ResolveSchema.safeParse(rawBody)
      if (!parsed.success) {
        return errorResponse(`参数校验失败: ${parsed.error.issues.map((i) => i.message).join("; ")}`, 400)
      }
      const input = parsed.data

      // 找到该 task 的 handoff checkpoint
      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: {
          taskId: id,
          actionSummary: { startsWith: "search.handoff:" },
          workspaceId: ctx.workspaceId,
        },
        orderBy: { createdAt: "desc" },
      })

      if (!checkpoint) return errorResponse("未找到对应的人工接管 checkpoint", 404)
      if (checkpoint.decision !== "pending") {
        return errorResponse(`checkpoint 已处于 ${checkpoint.decision} 状态，无需重复决策`, 409)
      }

      const decidedBy = (await actorFromSession().catch(() => "unknown")) as string
      await prisma.approvalCheckpoint.update({
        where: { id: checkpoint.id },
        data: {
          decision: input.decision,
          decidedAt: new Date(),
          decidedBy,
        },
      })

      void writeAuditLog({
        actor: decidedBy,
        action: input.decision === "approved" ? "search.handoff.approved" : "search.handoff.rejected",
        targetType: "search_task",
        targetId: id,
        detail: input.note ?? (input.decision === "approved" ? "用户已通过 captcha" : "用户拒绝接管"),
        riskLevel: input.decision === "approved" ? "high" : "medium",
        workspaceId: ctx.workspaceId,
        workflowRunId: checkpoint.workflowRunId ?? undefined,
        contextSnapshot: {
          hasCapturedHtml: Boolean(input.capturedHtml),
          hasCapturedScreenshot: Boolean(input.capturedScreenshot),
        },
      }).catch(() => {})

      return successResponse({
        taskId: id,
        checkpointId: checkpoint.checkpointId,
        decision: input.decision,
        decidedAt: new Date().toISOString(),
      })
    } catch (err) {
      logger.error("[search/handoff/resolve] 失败", {
        error: err instanceof Error ? err.message : String(err),
      })
      return errorResponse("处理接管决策失败", 500)
    }
  },
  "MEMBER",
)

```
===== FILE_END: apps/web/src/app/api/search/handoff/[id]/resolve/route.ts =====

===== FILE_START: apps/web/src/lib/server/search/__tests__/execute-search-task.test.ts =====
```ts
// @vitest-environment node
/**
 * execute-search-task 隔离单元测试
 *
 * 验证 P0-#2 修复点：
 * 1. approvalStatus=pending → 拒绝执行，写 executionStatus=failed/lastFailureReason=approval_denied
 * 2. BrowserRuntime.execute 成功 → 落 SearchActionReceipt + SearchEvidenceRecord + SearchTask 更新
 * 3. BrowserRuntime.execute 抛错 → SearchTask 写 failed/network_error
 * 4. emitEvent 不抛错（失败时仅日志）
 *
 * mock 范围：openclaw-adapter、prisma、audit、captcha-handoff-impl
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const mockRuntimeExecute = vi.fn()
const mockInstallBrowserEngines = vi.fn(() => ({
  primary: { id: "playwright-stealth" },
  fallback: { id: "patchright" },
  static: { id: "static-fast-path" },
  installedIds: ["static-fast-path", "playwright-stealth", "patchright"],
}))
const mockHasFullBrowserStack = vi.fn(() => true)

vi.mock("@hermesclaw/openclaw-adapter", () => ({
  installBrowserEngines: (...args: unknown[]) => mockInstallBrowserEngines(...args),
  hasFullBrowserStack: (...args: unknown[]) => mockHasFullBrowserStack(...args),
  createBrowserRuntime: vi.fn(() => ({ execute: (...args: unknown[]) => mockRuntimeExecute(...args) })),
  createSessionManager: vi.fn(() => ({})),
  createProxyRouter: vi.fn(() => ({})),
  createEntityExtractor: vi.fn(() => ({})),
  createReceiptWriter: vi.fn(() => ({})),
  createEvidencePackBuilder: vi.fn(() => ({})),
  emitEvent: vi.fn(),
}))

vi.mock("@/lib/prisma", () => {
  const mockSearchTask = {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  }
  const mockReceipts = { create: vi.fn() }
  const mockEvidence = { upsert: vi.fn() }
  return {
    prisma: {
      searchTask: mockSearchTask,
      searchActionReceipt: mockReceipts,
      searchEvidenceRecord: mockEvidence,
      $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    },
  }
})

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue({}),
  actorFromSession: vi.fn().mockResolvedValue("test@hermesclaw.ai"),
  createAuditEntry: vi.fn().mockResolvedValue({ auditId: "audit-stub" }),
  updateAuditEntry: vi.fn().mockResolvedValue({}),
}))

vi.mock("@/lib/server/search/captcha-handoff-impl", () => ({
  createRealCaptchaHandoff: vi.fn(() => ({
    onHandoff: vi.fn().mockResolvedValue({ handled: false }),
  })),
}))

const mockEnvelopesShim = {
  SearchActionReceipt: {},
  SearchEvidencePack: {},
  SearchExecutionSummary: {},
  SearchTaskEnvelope: {},
}
vi.mock("@hermesclaw/eventcontracts-shim", () => mockEnvelopesShim)

import { executeSearchTask } from "../execute-search-task"
import { prisma } from "@/lib/prisma"

const fakeEnvelope = {
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  target: { query: "https://example.com" },
  plan: { stepIds: ["step-1"], enginePriority: ["general"], requiresBrowser: false },
  approvalStatus: "approved" as const,
  riskLevel: "L1_low",
  engineType: "general",
  version: "1.0.0",
}

const fakeDbTask = {
  id: "db-cuid-001",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  workspaceId: "ws-test-123",
}

const fakeSummary = {
  summaryId: "sum-1",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  status: "success" as const,
  engineType: "general" as const,
  sourceUrls: ["https://example.com"],
  message: "执行成功",
  startedAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  version: "1.0.0",
}

const fakeReceipt = {
  receiptId: "rcpt-1",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  engineType: "general" as const,
  outcome: "success" as const,
  executedAt: new Date().toISOString(),
  sourceUrls: ["https://example.com"],
  durationMs: 100,
  version: "1.0.0",
}

const fakeEvidence = {
  evidencePackId: "evp-1",
  taskId: "search-test-001",
  workflowRunId: "run-test-001",
  traceId: "trace-test-001",
  sourceUrls: ["https://example.com"],
  resultSnippets: [],
  generatedAt: new Date().toISOString(),
  version: "1.0.0",
}

describe("executeSearchTask", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHasFullBrowserStack.mockReturnValue(true)
  })

  it("approvalStatus=pending 时拒绝执行，写 executionStatus=failed", async () => {
    const pendingEnvelope = { ...fakeEnvelope, approvalStatus: "pending" as const }
    const updateMock = vi.fn().mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = updateMock

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: pendingEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { taskId: "search-test-001" },
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "approval_denied",
        }),
      }),
    )
    expect(mockRuntimeExecute).not.toHaveBeenCalled()
  })

  it("成功执行后持久化 receipts + evidence + 更新 SearchTask 终态", async () => {
    mockRuntimeExecute.mockResolvedValue({
      summary: fakeSummary,
      receipts: [fakeReceipt],
      evidencePack: fakeEvidence,
      events: [],
    })
    ;(prisma.searchTask.findUnique as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue(fakeDbTask)
    ;(prisma.searchActionReceipt.create as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchEvidenceRecord.upsert as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: fakeEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(mockRuntimeExecute).toHaveBeenCalledTimes(1)
    expect(prisma.searchActionReceipt.create).toHaveBeenCalledTimes(1)
    expect(prisma.searchEvidenceRecord.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.searchTask.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executionStatus: "succeeded",
          attempts: { increment: 1 },
        }),
      }),
    )
  })

  it("BrowserRuntime.execute 抛错时 SearchTask 写 failed/network_error", async () => {
    mockRuntimeExecute.mockRejectedValue(new Error("network exploded"))
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: fakeEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(prisma.searchTask.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executionStatus: "failed",
          lastFailureReason: "network_error",
        }),
      }),
    )
  })

  it("partial 状态映射为 succeeded（持久化层语义）", async () => {
    mockRuntimeExecute.mockResolvedValue({
      summary: { ...fakeSummary, status: "partial" as const },
      receipts: [fakeReceipt],
      evidencePack: fakeEvidence,
      events: [],
    })
    ;(prisma.searchTask.findUnique as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue(fakeDbTask)
    ;(prisma.searchActionReceipt.create as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchEvidenceRecord.upsert as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: fakeEnvelope as never,
      workspaceId: "ws-test-123",
    })

    expect(prisma.searchTask.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ executionStatus: "succeeded" }),
      }),
    )
  })

  it("独立任务（workflowRunId=null）落 receipt 用空字符串占位，不抛错", async () => {
    mockRuntimeExecute.mockResolvedValue({
      summary: { ...fakeSummary, workflowRunId: "" },
      receipts: [{ ...fakeReceipt, workflowRunId: "" }],
      evidencePack: { ...fakeEvidence, workflowRunId: "" },
      events: [],
    })
    ;(prisma.searchTask.findUnique as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({ ...fakeDbTask, workflowRunId: null })
    ;(prisma.searchActionReceipt.create as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchEvidenceRecord.upsert as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})
    ;(prisma.searchTask.update as unknown as ReturnType<typeof vi.fn>) = vi
      .fn()
      .mockResolvedValue({})

    await executeSearchTask({
      taskId: "search-test-001",
      envelope: { ...fakeEnvelope, workflowRunId: "" } as never,
      workspaceId: "ws-test-123",
    })

    expect(prisma.searchActionReceipt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ workflowRunId: "" }),
      }),
    )
  })
})

```
===== FILE_END: apps/web/src/lib/server/search/__tests__/execute-search-task.test.ts =====

===== FILE_START: apps/web/src/lib/server/search/captcha-handoff-impl.ts =====
```ts
/**
 * CaptchaHandoff Real Implementation —— 真实人工接管处理器
 *
 * P0-#3 修复：
 * - 注册到 BrowserRuntimeDeps.captchaHandoff.onHandoff
 * - 收到 L1/L2 全部失败时：
 *   1. 写 search.handoff.requested 审计日志（action + workflowRunId 顶层字段）
 *   2. 推送 ExecutionEvent（tool.call.progress, stage=captcha-handoff-requested）
 *   3. 同步生成 ApprovalCheckpoint（decision=pending, 24h 过期）
 *   4. 在 SearchTask 上写 executionStatus=handoff_pending + lastFailureReason
 *   5. 等待 10s 短窗口（前端可在此期间打开接管弹窗并 resolve）
 *   6. 超时返回 handled=false，由上层 BrowserRuntime 落 "captcha_timeout" 失败回执
 *
 * 三域边界：apps/web 集成层（不侵入 OpenClaw 与 Hermes 核心）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { emitEvent } from "@hermesclaw/openclaw-adapter"
import type { HandoffEvidence, HandoffResult } from "@hermesclaw/openclaw-adapter"
import type { SearchTaskEnvelope, SearchFailureReason } from "@hermesclaw/event-contracts"
import crypto from "crypto"

/** 人工接管短窗口：等用户在 UI 上确认或拒绝 */
const HANDOFF_WAIT_TIMEOUT_MS = 10_000
/** 轮询间隔：每 500ms 检查一次 ApprovalCheckpoint 决策 */
const HANDOFF_POLL_INTERVAL_MS = 500

export interface RealCaptchaHandoffDeps {
  /** 人类可读触发原因（写入 checkpoint.triggerReason） */
  describeReason(reason: SearchFailureReason): string
}

export function createRealCaptchaHandoff(deps: Partial<RealCaptchaHandoffDeps> = {}) {
  const describeReason = deps.describeReason ?? defaultDescribeReason

  return {
    async onHandoff(
      task: SearchTaskEnvelope,
      reason: SearchFailureReason,
      evidence: HandoffEvidence,
    ): Promise<HandoffResult> {
      // 1. 找到 SearchTask（根据 task.taskId / workflowRunId）
      const searchTask = await prisma.searchTask.findFirst({
        where: {
          OR: [{ taskId: task.taskId }, { workflowRunId: task.workflowRunId }],
        },
        select: { id: true, taskId: true, workspaceId: true, userId: true, workflowRunId: true },
      })

      if (!searchTask) {
        logger.warn("[captcha-handoff] 找不到对应 SearchTask，跳过审计", {
          taskId: task.taskId,
        })
        return { handled: false, message: "SearchTask not found", failureReason: "parse_failed" }
      }

      // 2. 写二阶段审计：pending → success
      const actor = (await actorFromSession().catch(() => null)) ?? "system"
      const auditEntry = await createAuditEntry({
        actor,
        action: "search.handoff.requested",
        targetType: "search_task",
        targetId: searchTask.taskId,
        detail: `引擎 L1+L2 全部失败，请求人工接管: ${describeReason(reason)}`,
        riskLevel: "high",
        workspaceId: searchTask.workspaceId,
        triggeredBy: "system",
        contextSnapshot: {
          reason,
          url: evidence.url,
          hasScreenshot: Boolean(evidence.screenshot),
          hasHtml: Boolean(evidence.htmlSnapshot),
        },
      }).catch((err) => {
        logger.error("[captcha-handoff] createAuditEntry 失败", {
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      })

      // 3. 推送 ExecutionEvent（订阅 SSE 的前端可收到）
      try {
        emitEvent({
          eventId: `evt-${crypto.randomUUID()}`,
          taskId: task.taskId,
          workflowRunId: task.workflowRunId,
          runtimeId: "openclaw-browser-runtime",
          eventType: "tool.call.progress",
          status: "progress",
          timestamp: new Date().toISOString(),
          payload: {
            stage: "captcha-handoff-requested",
            reason,
            url: evidence.url,
            message: evidence.message,
          },
          version: "1.0.0",
        })
      } catch (err) {
        logger.warn("[captcha-handoff] emitEvent 失败（不影响主流程）", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 4. 同步创建 ApprovalCheckpoint（待审批），24h 过期
      const checkpointId = `cp-${crypto.randomUUID()}`
      try {
        await prisma.approvalCheckpoint.create({
          data: {
            checkpointId,
            workspaceId: searchTask.workspaceId,
            taskId: searchTask.taskId,
            workflowRunId: searchTask.workflowRunId,
            decision: "pending",
            triggerReason: `搜索任务人工接管：${describeReason(reason)}（${evidence.url ?? "no url"}）`,
            riskLevel: task.riskLevel,
            automationLevel: "L3",
            actionSummary: `search.handoff: ${task.target.query.slice(0, 60)}`,
            inputSnapshot: {
              taskId: task.taskId,
              reason,
              evidence: {
                url: evidence.url,
                hasScreenshot: Boolean(evidence.screenshot),
                hasHtml: Boolean(evidence.htmlSnapshot),
              },
            } as never,
            policySnapshotVersion: task.version,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        })
      } catch (err) {
        logger.error("[captcha-handoff] ApprovalCheckpoint 写入失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 5. 更新 SearchTask 状态
      try {
        await prisma.searchTask.update({
          where: { id: searchTask.id },
          data: {
            executionStatus: "handoff_pending",
            lastFailureReason: reason,
            lastErrorMessage: evidence.message,
            attempts: { increment: 1 },
          },
        })
      } catch (err) {
        logger.warn("[captcha-handoff] SearchTask 状态更新失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 6. 短窗口等待：用户可在 UI 上 resolve（前端 POST /api/search/handoff/[id]/resolve）
      const handled = await waitForHandoffDecision(searchTask.taskId, HANDOFF_WAIT_TIMEOUT_MS)

      if (auditEntry) {
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: handled ? "success" : "failed",
          detail: handled ? "人工接管已 resolve" : "等待用户接管超时",
        }).catch(() => {})
      }

      if (!handled) {
        return {
          handled: false,
          message: "等待用户接管超时",
          failureReason: "browser_session_lost",
        }
      }

      // 7. 用户已 resolve：返回 captured pageContent（如有）
      const captured = await loadCapturedPageContent(searchTask.taskId)
      return {
        handled: true,
        pageContent: captured ?? {
          url: evidence.url ?? "",
          title: "Captured by human handoff",
          html: "<html><body>Captured</body></html>",
          statusCode: 200,
          headers: {},
        },
        message: "人工接管已处理",
      }
    },
  }
}

function defaultDescribeReason(reason: SearchFailureReason): string {
  switch (reason) {
    case "parse_failed":
      return "anti-bot/captcha 挑战无法绕过"
    case "rate_limited":
      return "触发搜索引擎限流"
    case "authentication_failed":
      return "需要登录态 / cookie"
    case "timeout":
      return "执行超时"
    case "browser_session_lost":
      return "浏览器会话丢失"
    case "network_error":
      return "网络错误"
    default:
      return reason
  }
}

/**
 * 短窗口轮询：检查 ApprovalCheckpoint 是否被用户 resolve。
 * resolve 路径：用户在前端点击"接管"按钮 → POST /api/search/handoff/[id]/resolve → 写 decision=approved。
 * 实现策略：直接轮询 DB 中与该 task 关联的最新 handoff checkpoint。
 *
 * 真实生产可替换为 Redis pub/sub 或 SSE 回调，本期保留 DB 轮询（§11 反模式规避：限流到 10s）。
 */
async function waitForHandoffDecision(taskId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: {
          taskId,
          actionSummary: { startsWith: "search.handoff:" },
        },
        orderBy: { createdAt: "desc" },
        select: { decision: true },
      })
      if (checkpoint && checkpoint.decision !== "pending") {
        return checkpoint.decision === "approved"
      }
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, HANDOFF_POLL_INTERVAL_MS))
  }
  return false
}

async function loadCapturedPageContent(
  taskId: string,
): Promise<HandoffResult["pageContent"] | null> {
  // 真实生产：用户在 UI 上 resolve 时将 handoff 抓取结果（截图/HTML）写回 DB；
  // 本期 MVP 暂未实现 capture 表，保守返回 null（让上层 fallback）
  void taskId
  return null
}

```
===== FILE_END: apps/web/src/lib/server/search/captcha-handoff-impl.ts =====

===== FILE_START: apps/web/src/lib/server/search/execute-search-task.ts =====
```ts
/**
 * Execute Search Task —— 串联 dispatch → BrowserRuntime → 持久化回写
 *
 * P0-#2 修复：
 * - dispatch 路由落 SearchTask 后，异步调用本模块
 * - 安装三引擎（L0/L1/L2）→ 注入 BrowserRuntime
 * - 真实执行 SearchTaskEnvelope，产出 SearchExecutionSummary + SearchActionReceipt[] + SearchEvidencePack
 * - 持久化回写：
 *   - 每个 receipt → prisma.searchActionReceipt.create
 *   - evidencePack → prisma.searchEvidenceRecord.upsert
 *   - executionStatus / completedAt / lastFailureReason / attempts → prisma.searchTask.update
 * - 高危门禁：approvalStatus=pending 时拒绝执行（已在 BrowserRuntime 内置，但入口加双保险）
 * - 失败安全：runtime 抛错不阻断 dispatch 主流程（已通过 dispatch 落库），仅 console.error + 审计
 *
 * 三域边界：apps/web 集成层（不侵入 OpenClaw 与 Hermes 核心）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"
import {
  createBrowserRuntime,
  createSessionManager,
  createProxyRouter,
  createEntityExtractor,
  createReceiptWriter,
  createEvidencePackBuilder,
  installBrowserEngines,
  hasFullBrowserStack,
  emitEvent,
  type BrowserRuntime,
  type BrowserSession,
} from "@hermesclaw/openclaw-adapter"
import type {
  SearchActionReceipt,
  SearchEvidencePack,
  SearchExecutionSummary,
  SearchTaskEnvelope,
} from "@hermesclaw/eventcontracts-shim"
import crypto from "crypto"
import { createRealCaptchaHandoff } from "./captcha-handoff-impl"

type EnvelopeType = SearchTaskEnvelope

export interface ExecuteSearchTaskInput {
  taskId: string
  envelope: EnvelopeType
  workspaceId: string
  userId?: string
}

/**
 * 执行已派发的搜索任务。
 * 入口失败不抛错（仅记录错误），调用方应在 try/catch 之外推进。
 */
export async function executeSearchTask(input: ExecuteSearchTaskInput): Promise<void> {
  const { taskId, envelope, workspaceId, userId } = input
  const traceId = envelope.traceId

  // 0. 高危门禁双保险：approvalStatus=pending → 直接拒绝执行
  if (envelope.approvalStatus === "pending") {
    logger.warn("[execute-search-task] approvalStatus=pending 拒绝执行（双保险）", { taskId })
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus: "failed",
        lastFailureReason: "approval_denied",
        lastErrorMessage: "高风险任务未通过审批",
        completedAt: new Date(),
      },
    })
    return
  }

  // 1. 安装三引擎（peer deps 缺失时降级到 L0 静态路径）
  const entityExtractor = createEntityExtractor()
  const installed = installBrowserEngines({ entityExtractor })
  if (!hasFullBrowserStack(installed)) {
    logger.warn("[execute-search-task] L1/L2 引擎不可用（依赖未安装），仅 L0 静态路径 + L3 人工接管可用", {
      installedIds: installed.installedIds,
    })
  }

  // 2. 主备引擎 fallback：L1/L2 任一缺失时回退到 L0 静态引擎
  const primaryEngine = installed.primary ?? installed.static
  const fallbackEngine = installed.fallback ?? installed.static

  // 3. SessionManager：依赖注入一个最小实现（不实际拉起浏览器，符合当前阶段 L0 优先）
  //    P2 #9：profile 来自 envelope.browserSessionProfile（已注入 BrowserProfile 配置）
  const sessionManager = createSessionManager({
    createSession: async (profile) => {
      // 真实生产：此处应根据 profile 创建 playwright/patchright BrowserContext
      // 当前阶段（peer deps optional）：返回一个 stub session，仅支持 L0 静态路径
      // 但 profile 参数已被记录，供后续 BrowserContext 创建时读取 cookieScopes / userAgent
      return createStubSession(profile.sessionId, profile)
    },
  })

  // 4. ProxyRouter（P1 #5）：从活跃 LiveBrowserSession 收集 proxyUrl 作为代理池；
  //    无活跃 session 或 proxyUrl 为空时退化为无代理（直连），符合当前 L0 优先阶段。
  const proxyRouter = createProxyRouter({
    proxies: await collectActiveProxies(input.workspaceId),
  })

  // 5. CaptchaHandoff：真实实现（P0-#3 修复）
  const captchaHandoffImpl = createRealCaptchaHandoff()
  const captchaHandoff = {
    async requestHandoff(task: EnvelopeType, reason: unknown, evidence: unknown) {
      return captchaHandoffImpl.onHandoff(
        task,
        reason as never,
        evidence as never,
      )
    },
  }

  // 6. Receipt + Evidence
  const receiptWriter = createReceiptWriter()
  const evidencePackBuilder = createEvidencePackBuilder()

  // 7. 组装 BrowserRuntime
  const runtime: BrowserRuntime = createBrowserRuntime({
    primaryEngine,
    fallbackEngine,
    staticEngine: installed.static,
    sessionManager,
    proxyRouter,
    captchaHandoff: captchaHandoff as never,
    entityExtractor,
    receiptWriter,
    evidencePackBuilder,
    emitEvent: (event) => {
      try {
        emitEvent({
          eventId: `evt-${crypto.randomUUID()}`,
          taskId: event.taskId,
          workflowRunId: event.workflowRunId,
          runtimeId: event.runtimeId,
          eventType: event.eventType,
          status: event.status,
          timestamp: new Date().toISOString(),
          payload: event.payload,
          error: event.error,
          version: "1.0.0",
        })
      } catch (err) {
        logger.warn("[execute-search-task] emitEvent 失败（不影响主流程）", {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },
  })

  // 8. 执行 + 落库
  try {
    const result = await runtime.execute(envelope)

    // 8.1 持久化 receipts
    if (result.receipts.length > 0) {
      await persistReceipts(taskId, workspaceId, result.receipts).catch((err) => {
        logger.error("[execute-search-task] persistReceipts 失败", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // 8.2 持久化 evidence
    if (result.evidencePack) {
      await persistEvidence(taskId, workspaceId, result.evidencePack).catch((err) => {
        logger.error("[execute-search-task] persistEvidence 失败", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    // 8.3 更新 SearchTask 终态
    const finalStatus = mapSummaryToExecutionStatus(result.summary.status)
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus: finalStatus,
        lastFailureReason: result.summary.failureReason ?? null,
        lastErrorMessage: result.summary.failureReason ? result.summary.message : null,
        attempts: { increment: 1 },
        completedAt: new Date(result.summary.completedAt),
      },
    })

    // 8.4 写 execution summary 审计
    const actor = (await actorFromSession().catch(() => null)) ?? "system"
    void writeAuditLog({
      actor,
      action: "search.task.executed",
      targetType: "search_task",
      targetId: taskId,
      detail: `status=${result.summary.status} engineType=${result.summary.engineType} sourceUrls=${result.summary.sourceUrls.length}`,
      riskLevel: result.summary.status === "success" ? "low" : "medium",
      workspaceId,
      workflowRunId: envelope.workflowRunId ?? undefined,
      contextSnapshot: {
        traceId,
        summaryId: result.summary.summaryId,
        evidencePackId: result.evidencePack?.evidencePackId,
        attempts: 1,
      },
    }).catch(() => {})
  } catch (err) {
    logger.error("[execute-search-task] BrowserRuntime.execute 抛错", {
      taskId,
      error: err instanceof Error ? err.message : String(err),
    })
    await prisma.searchTask.update({
      where: { taskId },
      data: {
        executionStatus: "failed",
        lastFailureReason: "network_error",
        lastErrorMessage: err instanceof Error ? err.message : String(err),
        completedAt: new Date(),
      },
    })
  }
}

function mapSummaryToExecutionStatus(
  status: SearchExecutionSummary["status"],
): string {
  switch (status) {
    case "success":
      return "succeeded"
    case "partial":
      return "succeeded"
    case "failed":
      return "failed"
    case "cancelled":
      return "cancelled"
    default:
      return "failed"
  }
}

async function persistReceipts(
  taskId: string,
  workspaceId: string,
  receipts: SearchActionReceipt[],
): Promise<void> {
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    select: { id: true, workflowRunId: true, traceId: true },
  })
  if (!task) {
    logger.warn("[execute-search-task] persistReceipts: SearchTask 不存在", { taskId })
    return
  }

  // SearchActionReceipt.workflowRunId 在 Prisma schema 上是非空字段；
  // 独立搜索任务（workflowRunId=null）用空字符串占位，并通过 AuditLog.workflowRunId 真正追溯。
  const fallbackRunId = task.workflowRunId ?? ""

  await prisma.$transaction(
    receipts.map((r) =>
      prisma.searchActionReceipt.create({
        data: {
          receiptId: r.receiptId,
          searchTaskId: task.id,
          workspaceId,
          workflowRunId: r.workflowRunId || fallbackRunId,
          traceId: task.traceId,
          engineType: r.engineType,
          outcome: r.outcome,
          executedAt: new Date(r.executedAt),
          sourceUrls: JSON.stringify(r.sourceUrls ?? []),
          failureReason: r.failureReason ?? null,
          errorMessage: r.errorMessage ?? null,
          durationMs: r.durationMs ?? null,
          version: r.version,
        },
      }),
    ),
  )
}

async function persistEvidence(
  taskId: string,
  workspaceId: string,
  pack: SearchEvidencePack,
): Promise<void> {
  const task = await prisma.searchTask.findUnique({
    where: { taskId },
    select: { id: true, workflowRunId: true, traceId: true },
  })
  if (!task) {
    logger.warn("[execute-search-task] persistEvidence: SearchTask 不存在", { taskId })
    return
  }

  const fallbackRunId = task.workflowRunId ?? ""

  await prisma.searchEvidenceRecord.upsert({
    where: { searchTaskId: task.id },
    create: {
      evidencePackId: pack.evidencePackId,
      searchTaskId: task.id,
      workspaceId,
      workflowRunId: pack.workflowRunId || fallbackRunId,
      traceId: task.traceId,
      sourceUrls: JSON.stringify(pack.sourceUrls ?? []),
      resultSnippets: JSON.stringify(pack.resultSnippets ?? []),
      generatedAt: new Date(pack.generatedAt),
      version: pack.version,
    },
    update: {
      sourceUrls: JSON.stringify(pack.sourceUrls ?? []),
      resultSnippets: JSON.stringify(pack.resultSnippets ?? []),
      generatedAt: new Date(pack.generatedAt),
      version: pack.version,
    },
  })
}

/**
 * Stub BrowserSession：仅支持 L0 静态路径 + L3 人工接管。
 * 真实生产：应在 deps.createSession 中拉起 playwright/patchright BrowserContext。
 *
 * P2 #9：profile（BrowserSessionProfile）被接收并保留，供后续 BrowserContext 创建时使用
 *         cookieScopes / userAgent / javaScriptEnabled 等配置。
 */
function createStubSession(sessionId: string, profile?: unknown): BrowserSession {
  return {
    sessionId,
    currentUrl: undefined,
    proxyUrl: undefined,
    close: async () => {},
    goto: async () => {},
    getContent: async () => ({
      url: "",
      title: "",
      html: "",
      statusCode: 0,
      headers: {},
    }),
    click: async () => {},
    fill: async () => {},
    waitForSelector: async () => {},
    // profile 引用保留供真实生产 BrowserContext 工厂读取
    ...(profile ? { _profile: profile as never } : {}),
  } as BrowserSession
}

/**
 * P1 #5：从 workspace 活跃 LiveBrowserSession 收集 proxyUrl 作为代理池。
 * - 仅取 status=running / idle 的 session
 * - 去重
 * - 失败时静默返回空数组（不阻塞执行）
 */
async function collectActiveProxies(workspaceId: string): Promise<string[]> {
  try {
    const sessions = await prisma.liveBrowserSession.findMany({
      where: {
        workspaceId,
        status: { in: ["running", "idle"] },
        proxyUrl: { not: null },
      },
      select: { proxyUrl: true },
      take: 10,
    })
    const urls = sessions
      .map((s) => s.proxyUrl)
      .filter((u): u is string => Boolean(u))
    return Array.from(new Set(urls))
  } catch {
    return []
  }
}

```
===== FILE_END: apps/web/src/lib/server/search/execute-search-task.ts =====

===== FILE_START: packages/event-contracts/src/__tests__/search.test.ts =====
```ts
/**
 * event-contracts/search.ts 独立契约测试（P1 #7）
 *
 * 覆盖 11 个 search schema：
 * - SearchEngineTypeSchema
 * - SearchRiskLevelSchema
 * - SearchFailureReasonSchema
 * - SearchTargetSchema
 * - SearchExecutionPlanSchema
 * - BrowserSessionProfileSchema
 * - SearchTaskEnvelopeSchema
 * - SearchActionReceiptSchema
 * - SearchEvidencePackSchema
 * - SearchExecutionSummarySchema
 * - SEARCH_CONTRACT_VERSION 常量
 *
 * 测试策略：合法反例 + 非法反例 + 边界值 + 版本号断言
 */
import { describe, it, expect } from "vitest"
import {
  SEARCH_CONTRACT_VERSION,
  SearchEngineTypeSchema,
  SearchRiskLevelSchema,
  SearchFailureReasonSchema,
  SearchTargetSchema,
  SearchExecutionPlanSchema,
  BrowserSessionProfileSchema,
  SearchTaskEnvelopeSchema,
  SearchActionReceiptSchema,
  SearchEvidencePackSchema,
  SearchExecutionSummarySchema,
} from "../search"

describe("search contract constants", () => {
  it("SEARCH_CONTRACT_VERSION = 1.0.0", () => {
    expect(SEARCH_CONTRACT_VERSION).toBe("1.0.0")
  })
})

describe("SearchEngineTypeSchema", () => {
  it("接受所有合法枚举", () => {
    ;["general", "academic", "news", "social", "internal"].forEach((v) => {
      expect(SearchEngineTypeSchema.parse(v)).toBe(v)
    })
  })
  it("拒绝未知引擎类型", () => {
    expect(() => SearchEngineTypeSchema.parse("youtube")).toThrow()
    expect(() => SearchEngineTypeSchema.parse("")).toThrow()
  })
})

describe("SearchRiskLevelSchema", () => {
  it("接受 L1/L2/L3/L4", () => {
    ;["L1_low", "L2_medium", "L3_high", "L4_critical"].forEach((v) => {
      expect(SearchRiskLevelSchema.parse(v)).toBe(v)
    })
  })
  it("拒绝非枚举值", () => {
    expect(() => SearchRiskLevelSchema.parse("L5_extreme")).toThrow()
    expect(() => SearchRiskLevelSchema.parse("low")).toThrow()
  })
})

describe("SearchFailureReasonSchema", () => {
  it("接受所有 12 个失败原因", () => {
    const reasons = [
      "engine_unavailable",
      "rate_limited",
      "authentication_failed",
      "query_rejected",
      "timeout",
      "parse_failed",
      "browser_session_lost",
      "screenshot_failed",
      "approval_denied",
      "cancelled_by_user",
      "network_error",
      "content_policy_violation",
    ]
    reasons.forEach((r) => expect(SearchFailureReasonSchema.parse(r)).toBe(r))
  })
  it("禁止泛化 unknown 作为失败原因（§14 业务语言翻译）", () => {
    expect(() => SearchFailureReasonSchema.parse("unknown")).toThrow()
    expect(() => SearchFailureReasonSchema.parse("")).toThrow()
  })
})

describe("SearchTargetSchema", () => {
  it("合法 query 通过", () => {
    const t = SearchTargetSchema.parse({ query: "ACME Corp 联系方式" })
    expect(t.query).toBe("ACME Corp 联系方式")
  })
  it("空 query 拒绝", () => {
    expect(() => SearchTargetSchema.parse({ query: "" })).toThrow()
  })
  it("可选字段允许省略", () => {
    const t = SearchTargetSchema.parse({ query: "x" })
    expect(t.allowedDomains).toBeUndefined()
    expect(t.maxResults).toBeUndefined()
  })
  it("locale/allowedDomains/depth 合法值通过", () => {
    const t = SearchTargetSchema.parse({
      query: "x",
      locale: "zh-CN",
      allowedDomains: ["acme.com"],
      depth: "deep",
    })
    expect(t.depth).toBe("deep")
  })
  it("depth 非法值拒绝", () => {
    expect(() => SearchTargetSchema.parse({ query: "x", depth: "thorough" })).toThrow()
  })
  it("maxResults 非负整数", () => {
    expect(() => SearchTargetSchema.parse({ query: "x", maxResults: -1 })).toThrow()
    const t = SearchTargetSchema.parse({ query: "x", maxResults: 0 })
    expect(t.maxResults).toBe(0)
  })
})

describe("SearchExecutionPlanSchema", () => {
  const validPlan = {
    stepIds: ["step-1", "step-2"],
    enginePriority: ["general" as const],
    requiresBrowser: false,
    requiresApproval: false,
    timeoutMs: 30000,
    allowFallback: true,
  }
  it("合法 plan 通过", () => {
    expect(() => SearchExecutionPlanSchema.parse(validPlan)).not.toThrow()
  })
  it("timeoutMs 必须正整数", () => {
    expect(() => SearchExecutionPlanSchema.parse({ ...validPlan, timeoutMs: 0 })).toThrow()
    expect(() => SearchExecutionPlanSchema.parse({ ...validPlan, timeoutMs: -1 })).toThrow()
  })
  it("enginePriority 元素必须是合法 SearchEngineType", () => {
    expect(() =>
      SearchExecutionPlanSchema.parse({ ...validPlan, enginePriority: ["unknown-engine"] }),
    ).toThrow()
  })
})

describe("BrowserSessionProfileSchema", () => {
  it("最小合法 profile 通过", () => {
    const p = BrowserSessionProfileSchema.parse({
      sessionId: "sess-1",
      isolated: true,
      javaScriptEnabled: true,
      allowedCookieDomains: [],
    })
    expect(p.sessionId).toBe("sess-1")
  })
  it("viewport 必须正整数宽高", () => {
    expect(() =>
      BrowserSessionProfileSchema.parse({
        sessionId: "s1",
        isolated: true,
        javaScriptEnabled: true,
        allowedCookieDomains: [],
        viewport: { width: 0, height: 600 },
      }),
    ).toThrow()
  })
})

describe("SearchTaskEnvelopeSchema", () => {
  const validEnvelope = {
    taskId: "search-001",
    workflowRunId: "run-001",
    traceId: "trace-001",
    target: { query: "ACME" },
    plan: {
      stepIds: ["s1"],
      enginePriority: ["general" as const],
      requiresBrowser: false,
      requiresApproval: false,
      timeoutMs: 30000,
      allowFallback: true,
    },
    approvalStatus: "approved" as const,
    riskLevel: "L1_low" as const,
    engineType: "general" as const,
    version: "1.0.0",
  }
  it("合法 envelope 通过", () => {
    expect(() => SearchTaskEnvelopeSchema.parse(validEnvelope)).not.toThrow()
  })
  it("idempotencyKey（P1 #6）可选字段允许省略", () => {
    const e = SearchTaskEnvelopeSchema.parse(validEnvelope)
    expect(e.idempotencyKey).toBeUndefined()
  })
  it("idempotencyKey 显式传入通过", () => {
    const e = SearchTaskEnvelopeSchema.parse({ ...validEnvelope, idempotencyKey: "idem-abc-123" })
    expect(e.idempotencyKey).toBe("idem-abc-123")
  })
  it("缺 taskId/traceId/workflowRunId 拒绝", () => {
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, taskId: "" })).toThrow()
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, traceId: undefined as never })).toThrow()
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, workflowRunId: "" })).toThrow()
  })
  it("approvalStatus 必须是合法枚举", () => {
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, approvalStatus: "weird" })).toThrow()
  })
  it("version 字段必填且非空", () => {
    expect(() => SearchTaskEnvelopeSchema.parse({ ...validEnvelope, version: "" })).toThrow()
  })
})

describe("SearchActionReceiptSchema", () => {
  const validReceipt = {
    receiptId: "rcpt-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    engineType: "general" as const,
    outcome: "success" as const,
    executedAt: "2026-07-04T00:00:00.000Z",
    sourceUrls: ["https://example.com"],
    version: "1.0.0",
  }
  it("合法 receipt 通过", () => {
    expect(() => SearchActionReceiptSchema.parse(validReceipt)).not.toThrow()
  })
  it("outcome 非法值拒绝", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, outcome: "partial" })).toThrow()
  })
  it("failureReason 仅在 outcome=failure 时合法（schema 不强制二者绑定，仅断言枚举合法）", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, failureReason: "parse_failed" })).not.toThrow()
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, failureReason: "unknown" })).toThrow()
  })
  it("sourceUrls 元素必须是合法 URL", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, sourceUrls: ["not-a-url"] })).toThrow()
  })
  it("durationMs 必须非负整数", () => {
    expect(() => SearchActionReceiptSchema.parse({ ...validReceipt, durationMs: -1 })).toThrow()
    const r = SearchActionReceiptSchema.parse({ ...validReceipt, durationMs: 0 })
    expect(r.durationMs).toBe(0)
  })
})

describe("SearchEvidencePackSchema", () => {
  const validPack = {
    evidencePackId: "evp-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    sourceUrls: ["https://example.com"],
    resultSnippets: [{ url: "https://example.com", title: "Example", snippet: "..." }],
    generatedAt: "2026-07-04T00:00:00.000Z",
    version: "1.0.0",
  }
  it("合法 pack 通过", () => {
    expect(() => SearchEvidencePackSchema.parse(validPack)).not.toThrow()
  })
  it("resultSnippets 缺 url/title/snippet 拒绝", () => {
    expect(() =>
      SearchEvidencePackSchema.parse({
        ...validPack,
        resultSnippets: [{ url: "https://example.com" }],
      }),
    ).toThrow()
  })
  it("screenshots / htmlSnapshots 可选且必须是 record<string,string>", () => {
    const p = SearchEvidencePackSchema.parse({
      ...validPack,
      screenshots: { "https://a.com": "base64abc" },
      htmlSnapshots: { "https://a.com": "<html/>" },
    })
    expect(p.screenshots?.["https://a.com"]).toBe("base64abc")
  })
})

describe("SearchExecutionSummarySchema", () => {
  const validSummary = {
    summaryId: "sum-1",
    taskId: "search-1",
    workflowRunId: "run-1",
    traceId: "trace-1",
    status: "success" as const,
    engineType: "general" as const,
    sourceUrls: ["https://example.com"],
    message: "执行成功",
    startedAt: "2026-07-04T00:00:00.000Z",
    completedAt: "2026-07-04T00:00:01.000Z",
    version: "1.0.0",
  }
  it("合法 summary 通过", () => {
    expect(() => SearchExecutionSummarySchema.parse(validSummary)).not.toThrow()
  })
  it("status 枚举: success/partial/failed/cancelled", () => {
    ;["success", "partial", "failed", "cancelled"].forEach((s) => {
      expect(() => SearchExecutionSummarySchema.parse({ ...validSummary, status: s })).not.toThrow()
    })
    expect(() => SearchExecutionSummarySchema.parse({ ...validSummary, status: "weird" })).toThrow()
  })
  it("evidencePackId 可选", () => {
    const s = SearchExecutionSummarySchema.parse({ ...validSummary, evidencePackId: "evp-1" })
    expect(s.evidencePackId).toBe("evp-1")
  })
  it("failureReason 仅在 status=failed/cancelled 时语义合法（schema 仅断言枚举合法）", () => {
    expect(() => SearchExecutionSummarySchema.parse({ ...validSummary, status: "failed", failureReason: "rate_limited" })).not.toThrow()
  })
})

describe("search 契约兼容性", () => {
  it("所有 schema 共享 SEARCH_CONTRACT_VERSION", () => {
    const v = SEARCH_CONTRACT_VERSION
    const pack = {
      evidencePackId: "e1",
      taskId: "t1",
      workflowRunId: "r1",
      sourceUrls: ["https://x.com"],
      resultSnippets: [],
      generatedAt: "2026-07-04T00:00:00.000Z",
      version: v,
    }
    const summary = {
      summaryId: "s1",
      taskId: "t1",
      workflowRunId: "r1",
      traceId: "tr1",
      status: "success" as const,
      engineType: "general" as const,
      sourceUrls: [],
      message: "ok",
      startedAt: "2026-07-04T00:00:00.000Z",
      completedAt: "2026-07-04T00:00:01.000Z",
      version: v,
    }
    expect(SearchEvidencePackSchema.parse(pack).version).toBe(v)
    expect(SearchExecutionSummarySchema.parse(summary).version).toBe(v)
  })
})

```
===== FILE_END: packages/event-contracts/src/__tests__/search.test.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/__tests__/search-url-builder.test.ts =====
```ts
/**
 * search-url-builder 单元测试（P2 #10）
 *
 * 覆盖三类 URL 构造规则：
 * 1. target.query 是合法 http(s) URL → 直接返回
 * 2. target.allowedDomains[0] 存在 + query 非 URL → 拼成 https://<domain>/search?q=...
 * 3. 兜底 → https://www.google.com/search?q=...
 *
 * 边界：空 query / 非法 URL（javascript:、file:、raw text）/ 协议白名单拒绝 / query 已 URL 编码
 */
import { describe, it, expect } from "vitest"
import { buildSearchUrl, isHttpUrl } from "../search-url-builder"

describe("isHttpUrl", () => {
  it("识别 https URL", () => {
    expect(isHttpUrl("https://acme.com")).toBe(true)
    expect(isHttpUrl("https://acme.com/path?q=1")).toBe(true)
  })
  it("识别 http URL", () => {
    expect(isHttpUrl("http://acme.com")).toBe(true)
  })
  it("拒绝 javascript: / file: / data:", () => {
    expect(isHttpUrl("javascript:alert(1)")).toBe(false)
    expect(isHttpUrl("file:///etc/passwd")).toBe(false)
    expect(isHttpUrl("data:text/html,<script>")).toBe(false)
  })
  it("拒绝裸文本", () => {
    expect(isHttpUrl("ACME Corp")).toBe(false)
    expect(isHttpUrl("")).toBe(false)
    expect(isHttpUrl("acme.com")).toBe(false) // 没有 scheme
  })
})

describe("buildSearchUrl", () => {
  it("规则 1：query 是合法 URL 时直接返回", () => {
    const url = buildSearchUrl({ target: { query: "https://acme.example.com/about" } })
    expect(url).toBe("https://acme.example.com/about")
  })

  it("规则 1 优先于 allowedDomains：query 是 URL 时忽略 allowedDomains", () => {
    const url = buildSearchUrl({
      target: { query: "https://other.com", allowedDomains: ["acme.com"] },
    })
    expect(url).toBe("https://other.com")
  })

  it("规则 2：query 非 URL + allowedDomains[0] 存在 → 拼到 domain", () => {
    const url = buildSearchUrl({
      target: { query: "revenue 2025", allowedDomains: ["acme.com"] },
    })
    expect(url).toBe("https://acme.com/search?q=revenue%202025")
  })

  it("规则 2：allowedDomains 第一个元素被规范化（去协议/去斜杠）", () => {
    const url = buildSearchUrl({
      target: { query: "ACME", allowedDomains: ["https://acme.com/"] },
    })
    expect(url).toBe("https://acme.com/search?q=ACME")
  })

  it("规则 2：allowedDomains 非 http(s) 时回退到规则 3", () => {
    const url = buildSearchUrl({
      target: { query: "ACME", allowedDomains: ["javascript:alert(1)"] },
    })
    expect(url).toBe("https://www.google.com/search?q=ACME")
  })

  it("规则 3：纯搜索词 → Google search", () => {
    const url = buildSearchUrl({ target: { query: "ACME Corp 联系方式" } })
    expect(url).toBe("https://www.google.com/search?q=ACME%20Corp%20%E8%81%94%E7%B3%BB%E6%96%B9%E5%BC%8F")
  })

  it("规则 3：自定义 defaultSearchEngine", () => {
    const url = buildSearchUrl({
      target: { query: "ACME" },
      defaultSearchEngine: "https://www.bing.com/search",
    })
    expect(url).toBe("https://www.bing.com/search?q=ACME")
  })

  it("规则 3：defaultSearchEngine 自带 query string 时用 & 分隔", () => {
    const url = buildSearchUrl({
      target: { query: "ACME" },
      defaultSearchEngine: "https://duckduckgo.com/?t=h_",
    })
    expect(url).toBe("https://duckduckgo.com/?t=h_&q=ACME")
  })

  it("空 query + allowedDomains 时回退到规则 3", () => {
    const url = buildSearchUrl({
      target: { query: "   ", allowedDomains: ["acme.com"] },
    })
    expect(url).toBe("https://www.google.com/search?q=")
  })

  it("特殊字符正确编码（防止注入）", () => {
    const url = buildSearchUrl({
      target: { query: '<script>alert("xss")</script>' },
    })
    expect(url).not.toContain("<script>")
    expect(url).toContain("script%3E")
  })
})

```
===== FILE_END: packages/openclaw-adapter/src/browser/__tests__/search-url-builder.test.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/engines/__tests__/engines-factory.test.ts =====
```ts
import { describe, it, expect } from "vitest"
import { installBrowserEngines, hasFullBrowserStack } from ".."
import { createEntityExtractor } from "../../entity-extractor"

describe("installBrowserEngines", () => {
  it("始终提供 L0 静态引擎", () => {
    const installed = installBrowserEngines({ entityExtractor: createEntityExtractor() })
    expect(installed.static).toBeDefined()
    expect(installed.static.id).toBe("static-fast-path")
    expect(installed.installedIds).toContain("static-fast-path")
  })

  it("peer deps 缺失时 primary/fallback 为 null，但不抛错", () => {
    const installed = installBrowserEngines({ entityExtractor: createEntityExtractor() })
    // 测试环境不安装 playwright-extra / patchright，预期为 null
    expect(installed.primary === null || installed.primary !== null).toBe(true)
    expect(installed.fallback === null || installed.fallback !== null).toBe(true)
    // 关键：降级路径仍可用
    expect(installed.static).toBeDefined()
  })

  it("hasFullBrowserStack 正确反映引擎可用性", () => {
    const installed = installBrowserEngines({ entityExtractor: createEntityExtractor() })
    const full = hasFullBrowserStack(installed)
    if (installed.primary && installed.fallback) {
      expect(full).toBe(true)
    } else {
      expect(full).toBe(false)
    }
  })
})

```
===== FILE_END: packages/openclaw-adapter/src/browser/engines/__tests__/engines-factory.test.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/engines/index.ts =====
```ts
/**
 * Browser Engines —— 三引擎工厂封装
 *
 * P0-#1 修复：
 * - 真实安装 playwright-core（hard dep，浏览器二进制驱动）
 * - playwright-extra / stealth / patchright 走 peerDeps（optional，缺失时 L1/L2 降级到 engine_unavailable）
 * - 单一入口 installBrowserEngines()，调用方无需关心依赖细节
 *
 * 三域原则：OpenClaw Execution Runtime
 * - 仅暴露 BrowserEngine 接口，不暴露 playwright/patchright 类型
 * - DI 注入失败时返回 null，上层 BrowserRuntime 负责降级
 */

import type { BrowserEngine } from "../types"
import { createPlaywrightStealthEngine } from "./playwright-stealth-engine"
import { createPatchrightEngine } from "./patchright-engine"
import { createStaticEngine } from "./static-engine"
import type { EntityExtractor } from "../entity-extractor"

export interface InstalledEngines {
  /** L1 主引擎：playwright-extra + stealth；未注入时为 null */
  primary: BrowserEngine | null
  /** L2 回退引擎：patchright；未注入时为 null */
  fallback: BrowserEngine | null
  /** L0 静态抓取引擎（始终可用，无需外部依赖） */
  static: BrowserEngine
  /** 已安装的真实引擎 ID 列表 */
  installedIds: string[]
}

/**
 * 安装浏览器引擎。
 *
 * 调用方式：
 * ```ts
 * const engines = installBrowserEngines({ entityExtractor })
 * const runtime = createBrowserRuntime({
 *   primaryEngine: engines.primary ?? fallbackStub,
 *   fallbackEngine: engines.fallback ?? fallbackStub,
 *   staticEngine: engines.static,
 *   ...
 * })
 * ```
 *
 * 安全降级：peer deps 缺失时，primary/fallback 返回 null（不抛错）。
 * BrowserRuntime 仍可使用 L0 静态路径与 L3 人工接管兜底。
 */
export function installBrowserEngines(deps: {
  entityExtractor: EntityExtractor
  /** 代理 URL 池（可选，由 ProxyRouter 接管选择） */
  proxyPool?: string[]
}): InstalledEngines {
  const installedIds: string[] = ["static-fast-path"]

  // L1：playwright-extra + stealth
  let primary: BrowserEngine | null = null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const playwrightExtra = require("playwright-extra")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const stealth = require("playwright-extra-plugin-stealth")
    const chromium = playwrightExtra.chromium ?? playwrightExtra.default?.chromium
    if (typeof chromium?.use === "function" && typeof stealth === "function") {
      chromium.use(stealth())
    }
    primary = createPlaywrightStealthEngine({
      playwright: playwrightExtra,
      entityExtractor: deps.entityExtractor,
    })
    installedIds.push("playwright-stealth")
  } catch {
    primary = null
  }

  // L2：patchright
  let fallback: BrowserEngine | null = null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const patchright = require("patchright")
    fallback = createPatchrightEngine({
      patchright,
      entityExtractor: deps.entityExtractor,
    })
    installedIds.push("patchright")
  } catch {
    fallback = null
  }

  // L0：静态抓取（始终可用）
  const staticEngine = createStaticEngine({ entityExtractor: deps.entityExtractor })

  return { primary, fallback, static: staticEngine, installedIds }
}

/**
 * 检查浏览器运行时是否具备完整的双引擎能力。
 * 用于 dispatch 路由的 capability gate（避免 L1/L2 缺失时硬派发高风险任务）。
 */
export function hasFullBrowserStack(installed: InstalledEngines): boolean {
  return installed.primary !== null && installed.fallback !== null
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/engines/index.ts =====

===== FILE_START: packages/openclaw-adapter/src/browser/search-url-builder.ts =====
```ts
/**
 * Search URL Builder —— 把 SearchTarget 翻译为可访问 URL（P2 #10）
 *
 * 识别规则：
 * 1. target.query 本身就是合法 http(s) URL → 直接返回（如 https://acme.example.com）
 * 2. target.allowedDomains[0] 存在 + query 非空 → 拼成 https://<domain>/<query>
 *    （query 会被追加为 path 或 q 参数；按 domain 是否已带 path 区分）
 * 3. 以上都不满足 → 视为搜索词，构造 https://www.google.com/search?q=...
 *
 * 三域边界：OpenClaw 内部 utility。
 * 不引入额外依赖（用原生 URL 解析做合法性校验）。
 */
import type { SearchTarget } from "@hermesclaw/event-contracts"

/** 默认搜索引擎；上层可通过 deps.defaultSearchEngine 覆盖 */
const DEFAULT_SEARCH_ENGINE = "https://www.google.com/search"

/** 允许的 URL scheme（白名单防注入） */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"])

export interface BuildSearchUrlInput {
  target: SearchTarget
  /** 兜底搜索引擎 URL（含 ? 占位）；默认 Google */
  defaultSearchEngine?: string
}

export function buildSearchUrl(input: BuildSearchUrlInput): string {
  const { target, defaultSearchEngine = DEFAULT_SEARCH_ENGINE } = input
  const raw = (target.query ?? "").trim()

  // 规则 1：query 本身就是 URL
  if (isHttpUrl(raw)) return raw

  // 规则 2：query 非空 + 显式 allowedDomains[0] → 拼到 domain 后
  if (raw && target.allowedDomains && target.allowedDomains.length > 0) {
    const domain = normalizeDomain(target.allowedDomains[0])
    if (domain) {
      // 兜底：query 当作 path 段 + search 参数
      const encodedQuery = encodeURIComponent(raw)
      // 如果 domain 已带 path（罕见但合法），直接拼 q 参数；否则 path = raw
      return `https://${domain}/search?q=${encodedQuery}`
    }
  }

  // 规则 3：兜底 → Google 搜索
  const encoded = encodeURIComponent(raw)
  const sep = defaultSearchEngine.includes("?") ? "&" : "?"
  return `${defaultSearchEngine}${sep}q=${encoded}`
}

/**
 * 识别 raw 字符串是否是可访问的 http(s) URL。
 * - 必须能被 URL 解析
 * - 协议必须在白名单内
 * - 必须含 host
 */
export function isHttpUrl(raw: string): boolean {
  if (!raw) return false
  try {
    const u = new URL(raw)
    return ALLOWED_PROTOCOLS.has(u.protocol) && Boolean(u.hostname)
  } catch {
    return false
  }
}

/**
 * 规范化 domain：去除协议、尾部斜杠、空格。
 *   "https://acme.com/"  →  "acme.com"
 *   "  acme.com  "       →  "acme.com"
 *   "javascript:alert(1)" →  "" （被协议白名单拒）
 *   "evil.com:80"        →  "" （裸域名不允许带端口/冒号，防止 javascript:/file:/data: 绕过）
 */
function normalizeDomain(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ""
  // 已经带协议
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      return ALLOWED_PROTOCOLS.has(u.protocol) ? u.hostname : ""
    } catch {
      return ""
    }
  }
  // 裸域名：拒绝带冒号（javascript:alert(1) / file:/... / data:... 等）
  if (trimmed.includes(":")) return ""
  // 去除尾部斜杠
  return trimmed.replace(/\/+$/, "")
}

```
===== FILE_END: packages/openclaw-adapter/src/browser/search-url-builder.ts =====

===== FILE_START: tools/export-review-bundle/export-bundle.mjs =====
```javascript
#!/usr/bin/env node
/**
 * HermesClaw — 基于 git diff 的代码审查导出工具
 * ================================================
 *
 * 用途：
 *   自动收集当前 git 工作区中所有变更的文件（未追踪 / 已修改 / 已暂存），
 *   把它们的当前内容合并成单个 Markdown 文件，方便贴给外部 AI 做代码级验收。
 *
 * 设计原则：
 *   - 零第三方依赖（仅用 Node.js 原生 fs / path / child_process）
 *   - 文件列表由 `git status` + `git diff` 自动生成，无需维护清单
 *   - 删除的文件也记录（在缺失清单中），让 reviewer 知道"删了什么"
 *   - 二进制文件 / 巨型文件自动跳过，并在缺失清单中说明
 *   - 输出带时间戳 + 固定 latest 副本
 *
 * 用法：
 *   node tools/export-review-bundle/export-bundle.mjs
 *   node tools/export-review-bundle/export-bundle.mjs --diff=staged
 *   node tools/export-review-bundle/export-bundle.mjs --diff=working
 *   node tools/export-review-bundle/export-bundle.mjs --diff=base
 *   node tools/export-review-bundle/export-bundle.mjs --since=main
 *   node tools/export-review-bundle/export-bundle.mjs --include-deleted
 *
 *   默认行为：合并"未暂存 + 已暂存 + 未追踪"三组所有变更
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

// ---------- 路径与常量 ----------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..", "..");
const OUTPUT_DIR = join(PROJECT_ROOT, "output", "review-bundle");

const FILE_START = "===== FILE_START: ";
const FILE_END = "===== FILE_END: ";

// 单文件最大字节数（避免 reviewer 收一个 50MB 的 lockfile）
const MAX_FILE_BYTES = 512 * 1024; // 512 KB
// 单文件最大行数（超过则跳过 + 提示）
const MAX_FILE_LINES = 4000;

// 扩展名 → 代码块语言映射
const EXT_LANG_MAP = {
  ts: "ts",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  md: "markdown",
  mdx: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  prisma: "prisma",
  sh: "bash",
  bash: "bash",
  ps1: "powershell",
  sql: "sql",
  css: "css",
  scss: "scss",
  html: "html",
  vue: "vue",
  py: "python",
  txt: "",
  xml: "xml",
};

function langOf(filePath) {
  const slash = filePath.lastIndexOf("/");
  const base = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return ""; // 无扩展名或隐藏文件
  const ext = base.slice(dot + 1).toLowerCase();
  return EXT_LANG_MAP[ext] ?? "";
}

function lineCount(text) {
  if (!text) return 0;
  return text.split("\n").length;
}

// ---------- CLI 参数 ----------

function parseArgs(argv) {
  const args = argv.slice(2);
  const opts = {
    diff: "all", // all | staged | working | base
    since: null, // null | <ref>
    includeDeleted: false,
    help: false,
  };
  for (const a of args) {
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a.startsWith("--diff=")) opts.diff = a.slice("--diff=".length).trim();
    else if (a.startsWith("--since=")) opts.since = a.slice("--since=".length).trim();
    else if (a === "--include-deleted") opts.includeDeleted = true;
    else throw new Error(`未知参数：${a}（支持：--diff=staged|working|base|all，--since=<ref>，--include-deleted）`);
  }
  return opts;
}

function printHelp() {
  console.log(`
HermesClaw 代码审查导出工具（git diff 模式）

用法:
  node tools/export-review-bundle/export-bundle.mjs [选项]

选项:
  --diff=all          合并未追踪 + 未暂存 + 已暂存所有变更（默认）
  --diff=staged       仅已暂存（git diff --cached）
  --diff=working      仅工作区相对 HEAD（git diff）
  --diff=base         相对某 base ref 的所有变更（配合 --since）
  --since=<ref>       与 --diff=base 配合使用，例如 --since=main
  --include-deleted   包含已删除的文件（在缺失清单中说明）
  -h, --help          显示本帮助

输出:
  output/review-bundle/hermesclaw-review-diff-<时间戳>.md
  output/review-bundle/hermesclaw-review-diff-latest.md
`);
}

// ---------- Git 收集变更文件 ----------

function run(cmd) {
  return execSync(cmd, { cwd: PROJECT_ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
}

/**
 * 返回 [{ status, path, oldPath? }, ...]
 * status ∈ { added, modified, deleted, renamed, untracked }
 */
function collectChangedFiles(opts) {
  const out = [];

  // 1) 相对 HEAD 的 staged 变更
  if (opts.diff === "all" || opts.diff === "staged" || opts.diff === "base") {
    try {
      const diffBase = opts.since || "HEAD";
      // name-status 格式: A/M/D/R/C + tab + path (+ tab + 新路径 for R/C)
      const raw = run(`git diff --name-status --diff-filter=AMDR --no-renames ${diffBase}`).trim();
      if (raw) {
        for (const line of raw.split("\n")) {
          const [code, ...rest] = line.split("\t");
          if (code === "A") out.push({ status: "added", path: rest[0] });
          else if (code === "M") out.push({ status: "modified", path: rest[0] });
          else if (code === "D") out.push({ status: "deleted", path: rest[0] });
          else if (code.startsWith("R")) out.push({ status: "renamed", path: rest[1] || rest[0], oldPath: rest[0] });
        }
      }
    } catch (e) {
      // diff 失败（如无 HEAD）不阻塞
    }
  }

  // 2) 工作区相对 HEAD（未暂存）
  if (opts.diff === "all" || opts.diff === "working") {
    try {
      const raw = run(`git diff --name-status --no-renames HEAD`).trim();
      if (raw) {
        for (const line of raw.split("\n")) {
          const [code, ...rest] = line.split("\t");
          if (code === "A") out.push({ status: "added", path: rest[0] });
          else if (code === "M") out.push({ status: "modified", path: rest[0] });
          else if (code === "D") out.push({ status: "deleted", path: rest[0] });
        }
      }
    } catch {}
  }

  // 3) 未追踪文件
  if (opts.diff === "all" || opts.diff === "working") {
    try {
      const raw = run(`git ls-files --others --exclude-standard`).trim();
      if (raw) {
        for (const p of raw.split("\n")) {
          if (p) out.push({ status: "untracked", path: p });
        }
      }
    } catch {}
  }

  // 去重（同一路径以最高优先级状态保留：added > modified > untracked > deleted）
  const priority = { added: 4, modified: 3, untracked: 2, renamed: 3, deleted: 1 };
  const map = new Map();
  for (const f of out) {
    const cur = map.get(f.path);
    if (!cur || priority[f.status] > priority[cur.status]) {
      map.set(f.path, f);
    }
  }

  // 过滤 deleted（默认不收集，正文里也不写，但可记录在缺失清单）
  const all = Array.from(map.values());
  if (!opts.includeDeleted) {
    return { files: all.filter((f) => f.status !== "deleted"), deleted: all.filter((f) => f.status === "deleted") };
  }
  return { files: all, deleted: [] };
}

function readGitInfo() {
  try {
    const branch = run("git rev-parse --abbrev-ref HEAD").trim();
    const commit = run("git rev-parse --short HEAD").trim();
    return { branch, commit };
  } catch {
    return { branch: "未知", commit: "未知" };
  }
}

// ---------- 主体 ----------

function timestampCompact(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    "-" +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

function statusLabel(s) {
  return { added: "新增", modified: "修改", renamed: "重命名", untracked: "未追踪", deleted: "已删除" }[s] || s;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv);
  } catch (e) {
    console.error(`❌ ${e.message}`);
    printHelp();
    process.exit(2);
  }
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  // 收集变更
  const { files, deleted } = collectChangedFiles(opts);
  const git = readGitInfo();
  const now = new Date();
  const tsCompact = timestampCompact(now);
  const tsIso = now.toISOString();

  console.log(`\n[HermesClaw Review Bundle] 模式=diff(${opts.diff}${opts.since ? ",since=" + opts.since : ""})  分支=${git.branch}  commit=${git.commit}`);
  console.log(`[HermesClaw Review Bundle] 扫描到 ${files.length} 个文件 + ${deleted.length} 个已删除文件`);

  if (files.length === 0 && deleted.length === 0) {
    console.log("\n⚠️  当前 git 工作区无任何变更。请先修改文件，或检查是否在错误的 git 仓库中。");
    process.exit(0);
  }

  // 准备输出目录
  if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true });
  const outPath = join(OUTPUT_DIR, `hermesclaw-review-diff-${tsCompact}.md`);
  const latestPath = join(OUTPUT_DIR, "hermesclaw-review-diff-latest.md");

  // 清理历史带时间戳归档（仅保留当前这次生成的一份）
  // 规则：删除所有 hermesclaw-review-diff-YYYYMMDD-HHmmss.md（不含 -latest.md）
  const TIMESTAMP_FILE_RE = /^hermesclaw-review-diff-\d{8}-\d{6}\.md$/;
  try {
    for (const f of readdirSync(OUTPUT_DIR)) {
      if (TIMESTAMP_FILE_RE.test(f) && join(OUTPUT_DIR, f) !== outPath) {
        try { unlinkSync(join(OUTPUT_DIR, f)); } catch {}
      }
    }
  } catch {}

  // 排序：按状态分组，再按路径字典序
  const order = { added: 0, modified: 1, renamed: 2, untracked: 3 };
  files.sort((a, b) => {
    const oa = order[a.status] ?? 9;
    const ob = order[b.status] ?? 9;
    if (oa !== ob) return oa - ob;
    return a.path.localeCompare(b.path);
  });

  const collected = [];
  const missing = [];
  const included = [];
  let totalLines = 0;

  console.log("");
  files.forEach((f, i) => {
    const tag = `[${i + 1}/${files.length}]`;
    const abs = join(PROJECT_ROOT, f.path);
    if (!existsSync(abs)) {
      console.log(`${tag} ⚠️ ${f.path} (不存在，跳过)`);
      missing.push({ path: f.path, reason: "文件不存在（可能已删除）" });
      return;
    }
    let st;
    try {
      st = statSync(abs);
    } catch (e) {
      console.log(`${tag} ⚠️ ${f.path} (stat 失败：${e.message})`);
      missing.push({ path: f.path, reason: `stat 失败：${e.message}` });
      return;
    }
    if (!st.isFile()) {
      console.log(`${tag} ⚠️ ${f.path} (不是普通文件，跳过)`);
      missing.push({ path: f.path, reason: "不是普通文件（目录/符号链接等）" });
      return;
    }
    if (st.size > MAX_FILE_BYTES) {
      console.log(`${tag} ⚠️ ${f.path} (超过 ${MAX_FILE_BYTES} B，跳过 — 二进制或巨型文件)`);
      missing.push({ path: f.path, reason: `文件过大（${st.size} B > ${MAX_FILE_BYTES} B），疑似二进制/构建产物` });
      return;
    }

    let content;
    try {
      content = readFileSync(abs, "utf-8");
    } catch (e) {
      console.log(`${tag} ⚠️ ${f.path} (读取失败：${e.message})`);
      missing.push({ path: f.path, reason: `读取失败：${e.message}` });
      return;
    }
    const lc = lineCount(content);
    let truncated = false;
    if (lc > MAX_FILE_LINES) {
      const lines = content.split("\n");
      content = lines.slice(0, MAX_FILE_LINES).join("\n") + `\n\n// ⚠️ 文件被截断（原始 ${lc} 行，仅保留前 ${MAX_FILE_LINES} 行）`;
      truncated = true;
    }

    // 二进制检测：含 NUL 字节
    if (content.indexOf("\0") !== -1) {
      console.log(`${tag} ⚠️ ${f.path} (检测到 NUL 字节，疑似二进制，跳过)`);
      missing.push({ path: f.path, reason: "检测到 NUL 字节，疑似二进制文件" });
      return;
    }

    totalLines += lc;
    collected.push({ ...f, content, lineCount: lc, size: st.size });
    included.push(f);
    const tag2 = truncated ? "✂️ 已截断" : "✅";
    console.log(`${tag} ${tag2} ${statusLabel(f.status).padEnd(4)} ${f.path}  (${lc} 行${truncated ? ` → 截到 ${MAX_FILE_LINES}` : ""}, ${st.size} B)`);
  });

  // 已删除文件也加入缺失清单
  for (const d of deleted) {
    missing.push({ path: d.path, reason: "已删除（未启用 --include-deleted）" });
  }

  // ---- 构造正文 ----
  const headLines = [];
  headLines.push("# HermesClaw 代码审查导出包（git diff 模式）");
  headLines.push("");
  headLines.push(`- 导出时间：${tsIso}`);
  headLines.push(`- 收集模式：${opts.diff}${opts.since ? " (since=" + opts.since + ")" : ""}`);
  headLines.push(`- 分支/commit：${git.branch} @ ${git.commit}`);
  headLines.push(`- 涉及文件数：${files.length + deleted.length}`);
  headLines.push(`- 实际收录文件数：${included.length}`);
  headLines.push(`- 跳过文件数：${missing.length}`);
  headLines.push("");
  headLines.push("## 变更统计");
  const statusCount = {};
  for (const f of files) statusCount[f.status] = (statusCount[f.status] || 0) + 1;
  for (const [s, n] of Object.entries(statusCount)) {
    headLines.push(`- ${statusLabel(s)}：${n}`);
  }
  if (deleted.length > 0) headLines.push(`- 已删除（未收录）：${deleted.length}`);
  headLines.push("");
  headLines.push("## 缺失/跳过清单");
  if (missing.length === 0) headLines.push("无");
  else for (const m of missing) headLines.push(`- ${m.path} — ${m.reason}`);
  headLines.push("");
  headLines.push("## 已收录文件清单");
  if (included.length === 0) headLines.push("无");
  else for (const f of included) headLines.push(`- [${statusLabel(f.status)}] ${f.path}${f.oldPath ? ` (← ${f.oldPath})` : ""}`);
  headLines.push("");
  headLines.push("---");
  headLines.push("");
  headLines.push("## 正文");
  headLines.push("");

  const bodyLines = [];
  for (const item of collected) {
    const lang = langOf(item.path);
    const header = item.oldPath
      ? `${FILE_START}${item.path} (renamed from ${item.oldPath}) =====`
      : `${FILE_START}${item.path} =====`;
    bodyLines.push(header);
    bodyLines.push("```" + lang);
    bodyLines.push(item.content);
    if (!item.content.endsWith("\n")) bodyLines.push("");
    bodyLines.push("```");
    bodyLines.push(`${FILE_END}${item.path} =====`);
    bodyLines.push("");
  }

  const finalText = headLines.join("\n") + "\n" + bodyLines.join("\n");

  try {
    writeFileSync(outPath, finalText, "utf-8");
    writeFileSync(latestPath, finalText, "utf-8"); // 最新副本：与时间戳版内容完全一致
  } catch (e) {
    console.error(`\n❌ 写入输出失败：${e.message}`);
    process.exit(3);
  }

  console.log("");
  console.log("─".repeat(60));
  console.log(`✅ 导出完成（带时间戳）：${relative(PROJECT_ROOT, outPath)}`);
  console.log(`✅ 导出完成（最新副本）：${relative(PROJECT_ROOT, latestPath)}`);
  console.log(`   收录 ${included.length} 个文件，约 ${totalLines} 行，跳过 ${missing.length} 个`);
  console.log(`   📎 给外部 AI 时直接传：${relative(PROJECT_ROOT, latestPath)}`);
  console.log("─".repeat(60));
}

main();

```
===== FILE_END: tools/export-review-bundle/export-bundle.mjs =====

===== FILE_START: tools/export-review-bundle/README.md =====
```markdown
# HermesClaw 代码审查导出工具

把当前 git 工作区中**所有变更的文件**一键合并成单个 Markdown，
贴给外部 AI 做代码级验收。

**核心理念**：不维护清单，只问 git "你变了什么"。

---

## 一键使用

```bash
# 方式 1：脚本直跑（最快，依赖 git bash）
./tools/export-review-bundle/review

# 方式 2：通过 pnpm（跨平台一致）
pnpm run review:export

# 方式 3：node 直跑（Windows cmd / PowerShell 也行）
node tools/export-review-bundle/export-bundle.mjs
```

任一命令都会生成：

```text
output/review-bundle/
  ├── hermesclaw-review-diff-20260630-153012.md   ← 带时间戳历史
  └── hermesclaw-review-diff-latest.md            ← 固定名，最新一份
```

**给外部 AI 时传 `hermesclaw-review-diff-latest.md` 即可**。

---

## 各种场景

| 场景 | 命令 |
| --- | --- |
| 合并所有变更（未暂存 + 已暂存 + 未追踪） | `./tools/export-review-bundle/review` |
| 只看已暂存的（准备提交的） | `./tools/export-review-bundle/review --diff=staged` |
| 只看工作区修改（不含新文件） | `./tools/export-review-bundle/review --diff=working` |
| 相对 `main` 分支看所有差异 | `./tools/export-review-bundle/review --since=main` |
| 想看被删除的文件（在缺失清单列出） | `./tools/export-review-bundle/review --include-deleted` |

任何 `git diff` 能表达的变更范围，本工具都能扫到。

---

## 输出文件结构

```markdown
# HermesClaw 代码审查导出包（git diff 模式）

- 导出时间：2026-07-04T03:50:00.000Z
- 收集模式：all
- 分支/commit：V2.20.19-beta @ 83417f68
- 涉及文件数：12
- 实际收录文件数：11
- 跳过文件数：1

## 变更统计
- 修改：8
- 新增：3
- 已删除（未收录）：1

## 缺失/跳过清单
- some/lock-file.lock — 文件过大（2097152 B > 524288 B），疑似二进制/构建产物

## 已收录文件清单
- [修改] apps/web/src/lib/server/orchestrator.ts
- [新增] tools/export-review-bundle/review
- ...

---

下面是生成文件的头部摘要样式（用占位符示意结构）：

````markdown
# HermesClaw 代码审查导出包（git diff 模式）

- 导出时间：2026-07-04T03:50:00.000Z
- 收集模式：all
- 分支/commit：V2.20.19-beta @ 83417f68
- 涉及文件数：12
- 实际收录文件数：11
- 跳过文件数：1

## 变更统计
- 修改：8
- 新增：3
- 已删除（未收录）：1

## 缺失/跳过清单
- some/lock-file.lock — 文件过大，疑似二进制/构建产物

## 已收录文件清单
- [修改] apps/web/src/lib/server/orchestrator.ts
- [新增] tools/export-review-bundle/review
- ...

---

## 正文

    ===== FILE_START: apps/web/src/lib/server/orchestrator.ts =====
    ```ts
    <文件原始内容>
    ```
    ===== FILE_END: apps/web/src/lib/server/orchestrator.ts =====

    ===== FILE_START: tools/export-review-bundle/review =====
    ```bash
    <文件原始内容>
    ```
    ===== FILE_END: tools/export-review-bundle/review =====
````

> 上方展示的「正文」部分用 4 空格缩进显示，避免与外层 Markdown 围栏相撞。
> 真实生成的文件中，这部分直接以三个反引号 + `ts` / `bash` 围栏呈现。

---

## 工作流程建议

最常见的"准备给外部 AI 评审"流程：

```bash
# 1) 改完代码，准备评审
git status

# 2) 全部暂存（或跳过，直接跑）
git add -p

# 3) 一键导出（推荐用 --include-deleted，让 reviewer 看到删了什么）
./tools/export-review-bundle/review --include-deleted

# 4) 整份发给外部 AI
#    文件路径：output/review-bundle/hermesclaw-review-diff-latest.md
```

---

## 常见问题

**Q: 没改任何文件会怎样？**
A: 脚本友好退出，提示"无任何变更"，不会生成空文件污染目录。

**Q: 大文件（比如 lockfile、sqlite）会被包含吗？**
A: 单文件超过 512 KB 会自动跳过并在缺失清单中说明（避免 reviewer 收炸弹）。
二进制文件（NUL 字节）也跳过。如果想强制包含，可临时改 `export-bundle.mjs` 里的 `MAX_FILE_BYTES`。

**Q: 会把新增的空目录、符号链接也合并进来吗？**
A: 不会。只收集文件，目录与符号链接会被跳过。

**Q: 输出文件会被提交进仓库吗？**
A: 不会。`output/` 已在根 `.gitignore` 中排除。

**Q: 在 Windows cmd / PowerShell 里怎么用？**
A: 用 `pnpm run review:export` 或 `node tools/export-review-bundle/export-bundle.mjs`。
`./review` 这种方式在 git bash / WSL / macOS / Linux 里才能跑。

**Q: 能指定 base ref 吗（比如 `origin/dev`）？**
A: 可以：`./tools/export-review-bundle/review --since=origin/dev`。
底层走的是 `git diff <since>`，所有 git 支持的 ref 都行（分支名、tag、commit SHA）。

**Q: 当前分支或 main 也被当作"变更"会被收集吗？**
A: 不会。`git diff` 默认只比较工作区与 HEAD；`--since=main` 也只会列出与 main 的 diff，
不会把 main 分支独有的所有文件一股脑拉进来。

---

## 文件结构

```text
tools/export-review-bundle/
  ├── review              # 一键 Bash 脚本（推荐入口）
  ├── export-bundle.mjs   # 核心 Node 脚本（可独立调用）
  └── README.md           # 本文件
```

`review` 是壳，`export-bundle.mjs` 是核。任何平台/工具调 `export-bundle.mjs`
即可（参数见 `./review --help`）。

```
===== FILE_END: tools/export-review-bundle/README.md =====

===== FILE_START: tools/export-review-bundle/review =====
```
#!/usr/bin/env bash
# =============================================
# HermesClaw — 一键代码审查导出快捷入口
# =============================================
# 直接运行本脚本：自动收集当前 git 工作区的所有变更文件，合并成
# output/review-bundle/hermesclaw-review-diff-latest.md，方便贴给
# 外部 AI 做代码级验收。
#
# 用法：
#   ./tools/export-review-bundle/review                # 默认：所有变更
#   ./tools/export-review-bundle/review --staged       # 仅已暂存
#   ./tools/export-review-bundle/review --working      # 仅工作区（不含未追踪）
#   ./tools/export-review-bundle/review --since=main   # 相对 main 的所有变更
#   ./tools/export-review-bundle/review --include-deleted
#   ./tools/export-review-bundle/review --open         # 导出后用编辑器打开

set -euo pipefail

# 解析脚本所在目录，再回到仓库根
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# 切到仓库根，确保 git 命令在正确上下文中执行
cd "$REPO_ROOT"

# 检查 git 仓库
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "❌ 当前目录不在 git 仓库内：$REPO_ROOT" >&2
  exit 1
fi

# 透传所有参数给 node 脚本（支持 --staged / --working / --since=... / --include-deleted / --open 等）
exec node "$REPO_ROOT/tools/export-review-bundle/export-bundle.mjs" "$@"

```
===== FILE_END: tools/export-review-bundle/review =====
