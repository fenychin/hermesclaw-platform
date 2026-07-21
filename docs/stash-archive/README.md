# Stash 归档：V3.00.18-beta (2026-07-21)

本目录用于在 drop `git stash` 条目之前，永久保留其原始 diff 到 git 历史中。
目的是：**释放 `git stash drop` 的风险** —— 删除 stash 后任一时间点可通过这里的 patch 文件精确还原。

## 归档条目

| 文件 | 原 stash 编号 | 原分支 | 元信息 | 文件大小 | 推荐处理 |
|------|---------------|--------|--------|----------|----------|
| `stash-0-V3.00.11-PR1-full-stash.patch` | stash@{0} | `V3.00.11-beta` (base `051431b7`) | "On V3.00.11-beta: PR1-full-stash" | ~1.7 MB | 🟡 归档后清理 |
| `stash-1-V3.00.09-WIP-dead-handler.patch` | stash@{1} | `V3.00.09-beta` (base `62fb9d0a`) | "WIP: previous sprint (#012 dead-handler + v2 manifest) — leave alone" | ~206 KB | 🟡 归档后清理 |
| `stash-2-V2.10.08-rebase-temp.patch` | stash@{2} | `V2.10.08-beta` (base `af829350`) | "temp: unrelated workspace files before rebase" | ~15 KB | 🔴 需人工 review 单独处理 |

**归档时间**：2026-07-21
**归档人**：Claude Code
**当前主干**：V3.00.18-beta @ `48c57a9d`

## 每条 stash 的体检结论

### stash@0 — `PR1-full-stash` (V3.00.11-beta)

**原始改动**：
- `apps/web/src/components/chat/__tests__/conversation-area-routing-v2.test.tsx`（已被 `git mv` 到 `components/pages/new/__tests__/`）
- `apps/web/src/generated/prisma-v3/internal/{class,prismaNamespace,prismaNamespaceBrowser}.ts`（自动生成代码，每次 `prisma generate` 都变）
- `apps/web/src/generated/prisma-v3/models/SearchReport.ts`（同上，自动生成）

**结论**：stash 中 80% 的改动是 `prisma generate` 产物，这种代码每次重生成都会变，stash 内容已严重过期。
**风险等级**：低 —— 唯一的非生成文件 `conversation-area-routing-v2.test.tsx` 已经被后续 chat 对话面板的 refactor 覆盖。
**建议**：归档后 drop。
**如需恢复**：在 V3.00.11-beta commit `051431b7` 之后 checkout 此 patch，单独 `git apply --include='apps/web/src/components/pages/new/__tests__/conversation-area-routing-v2.test.tsx'` 即可。

### stash@1 — `WIP: #012 dead-handler + v2 manifest` (V3.00.09-beta)

**原始改动**：41 文件，603 新增 / 1059 删除，删除多于新增说明这是清理性 WIP。
- 删除 `feishu-channel.ts` / `wecom-channel.ts` / 它们的 types 和测试
- 修改 `agent-handler.ts` / `brain-handler.ts`（注意：当前 HEAD 这两个文件**仍然存在**，说明 stash 的删除工作**未完成**）
- 修改 `agent-runner.ts` / `skill-executor.ts`（agent-runtime 增强）
- 新增 `docs/m11-staging-canary-report.md`

**当前 HEAD 状态**：
- ✅ feishu/wecom-channel.ts 已删除（HEAD 已包含此清理）
- ❌ agent-handler.ts / brain-handler.ts 仍存在（stash 想删的没删成）
- ❓ agent-runner.ts / skill-executor.ts 的具体改动是否被 HEAD 吸收 —— 需要逐行比对才能判定

**结论**：**部分已合并、部分未合并**。属于"实际尚有未合并代码"的高价值 WIP。
**风险等级**：中 —— 强烈不建议盲目 drop。
**建议**：归档后**单独 review**，比对新旧 `agent-runner.ts` / `skill-executor.ts` 再决定。如果确认 HEAD 已包含等价改动再 drop。

### stash@2 — `temp: unrelated workspace files before rebase` (V2.10.08-beta)

**原始改动**：3 文件，233 新增 / 36 删除 —— 这是 **跨大版本** 的 stash（V2.10 → V3.00）。
- `apps/web/src/app/workspace/chat/page-client.tsx`
- `apps/web/src/hooks/useChat.ts`
- `apps/web/src/lib/server/validators.ts`

**当前 HEAD 状态**：三个文件都**还存在**，但都已被 2026-07-21 当天的多次 commit 大量改动。
**结论**：完全过期的早期实现，与当前代码兼容度极低。
**风险等级**：低 —— 但跨大版本，必须单独评估才能 drop。
**建议**：归档后保留一段时间不 drop，等下一个 release 周期再决定。

## 恢复方法

如果某天发现 "drop 错了"，可以这样恢复：

```bash
# 切到归档分支（或临时 clone 这个目录）
git checkout backup/V3.00.18-stash-archive -- docs/stash-archive/

# 用 patch 反向重建工作区改动
git apply --3way docs/stash-archive/stash-0-V3.00.11-PR1-full-stash.patch

# 或者拆开看 diff
git apply --check docs/stash-archive/stash-0-V3.00.11-PR1-full-stash.patch
```

## 注意事项

- 这些 patch 是在**当前 HEAD `48c57a9d`** 视角下生成的 `git stash show -u -p` 输出
- 应用到更老 commit 时大概率会产生大量冲突，需手动 `git apply --reject` 或 `git apply --3way`
- patch 文件是**纯快照**，不代表未来必须恢复 —— 它们只是"drop 后悔药"
