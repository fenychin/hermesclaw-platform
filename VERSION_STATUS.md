# 版本状态

## 当前活跃分支

### `V3.00.15-beta` 【**预览版**】

> ⚠️ 本分支为 **预览版（Preview）**，不建议直接用于生产环境。
> 等待 E2E 验证通过后合并至 `V3.00.15-stable`。

| 项 | 值 |
| --- | --- |
| 状态 | **预览版** Preview |
| 基于 | `V3.00.14-beta` |
| Git 标签 | `v3.00.15-preview`（annotated）|
| 最近提交 | `695828e` |
| 变更规模 | 87 文件，+7,413 / −3,713 行 |
| 验证状态 | 待 E2E |

#### 本版本主要特性

- **UserSchedule 真实执行闭环**：新增 `UserSchedule` + `ScheduleExecution` 表，关联 `WorkflowRun`（Prisma 迁移 `20260717120000`、`20260717130000`）
- **搜索调度全模块重构**：`search/{dispatch,deep-research,handoff,runs,status}` 路由 + `_lib/dispatch-core` 全面改造
- **OpenClaw SSRF 防护强化**：`packages/openclaw-adapter/src/browser/ssrf-guard.ts` 重写 + DNS 校验测试
- **Cron 用户级接入**：新增 `cron/user-cron-tick`、`cron/search-cache-cleanup` 路由
- **UI 升级**：brain agent 列表/详情、搜索结果页（搜索入口 + 状态栏 + 交付报告卡）、对话区渲染器
- **SSE 事件总线化**：按 §11.7 修复多组件各自创建 SSE 连接的反模式
- **可观测性**：`openclaw/events` 通用 SSE、`workflow-runs/[id]/status` 统一状态查询

#### 升级到稳定版的退出条件

- [ ] E2E 测试套件全绿
- [ ] `pnpm typecheck` 零错误
- [ ] `pnpm lint` 零错误
- [ ] Code Review 通过（Required 项关闭）
- [ ] 数据库迁移演练成功（Prisma 6 + 7 双版本兼容已验证）

满足上述条件后，由 release-engineer 合并至 `V3.00.15-stable`，并将本分支标记为 `v3.00.15-stable`。

---

### 历史已发布分支

| 分支 | 标签 | 状态 |
| --- | --- | --- |
| `V3.00.14-beta` | — | 已合入（preview） |
| `V3.00.13-beta` | — | 已合入（stable） |