# 安全事件复盘：生产凭据泄露进 public 仓库 git 历史

- **严重度**：Critical（P0）
- **事件日期**：2026-08-13 复审发现（泄露 commit 更早引入）
- **泄露内容**：生产服务器 Web 登录明文密码 + root SSH 访问方式
- **状态**：密码已轮换（2026-08-13 Owner 确认），历史已清洗，误跟踪文件已清理，防线已加固

---

## 1. 事件概述

在 PR #29（N1 Capability Registry）的 Owner 级复审中，发现仓库为 **public**，且 git 历史中 `.claude/settings.json` 含生产环境明文凭据：

- 生产服务器 IP `139.224.245.136`（os.acadai.cn）
- `ssh root@139.224.245.136` 的 root 访问方式
- Web 登录明文密码：账号 `18578793222` / 密码 `Orrix@NewPass2026!`

同时发现两类误跟踪文件入库：
- `.workbuddy/`（内部工作日志 4 个）
- `apps/web/public/uploads/`（用户上传文件 13 个：docx/截图/prompt 文本）

另有独立泄露：`scripts/init-neon.mjs` 硬编码 Neon 数据库密码 `npg_uvSGAoebTq97`。

## 2. 泄露内容明细

| 项 | 内容 | 危害 |
|---|---|---|
| 生产登录凭据 | `email=18578793222, password=Orrix@NewPass2026!` | 攻击者可直接登录生产平台 |
| 生产服务器访问 | `ssh root@139.224.245.136` + 内部 docker 容器名/部署路径 | 暴露攻击面拓扑 |
| Neon 数据库密码 | `npg_uvSGAoebTq97` | 数据库访问 |
| 用户隐私数据 | uploads 下 13 个用户上传文件（含 docx/截图/prompt） | 用户隐私泄露 |
| 内部工作日志 | `.workbuddy/memory/*.md` | 内部信息泄露 |

## 3. 根因分析（多层防线失效）

| 层 | 应起的作用 | 实际失效 | 根因 |
|---|---|---|---|
| L1 源头 | 明文凭据不得进入任何持久化文件 | 调试生产登录时，把明文密码写进 `.claude/settings.json` 的 `permissions.allow` 命令 | **把 AI 工作台"预授权命令"当成了草稿纸，明文凭据被永久记录** |
| L2 提交 | 敏感文件不入库 | `.claude/settings.json` / `.workbuddy/` / `uploads/` 无 `.gitignore` 排除，被 `git add` 提交 | **缺乏"敏感文件/目录不入库"清单** |
| L3 CI | secret scanning 拦截 | 无凭据扫描 | **CI 无 gitleaks 类检查** |
| L4 仓库 | public 仓库高安全标准 | 无针对 public 的额外审查 | **仓库公开后未提升安全基线** |
| L5 流程 | PR 前 diff 范围检查 | 无 commit 数/文件数门禁 | **缺"diff 超任务范围即停"硬规则** |

**直接诱因链**：某次安全修复（VNC cookie 清理）调试时，需要 root SSH 到生产服务器验证登录，把含明文密码的 curl 命令加入 Claude Code 的 `permissions.allow` 便于自动执行 → 该配置随 `git add -A` 一起提交 → public 仓库立即公开。

## 4. 处置记录（已完成）

1. **密码轮换**：生产登录密码 + Neon 密码（2026-08-13 Owner 确认完成）。
2. **误跟踪文件清理**：`git rm --cached` 移除 `.claude/settings.json` / `.workbuddy/` / `uploads/`，补 `.gitignore`。
3. **历史清洗**：`git filter-repo` 移除三个误跟踪路径 + `--replace-text` 清除 Neon 密码，force push 全部 15+ 分支与全部 tags。
4. **验证**：`Orrix@NewPass` 与 `npg_uvSGAoebTq97` 在本地与远端 main 历史均 **0 commit 残留**。
5. **防线加固**：CI 接入 gitleaks；ai-task-protocol 加「创建 PR 前硬规则」。

## 5. 教训

1. **明文凭据零容忍**：任何文件（含 AI 工作台配置、脚本、日志、调试命令、注释）禁止出现明文密码/密钥/生产 SSH 命令；调试用环境变量或占位符。
2. **AI 工作台配置是敏感资产**：`.claude/settings.json` 的 `permissions.allow` 含完整预授权命令，等同敏感文件，必须本地化 + 不入库。
3. **敏感文件必须有清单**：`.claude/settings.json`、`.workbuddy/`、`public/uploads/`、`.env*`、`.pem`/`.key` 一律 gitignore。
4. **public 仓库必须 secret scanning**：gitleaks 是底线，不是可选。
5. **PR 前看两个数字**：`git log origin/<base>..HEAD --oneline | wc -l` 与 `git diff origin/<base>...HEAD --stat | tail -1`，超范围即停。这次事故若有人看这两个数字，不会发生。
6. **安全修复自身也可能引入泄露**：这次泄露发生在「安全修复」的调试过程中，安全相关调试命令更需脱敏。

## 6. 预防规则（已落地）

- `docs/ai-task-protocol.md`：创建 PR 前硬规则（commit/文件数门禁 + 凭据扫描 + CI 全绿才复审）
- `.github/workflows/ci.yml`：gitleaks 凭据扫描
- CLAUDE.md：见 §17「安全红线」（明文凭据禁令 + 敏感文件清单）

## 7. 复审要求

- 每月安全抽样：检查 `.gitignore` 覆盖是否完整、CI secret scan 是否拦截、public 仓库是否有新泄露。
- 任何「安全修复」commit 必须额外脱敏审查（本次教训）。
