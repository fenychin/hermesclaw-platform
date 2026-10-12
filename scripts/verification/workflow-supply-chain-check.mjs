/**
 * FIND-04 修复验证脚本：workflow 供应链锁定校验
 *
 * 校验 .github/workflows/*.yml + dependabot.yml：
 * 1. YAML 可解析（语法正确）；
 * 2. 所有 `uses:` 第三方 Action 引用为 `owner/repo@<40位SHA>`（含 `# vX.Y.Z` 版本注释）；
 * 3. 所有服务容器镜像带 `@sha256:` digest 锁定；
 * 4. 使用的 SHA 与白名单一致（防止手抄错位）。
 * 退出码非 0 即校验失败。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROOT = path.resolve(__dirname, "..", "..");
const WF_DIR = path.join(ROOT, ".github", "workflows");

const require = createRequire(path.join(ROOT, "apps/web", "package.json"));
const { parse } = require("yaml");

// 各 Action 允许的 SHA 白名单（来源：git ls-remote 上游 tag 实时核对，2026-09-07）
const SHA_ALLOWLIST = {
  "actions/checkout": "11d5960a326750d5838078e36cf38b85af677262",
  "pnpm/action-setup": "a3252b78c470c02df07e9d59298aecedc3ccdd6d",
  "actions/setup-node": "49933ea5288caeca8642d1e84afbd3f7d6820020",
  "actions/upload-artifact": "ea165f8d65b6e75b540449e92b4886f43607fa02",
  "gitleaks/gitleaks-action": "ff98106e4c7b2bc287b24eaf42907196329070c7",
  "docker/setup-buildx-action": "8d2750c68a42422c14e847fe6c8ac0403b4cbd6f",
  "docker/login-action": "c94ce9fb468520275223c153574b00df6fe4bcc9",
  "docker/build-push-action": "ca052bb54ab0790a636c9b5f226502c73d547a25",
};

const errors = [];
const files = fs.readdirSync(WF_DIR).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));

// 递归收集 uses: 值与 image: 值
function collect(node, out) {
  if (Array.isArray(node)) {
    node.forEach((n) => collect(n, out));
    return;
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "uses" && typeof v === "string") out.uses.push(v);
      if (k === "image" && typeof v === "string") out.images.push(v);
      collect(v, out);
    }
  }
}

for (const f of files) {
  const full = path.join(WF_DIR, f);
  const raw = fs.readFileSync(full, "utf8");
  let doc;
  try {
    doc = parse(raw);
  } catch (e) {
    errors.push(`[YAML] ${f} 解析失败: ${e.message}`);
    continue;
  }
  const out = { uses: [], images: [] };
  collect(doc, out);

  for (const u of out.uses) {
    // 本地 action（./path）与 docker:// 引用允许；owner/repo@ref 必须是 SHA
    if (u.startsWith("./") || u.startsWith("docker://")) continue;
    const m = u.match(/^([^@]+)@([0-9a-f]{40})$/);
    if (!m) {
      errors.push(`[USES] ${f}: "${u}" 未按 40 位 SHA 锁定`);
      continue;
    }
    const [, repo, sha] = m;
    const allowed = SHA_ALLOWLIST[repo];
    if (allowed && allowed !== sha) {
      errors.push(`[SHA] ${f}: ${repo} 的 SHA ${sha} 不在白名单（期望 ${allowed}）`);
    }
    // 行内注释在 YAML parse 时被剥离，必须对原文校验
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const lineRe = new RegExp(`uses:\\s*${esc(repo)}@${sha}\\s*#\\s*\\S+`);
    if (allowed && !lineRe.test(raw)) {
      errors.push(`[COMMENT] ${f}: ${repo} 缺少 "# vX.Y.Z" 版本注释（影响人工可读性与 dependabot 评审）`);
    }
  }

  for (const img of out.images) {
    if (!img.includes("@sha256:")) {
      errors.push(`[IMAGE] ${f}: "${img}" 未按 digest 锁定`);
    }
  }
  console.log(`✅ ${f}: uses=${out.uses.length}, images=${out.images.length}`);
}

// dependabot.yml 结构校验
const dbPath = path.join(ROOT, ".github", "dependabot.yml");
const dbDoc = parse(fs.readFileSync(dbPath, "utf8"));
if (dbDoc.version !== 2) errors.push("[DEPENDABOT] version 必须为 2");
const ecosystems = (dbDoc.updates || []).map((u) => u["package-ecosystem"]);
for (const need of ["github-actions", "npm"]) {
  if (!ecosystems.includes(need)) errors.push(`[DEPENDABOT] 缺少 ${need} ecosystem`);
}
console.log(`✅ dependabot.yml: ecosystems=${ecosystems.join(",")}`);

if (errors.length) {
  console.error("\n❌ 校验失败:");
  errors.forEach((e) => console.error("  " + e));
  process.exit(1);
}
console.log("\n✅ FIND-04 供应链锁定校验全部通过");
