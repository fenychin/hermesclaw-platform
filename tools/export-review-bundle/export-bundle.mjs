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
