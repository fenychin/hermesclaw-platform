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
