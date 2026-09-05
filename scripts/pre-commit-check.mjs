#!/usr/bin/env node
/**
 * 提交前完整性检查（pre-commit-check）
 *
 * 事故背景（2026-08-25）：昨天 05:06 会话把 plugin-market + P1 chat 的 WIP 改动 stash 后
 * 忘记 pop，后续提交（0fd7e422 / 8e9a7026）只提交了 untracked 新文件，stash 中的已跟踪文件
 * 修改（chat-handler 插件工具、chat-route-service、validators、docker-compose.prod 蓝绿寻址）
 * 全部遗漏，甚至出现"测试文件已提交、实现未提交"的分离。直到今天审查才从 stash@{0} 恢复。
 *
 * 本脚本在每次提交前执行以下红线检查，防止同类疏漏再次发生：
 *   1. git stash list 必须为空（有 stash 必须显式处理：pop 并入 或 确认丢弃）
 *   2. 无未推送提交（origin/当前分支 之后的 commit 必须先 push，防止"已提交但没同步"）
 *   3. 已跟踪文件修改 + 未跟踪新文件一并展示，强制全量核对（防止只提交一半）
 *
 * 用法：
 *   node scripts/pre-commit-check.mjs           # 全部检查，发现问题以非 0 退出
 *   node scripts/pre-commit-check.mjs --stash-only  # 仅检查 stash（最关键的防线）
 */
import { execSync } from "node:child_process";

const run = (cmd) => {
  try {
    return execSync(cmd, { encoding: "utf8", cwd: process.cwd() }).trim();
  } catch {
    return "";
  }
};

const errors = [];
const warnings = [];

// ── 1. stash 红线：任何 stash 都必须显式处理 ─────────────────────────────
// 历史遗留豁免：消息中明确标注 leave alone / unrelated workspace files 的 stash
// 视为"用户已知晓且决定不动"（如 stash@{1} WIP previous sprint、stash@{2} 临时），
// 不再阻断；其余 stash 一律要求显式处理（pop 并入 或 确认后 drop）。
const stashLines = run("git stash list").split("\n").filter(Boolean);
const legacyStash = stashLines.filter(
  (l) => /leave alone|unrelated workspace files/i.test(l),
);
const pendingStash = stashLines.filter(
  (l) => !/leave alone|unrelated workspace files/i.test(l),
);
if (pendingStash.length) {
  errors.push(`❌ 存在未处理 stash（必须 pop 并入或确认后 drop 才能提交）:\n${pendingStash.join("\n")}`);
} else {
  console.log("✅ 无待处理 stash（历史遗留 leave alone 除外）");
}

// ── 2. 未推送提交红线 ─────────────────────────────────────────────────────
const branch = run("git branch --show-current");
if (branch) {
  const hasUpstream = run(`git rev-parse --verify refs/remotes/origin/${branch}`);
  const unpushed = hasUpstream ? run(`git log --oneline refs/remotes/origin/${branch}..HEAD`) : "";
  if (unpushed) {
    errors.push(`❌ 存在 ${unpushed.split("\n").length} 个未推送提交（origin/${branch} 落后）:\n${unpushed}`);
  } else {
    console.log(`✅ 无未推送提交 (${branch})`);
  }
}

if (process.argv.includes("--stash-only")) {
  if (errors.length) {
    console.error("\n" + errors.join("\n"));
    process.exit(1);
  }
  process.exit(0);
}

// ── 3. 工作区全量核对（只读展示，不阻塞）─────────────────────────────────
const staged = run("git diff --cached --name-only");
const unstaged = run("git diff --name-only");
const untracked = run("git ls-files --others --exclude-standard");
if (staged) {
  console.log(`\n📦 已暂存（即将提交）: ${staged.split("\n").length} 个文件`);
  staged.split("\n").forEach((f) => console.log("   + " + f));
}
if (unstaged) {
  warnings.push(`⚠️ 存在 ${unstaged.split("\n").length} 个已跟踪文件修改未暂存:\n${unstaged.split("\n").map((f) => "   M " + f).join("\n")}`);
}
if (untracked) {
  warnings.push(`⚠️ 存在 ${untracked.split("\n").length} 个未跟踪新文件（检查是否本应一并提交）:\n${untracked.split("\n").map((f) => "   ?? " + f).join("\n")}`);
}

if (warnings.length) console.warn("\n" + warnings.join("\n"));

// ── 4. 品牌泄漏红线（2026-09-03 事故：用户可见文案残留 legacy 品牌词）────
try {
  execSync("node scripts/brand-leak-check.mjs", { encoding: "utf8", stdio: "pipe" });
  console.log("✅ 品牌泄漏扫描通过（pnpm check:brand）");
} catch (e) {
  errors.push(
    `❌ 品牌泄漏扫描未通过（用户可见面残留 legacy 品牌词，改从 branding.ts 读取）:\n` +
      String(e.stdout || e.message),
  );
}

// ── 汇总 ──────────────────────────────────────────────────────────────────
if (errors.length) {
  console.error("\n🚫 提交被阻断，先解决红线问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("\n✅ 提交前检查通过，可以提交。");
