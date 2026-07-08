# ISSUE-2026-07-08-014: P1 环境、构建、前端与 SSE 缺口

> **严重度**: P1（高风险）
> **状态**: Open
> **发现日期**: 2026-07-08
> **发现阶段**: MVP 上线前总审计
> **报告人**: AI Assistant（总审计工程师）
> **归属模块**: auth、前端组件、next.config、构建配置
> **违反契约**: AGENTS.md §6.3、§9.4、§10.1、§10.3、§3.2、§3.3、§6.2

---

## 1. 问题描述

本 Issue 汇总 7 个 P1 级环境、构建、前端与 SSE 问题：

### 1.1 P1-12：DISABLE_TURNSTILE=true 可在任意环境绕过人机验证

`auth/login/route.ts:56` 与 `auth/register/route.ts:62` 中该检查不 gated by NODE_ENV，生产环境可跳过 Cloudflare Turnstile。

**违反**: §6.3

### 1.2 P1-13：跨包源码引用违规 3 处

- `apps/web/src/lib/industry-pack-sdk/output-extractors.ts:1`
- `apps/web/scripts/test-capabilities.ts:9`
- `apps/web/tsconfig.json:23`

均直接引用 `@hermesclaw/industry-pack-sdk/src/...` 或相对路径 `../../packages/...`，违反 §10.3。

**违反**: §10.3

### 1.3 P1-14：UI 未展示 skill 输出的 db-fallback 降级状态

后端 `skill-executor.ts` 多处输出标记 `mode: "db-fallback"`，但前端 `.tsx` 文件零消费该字段，用户无法区分降级数据。

**违反**: §9.4

### 1.4 P1-15：next.config.ts 跳过构建时类型检查

`apps/web/next.config.ts:11` 设置 `typescript: { ignoreBuildErrors: true }`，可能掩盖类型错误。

**违反**: §10.1

### 1.5 P1-16：useChat SSE 无重连，断流后误显示"已完成"

`useChat.ts:185-364` 使用 fetch + parseSSEStream，网络中断时无 reconnect，可能将部分回复持久化为"已完成"。

**违反**: §3.2、§3.5 v3.11

### 1.6 P1-17：/workspace/runs/[id] 断流期间卡在过期状态

页面使用 React Query 轮询 2s，但 WebSocket 断流后事件流停止，页面仍显示"执行中"；cancelled 状态未列入停止轮询条件。

**违反**: §3.2

### 1.7 P1-18：多页面缺失关键状态展示

`/workspace/agents/[id]`、`/workspace/runs`、 `/workspace/runs/[id]`、`/approvals`、`/brain/connectors`、`/industry-intelligence` 等页面缺失 riskLevel/auditTraceId/eventStreamStatus/leaseStatus/runtimeHealth/policySnapshotVersion 展示。

**违反**: §3.3、§6.2、§3.1

---

## 2. 修复方案（建议）

1. **P1-12**: `DISABLE_TURNSTILE` 检查增加 `&& NODE_ENV === "development"`。
2. **P1-13**: 3 处引用改为走 `@hermesclaw/industry-pack-sdk` 的 dist exports；tsconfig path mapping 指向 `dist`。
3. **P1-14**: 前端 skill 输出面板消费 `mode` 字段，db-fallback 时显示警告 badge。
4. **P1-15**: 生产构建启用类型检查；或至少保留 `ignoreBuildErrors: false` 并在 CI 强制 tsc。
5. **P1-16**: useChat 增加 reconnect 逻辑或明确提示"连接中断"。
6. **P1-17**: 页面增加 eventStreamStatus 可视化，WebSocket 断流时显示 reconnecting 状态；将 cancelled 加入停止轮询条件。
7. **P1-18**: 各页面补充缺失的关键状态字段；`eventStreamStatus` 作为全局可视化组件。

---

## 3. 验收标准

- [ ] P1-12：生产环境无法绕过 Turnstile
- [ ] P1-13：无跨包源码引用，`pnpm -r build` 通过
- [ ] P1-14：前端明确展示 db-fallback 降级状态
- [ ] P1-15：生产构建不忽略 TypeScript 错误
- [ ] P1-16：useChat 断流后有 reconnect 或明确提示
- [ ] P1-17：/workspace/runs/[id] 展示 eventStreamStatus，cancelled 停止轮询
- [ ] P1-18：所有关键页面补充 riskLevel/auditTraceId/eventStreamStatus/leaseStatus 展示
