// @vitest-environment node
/**
 * 设计 token 静态守卫（长期红线）
 *
 * 背景（2026-11-11）：「新版本已就绪」横幅的「立即体验」按钮曾使用
 * `bg-brand-primary` + `text-primary-foreground`。Tailwind v4 只生成
 * `globals.css` 的 `@theme inline` 中注册过的工具类，`brand-primary`
 * 未注册 → 背景不渲染；而 `text-primary-foreground` 在深浅两套主题下
 * 都与 `--card` 同色 → 按钮文字完全不可见，用户只看到「稍后」。
 *
 * 本守卫用 Tailwind 官方设计系统编译器逐条校验源码中出现的工具类：
 * 内置调色板与已注册语义 token 之外的颜色 / 圆角 / 间距 / 字体类一律视为违规。
 * 之所以不手写 token 白名单：编译器即真值来源，新增 token 只需注册进
 * `@theme inline`，无需同步修改测试。
 *
 * 覆盖范围：`className=` / `classNames=` 属性，以及 cn / clsx / classNames /
 * twMerge / twJoin / cva 调用内的字符串字面量。含 `${}` 插值的模板字面量
 * 无法静态判定，跳过（动态类名不属于本守卫的职责）。
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { __unstable__loadDesignSystem } from "tailwindcss";

const WEB_ROOT = path.resolve(__dirname, "../..");
const SRC_ROOT = path.join(WEB_ROOT, "src");
const THEME_ENTRY = path.join(SRC_ROOT, "app/globals.css");

/** 参与校验的工具类前缀：颜色 + @theme inline 注册的 radius / spacing / font */
const UTILITY_PREFIXES = [
  // 颜色
  "bg", "text", "border", "ring", "fill", "stroke", "from", "via", "to",
  "divide", "outline", "decoration", "shadow", "placeholder", "caret",
  "accent", "drop-shadow", "inset-shadow", "inset-ring",
  // 圆角 / 间距 / 字体
  "rounded", "font", "tracking", "leading",
  "p", "px", "py", "pt", "pb", "pl", "pr", "ps", "pe",
  "m", "mx", "my", "mt", "mb", "ml", "mr", "ms", "me",
  "gap", "gap-x", "gap-y", "space-x", "space-y",
  "w", "h", "size", "min-w", "min-h", "max-w", "max-h",
  "inset", "inset-x", "inset-y", "top", "right", "bottom", "left",
];

/**
 * 确实要写在 className 里、但不是 Tailwind 工具类的自定义标记类。
 * 目前没有；出现第三方库要求注入的钩子类时再登记，禁止用它掩盖拼写错误。
 */
const ALLOWED_NON_UTILITY = new Set<string>();

const SCAN_EXTENSIONS = new Set([".ts", ".tsx"]);
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "__tests__", "test", "e2e"]);

/* ------------------------------------------------------------------ */
/* 样式表解析：把 globals.css 的 @import 链展开后交给 Tailwind 设计系统 */
/* ------------------------------------------------------------------ */

function resolveStylesheet(id: string, base: string): { path: string; base: string; content: string } {
  const load = (file: string) => ({
    path: file,
    base: path.dirname(file),
    content: fs.readFileSync(file, "utf8"),
  });

  if (id.startsWith(".") || path.isAbsolute(id)) {
    const target = path.resolve(base, id);
    for (const candidate of [target, `${target}.css`, path.join(target, "index.css")]) {
      if (fs.existsSync(candidate)) return load(candidate);
    }
    throw new Error(`无法解析样式表：${id}（base=${base}）`);
  }

  // 裸包名 / 包内子路径（如 shadcn/tailwind.css）→ 读 package.json 的 style/main
  const segments = id.split("/");
  const pkgName = id.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
  const subpath = segments.slice(id.startsWith("@") ? 2 : 1).join("/");
  const pkgDir = path.join(WEB_ROOT, "node_modules", ...pkgName.split("/"));
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const entry = pkg.exports?.[subpath ? `./${subpath}` : "."];
  const candidates = [
    typeof entry === "object" ? entry.style ?? entry.import ?? entry.default : undefined,
    subpath || undefined,
    pkg.style,
    pkg.main,
    "index.css",
  ].filter((rel): rel is string => typeof rel === "string");

  for (const rel of candidates) {
    const file = path.resolve(pkgDir, rel);
    if (file.endsWith(".css") && fs.existsSync(file)) return load(file);
  }
  throw new Error(`无法解析样式表：${id}`);
}

let designSystemPromise: ReturnType<typeof __unstable__loadDesignSystem> | null = null;

function loadDesignSystem() {
  designSystemPromise ??= __unstable__loadDesignSystem(
    fs.readFileSync(THEME_ENTRY, "utf8"),
    {
      base: path.dirname(THEME_ENTRY),
      loadStylesheet: async (id, base) => resolveStylesheet(id, base),
    },
  );
  return designSystemPromise;
}

/* ------------------------------------------------------------------ */
/* 源码扫描                                                           */
/* ------------------------------------------------------------------ */

interface Region {
  start: number;
  content: string;
  /** true = content 本身就是类名字符串（className="…"）；false = 需要再解析其中的字符串字面量 */
  literal: boolean;
}

function skipString(src: string, start: number): number {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === "\\") { i += 2; continue; }
    if (src[i] === quote) return i + 1;
    i++;
  }
  return i;
}

function skipBalanced(src: string, start: number, open: string, close: string): number {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") { i = skipString(src, i); continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return i;
}

const PROP_RE = /\bclassNames?\s*=\s*/g;
const CALL_RE = /\b(?:cn|clsx|classNames|twMerge|twJoin|cva)\s*\(/g;

function findRegions(src: string): Region[] {
  const regions: Region[] = [];

  PROP_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROP_RE.exec(src))) {
    let i = PROP_RE.lastIndex;
    while (i < src.length && /\s/.test(src[i])) i++;
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = skipString(src, i);
      regions.push({ start: i + 1, content: src.slice(i + 1, end - 1), literal: true });
      PROP_RE.lastIndex = end;
    } else if (ch === "{") {
      const end = skipBalanced(src, i, "{", "}");
      regions.push({ start: i + 1, content: src.slice(i + 1, end - 1), literal: false });
      PROP_RE.lastIndex = end;
    }
  }

  CALL_RE.lastIndex = 0;
  while ((match = CALL_RE.exec(src))) {
    const open = src.indexOf("(", match.index);
    const end = skipBalanced(src, open, "(", ")");
    regions.push({ start: open + 1, content: src.slice(open + 1, end - 1), literal: false });
    CALL_RE.lastIndex = end;
  }

  return regions;
}

const LITERAL_RE = /"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\]*)`/g;

function isCandidateToken(token: string): boolean {
  if (token.length === 0 || token.length > 120) return false;
  if (/[\s{}"'`,;$\\<>^@|~]/.test(token)) return false;
  return /[a-zA-Z]/.test(token);
}

/** 去掉变体前缀（hover: / md: / data-[…]:）与 important / 负值前缀，取基础工具类 */
function baseUtility(token: string): string {
  const lastColon = token.lastIndexOf(":");
  let utility = lastColon >= 0 ? token.slice(lastColon + 1) : token;
  if (utility.startsWith("!")) utility = utility.slice(1);
  if (utility.startsWith("-")) utility = utility.slice(1);
  return utility;
}

function isTrackedUtility(token: string): boolean {
  const utility = baseUtility(token);
  return UTILITY_PREFIXES.some((prefix) => utility.startsWith(`${prefix}-`));
}

function extractTokens(region: Region): string[] {
  const tokens: string[] = [];
  const collect = (raw: string) => {
    for (const token of raw.split(/\s+/)) {
      if (isCandidateToken(token)) tokens.push(token);
    }
  };

  if (region.literal) {
    // className="…" / className={`…`}（含插值的模板在下方跳过）
    if (!region.content.includes("${")) collect(region.content);
    return tokens;
  }

  LITERAL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LITERAL_RE.exec(region.content))) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    // 含插值的模板字面量：动态类名无法静态判定
    if (match[3] !== undefined && raw.includes("${")) continue;
    collect(raw);
  }
  return tokens;
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectSourceFiles(path.join(dir, entry.name), out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SCAN_EXTENSIONS.has(path.extname(entry.name))) continue;
    if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
    out.push(path.join(dir, entry.name));
  }
  return out;
}

function buildLineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineAt(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/* ------------------------------------------------------------------ */
/* 断言                                                               */
/* ------------------------------------------------------------------ */

describe("设计 token 守卫", () => {
  it("源码中的颜色 / 圆角 / 间距 / 字体工具类必须可被 Tailwind 编译", async () => {
    const designSystem = await loadDesignSystem();
    const occurrences = new Map<string, Set<string>>();
    let trackedTokenCount = 0;

    for (const file of collectSourceFiles(SRC_ROOT)) {
      const src = fs.readFileSync(file, "utf8");
      const lineStarts = buildLineStarts(src);
      const relative = path.relative(WEB_ROOT, file).split(path.sep).join("/");

      for (const region of findRegions(src)) {
        for (const token of extractTokens(region)) {
          if (!isTrackedUtility(token)) continue;
          trackedTokenCount++;
          const where = `${relative}:${lineAt(lineStarts, region.start)}`;
          const locations = occurrences.get(token) ?? new Set<string>();
          locations.add(where);
          occurrences.set(token, locations);
        }
      }
    }

    // 防止提取器失效后测试「假绿」
    expect(trackedTokenCount).toBeGreaterThan(200);

    const candidates = [...occurrences.keys()].filter((token) => !ALLOWED_NON_UTILITY.has(baseUtility(token)));
    const compiled = designSystem.candidatesToCss(candidates);

    const violations = candidates
      .map((token, index) => (compiled[index] === null ? token : null))
      .filter((token): token is string => token !== null)
      .sort()
      .map((token) => `${token}  ←  ${[...occurrences.get(token)!].join(", ")}`);

    expect(violations).toEqual([]);
  });
});
