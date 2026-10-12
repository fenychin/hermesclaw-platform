/**
 * FIND-05 修复验证脚本：docker-compose 环境变量注入链校验
 *
 * 背景：.env 中配置的变量若未列入 compose 的 `environment:`，永远不会进入容器
 * （曾导致 SMTP_ALLOW_INSECURE_TLS / HTML_PROMPT_ALWAYS_ON / VENDORED_SKILL_SYNC_ENABLED /
 *  SKILLS_ROOT 静默失效——即“样例有值但容器收不到”的配置假象）。
 *
 * ⚠️ 合并键陷阱（本脚本存在的核心原因）：yaml 包（YAML 1.2）默认不解析 `<<:` 合并键，
 * docker-compose.bluegreen.yml 的 app-blue/app-green 经 `<<: *app-common` 继承的
 * environment 在默认 parse 下恒为空——曾造成“env(0)”校验误报。必须显式传
 * `{ merge: true }` 才能还原容器实际可见的变量集合。
 *
 * 校验内容：
 * 1. 两份 compose 文件 YAML 可解析（merge 键正确展开）；
 * 2. 目标应用服务（prod: app；bluegreen: app-blue/app-green）包含全部必需注入变量；
 * 3. 布尔开关（含 4 个生产安全门禁）的容器可见默认值为字面量 true/false；
 *    透传形态（${VAR} / ${VAR:?msg} / $VAR / KEY: 空值 / - KEY）由宿主环境决定，
 *    静态不可判定故跳过，运行期由 env.ts 严格语义校验兜底
 *    （"1"/"yes" 等值会启动失败而非静默失效，默认值必须与之一致）。
 *
 * 适用范围：基于各文件显式 `environment:` 建模（本仓库两份 compose 均如此），
 * 不解析 `env_file:` 与 override 叠加；若引入需先扩展本脚本。
 *
 * 用法：node scripts/verification/compose-env-passthrough-check.mjs [额外必需变量...]
 * 退出码非 0 即校验失败。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROOT = path.resolve(__dirname, "..", "..");
const COMPOSE_DIR = path.join(ROOT, "docker");

const require = createRequire(path.join(ROOT, "apps/web", "package.json"));
const YAML = require("yaml");

// 必需注入变量基线（FIND-01/05 修复涉及、历史上曾从注入链丢失的变量）
const BASELINE_REQUIRED = [
  // mail-service SMTP 家族
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_USER",
  "SMTP_PASSWORD",
  "SMTP_TLS",
  "SMTP_SSL",
  "SMTP_ALLOW_INSECURE_TLS",
  "EMAILS_FROM_NAME",
  // Agent 行为开关（FIND-05）
  "HTML_PROMPT_ALWAYS_ON",
  "VENDORED_SKILL_SYNC_ENABLED",
  "SKILLS_ROOT",
  // 生产安全门禁
  "DEV_BYPASS_AUTH",
  "HERMES_USE_MOCK",
  "OPENCLAW_USE_MOCK",
  "DISABLE_TURNSTILE",
];

// 布尔开关：容器内最终默认值必须为字面量 true/false
const BOOLEAN_FLAGS = [
  "HTML_PROMPT_ALWAYS_ON",
  "VENDORED_SKILL_SYNC_ENABLED",
  "SMTP_TLS",
  "SMTP_SSL",
  "SMTP_ALLOW_INSECURE_TLS",
  // 生产安全门禁（env.ts 生产环境 === "true" 即启动报错）
  "DEV_BYPASS_AUTH",
  "HERMES_USE_MOCK",
  "OPENCLAW_USE_MOCK",
  "DISABLE_TURNSTILE",
];

// 各 compose 文件中承载应用环境的待检服务（显式列出，避免自动发现误判）
const TARGETS = [
  { file: "docker-compose.prod.yml", services: ["app"] },
  { file: "docker-compose.bluegreen.yml", services: ["app-blue", "app-green"] },
];

// CLI 额外必需变量（用于演练/扩展基线）
const extraRequired = process.argv.slice(2);
const requiredVars = [...BASELINE_REQUIRED, ...extraRequired];

const errors = [];

// 宿主透传哨兵：最终值由宿主/上游环境决定，静态不可判定，运行期由 env.ts 校验兜底
const PASSTHROUGH = Symbol("passthrough");

// 解析 environment 的 map / list 两种形态，统一为 { KEY: value }；
// 透传形态——map 空值（KEY:）与 list 裸键（- KEY，无 =）——是 compose 的合法注入方式，
// 必须计为“已注入”，不得丢弃或误读为字面量 "null"
function normalizeEnv(env) {
  if (!env) return {};
  const out = {};
  if (Array.isArray(env)) {
    for (const item of env) {
      const s = String(item);
      const eq = s.indexOf("=");
      if (eq === -1) out[s.trim()] = PASSTHROUGH;
      else if (eq > 0) out[s.slice(0, eq)] = s.slice(eq + 1);
    }
  } else {
    for (const [k, v] of Object.entries(env)) {
      out[k] = v === null || v === undefined ? PASSTHROUGH : v;
    }
  }
  return out;
}

// 解析插值的静态可判定终值：字面量原样返回；"${VAR:-d}" / "${VAR-d}" 解包出 d
// （支持嵌套默认）；透传形态——${VAR} / ${VAR:?msg} / ${VAR?msg} / $VAR——返回 PASSTHROUGH
function resolveFinalValue(value, depth = 0) {
  if (value === PASSTHROUGH) return PASSTHROUGH;
  const s = String(value);
  if (depth >= 8) return s; // 病态深嵌套按字面量暴露，交由 [BOOL] 报告
  const m = s.match(/^\$\{[A-Za-z_][A-Za-z0-9_]*(:?[-?][\s\S]*)?\}$/);
  if (m) {
    let rest = m[1];
    if (rest === undefined) return PASSTHROUGH; // ${VAR}（无操作符）
    if (rest.startsWith(":")) rest = rest.slice(1);
    const op = rest[0];
    if (op === "?" || op === undefined) return PASSTHROUGH; // ${VAR:?msg} / ${VAR?msg}
    if (op === "-") return resolveFinalValue(rest.slice(1), depth + 1); // :- 与 - 的默认值
    return s; // 其余非法形态按字面量暴露
  }
  if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return PASSTHROUGH; // 裸 $VAR
  return s;
}

for (const { file, services } of TARGETS) {
  const full = path.join(COMPOSE_DIR, file);
  let doc;
  try {
    doc = YAML.parse(fs.readFileSync(full, "utf8"), { merge: true });
  } catch (e) {
    errors.push(`[YAML] ${file} 解析失败: ${e.message}`);
    continue;
  }
  const defined = Object.keys(doc?.services || {});
  for (const svc of services) {
    const def = doc?.services?.[svc];
    if (!def) {
      errors.push(`[SERVICE] ${file}: 目标服务 "${svc}" 不存在（现有: ${defined.join(", ")}）`);
      continue;
    }
    const env = normalizeEnv(def.environment);
    const keys = Object.keys(env);
    if (keys.length === 0) {
      errors.push(
        `[EMPTY] ${file}:${svc} 合并键展开后 environment 为空——检查 anchor（<<:）定义是否被移除`,
      );
      continue;
    }
    const missing = requiredVars.filter((k) => !keys.includes(k));
    if (missing.length) {
      errors.push(`[MISSING] ${file}:${svc} 缺失注入变量: ${missing.join(", ")}`);
    }
    for (const flag of BOOLEAN_FLAGS) {
      if (!(flag in env)) continue;
      const v = resolveFinalValue(env[flag]);
      if (v === PASSTHROUGH) continue; // 透传形态静态不可判定，由 env.ts 启动期校验兜底
      if (v !== "true" && v !== "false") {
        errors.push(
          `[BOOL] ${file}:${svc} ${flag} 默认值 "${v}" 非字面量 true/false（与 env.ts 严格语义校验冲突）`,
        );
      }
    }
    console.log(
      `✅ ${file}:${svc}: env=${keys.length} 键，必需变量 ${requiredVars.length - missing.length}/${requiredVars.length} 达标`,
    );
  }
}

if (errors.length) {
  console.error("\n❌ 校验失败:");
  errors.forEach((e) => console.error("  " + e));
  process.exit(1);
}
console.log("\n✅ compose 环境变量注入链校验全部通过（合并键已正确展开）");
