/**
 * PPT 幻灯片模板拼接器（2026-11-04）
 *
 * 根源修复：对话生成 PPT 此前让模型一次性输出「完整 HTML 文档」（CSS + 全部页面 + JS），
 * glm-5.3 常思考模型 reasoning 计入 max_tokens，10 页瑞士风 deck 体量（15k-30k tokens）
 * 必然撞输出上限被硬截断，救捞后只剩前几页（2026-11-03 实测 32768 预算打满、仅存 3 页）。
 *
 * 对齐 guizang-ppt-skill 原版工作流（Step 2 拷贝模板 + Step 3 填充内容）：
 * 模板（CSS / WebGL 背景 / 翻页 JS / 动效引擎）由平台承载，模型只输出
 * `<section class="slide ...">` 页面块；本模块把页面块拼接进 vendored 模板的
 * SLIDES 插入区，产出完整单文件 HTML。
 *
 * 设计约束（对齐 deliverable-service 的 Fail-safe 风格）：
 * - 任何一步不满足（无 slides 围栏 / 风格不可判定）→ 返回 null，
 *   调用方保留模型原始输出，绝不阻断对话主链路；
 * - 模型输出完整 HTML 文档（未遵循 slides-only 指令）→ 返回 null，走既有全文档链路；
 * - 模板解析双通道（2026-11-11 裸文本根因修复）：磁盘 vendored guizang-ppt-skill 副本
 *   （.agents/skills/，resolveVendoredSkillDir 定位）优先，缺失时退回内嵌 bundle
 *   （ppt-deck-template-bundle.ts，随代码分发、零 fs 依赖）——生产 cwd / 部署形态漂移
 *   不再导致拼接永远失败；模板结构异常仍 Fail-safe 返回 null。
 * - 拼接产物由调用方（chat-route-service transformFinalContent）以 ```html 围栏形态
 *   回填消息终稿，打通前端预览 / 下载 / deliverable 产物沉淀三条链路。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { resolveVendoredSkillDir } from "@/lib/server/vendored-skill-sync";
import { PPT_TEMPLATE_A, PPT_TEMPLATE_B } from "@/lib/server/ppt-deck-template-bundle";

export type PptDeckStyle = "A" | "B";

/** slides-only 围栏体判定：含 `<section class="slide ...">` 页面块，且不是完整 HTML 文档 */
const SLIDES_SECTION_PATTERN = /<section[^>]*class\s*=\s*["'][^"']*slide[^"']*["'][^>]*>/i;
/** 完整 HTML 文档标记（有此标记说明模型未遵循 slides-only 指令，不拼接） */
const HTML_DOC_MARKER = /<!DOCTYPE\s+html|<html[\s>]/i;
/** 风格声明标记（由生成指令要求模型输出在围栏首行） */
const DECK_STYLE_MARKER = /<!--\s*deck-style:\s*(A|B)\s*-->/i;
/** 高亮色声明标记（可选；键见 THEME_KEYS） */
const DECK_ACCENT_MARKER = /<!--\s*deck-accent:\s*([a-zA-Z]+)\s*-->/i;

/** 闭合围栏（完整输出），与 deliverable-service 同源 */
const CLOSED_FENCE = /```([a-zA-Z0-9]*)\r?\n([\s\S]*?)```/g;
/** 未闭合围栏（输出被截断） */
const OPEN_FENCE_AT_END = /```html[ \t]*\r?\n([\s\S]+)$/i;

/** Style A（电子杂志）主题键 → themes.md 标题关键词 */
const STYLE_A_THEME_KEYS: Record<string, string> = {
  ink: "墨水经典",
  porcelain: "靛蓝瓷",
  forest: "森林墨",
  kraft: "牛皮纸",
  dune: "沙丘",
};
/** Style B（瑞士国际主义）主题键 → themes-swiss.md 标题关键词 */
const STYLE_B_THEME_KEYS: Record<string, string> = {
  ikb: "克莱因蓝",
  lemon: "柠檬黄",
  lime: "柠檬绿",
  orange: "安全橙",
};

interface SlideFence {
  /** 围栏内的页面块内容（已去除标记注释与首尾空白） */
  body: string;
  style: PptDeckStyle;
  /** true = 来自被截断的未闭合围栏（已做半标签修剪） */
  truncated: boolean;
}

/** 去掉末尾被切断的半个标签（最后一个 '<' 之后没有 '>'） */
function trimTrailingHalfTag(raw: string): string {
  const s = raw.trimEnd();
  const lastLt = s.lastIndexOf("<");
  if (lastLt > s.lastIndexOf(">")) return s.slice(0, lastLt);
  return s;
}

/** 依据风格提示词推断风格（无显式标记时兜底；两类特征都命中/都未命中返回 null） */
function inferDeckStyle(body: string): PptDeckStyle | null {
  const isB = /canvas-card|card-fill|card-accent|card-ink|card-outlined|grid-12|span-\d|kpi-tower|bar-tower|h-bar-chart|t-meta|t-cat|dot-mat|ring-mat|num-mega|h-statement|data-layout\s*=\s*"S\d/i.test(body);
  const isA = /stat-card|stat-nb|pipeline-section|pipeline-label|meta-row|img-cap|callout-src|grid-2-7-5|grid-2-6-6|grid-2-8-4/i.test(body);
  if (isB && !isA) return "B";
  if (isA && !isB) return "A";
  return null;
}

/**
 * 从 assistant 回复文本中抽取「slides-only 幻灯片围栏」。
 * - 优先取最后一个闭合围栏中满足 slides-only 判定的；
 * - 无闭合围栏时尝试文本末尾的未闭合 ```html（截断场景，做半标签修剪）；
 * - 风格以显式 deck-style 标记为准，缺失时按类名特征推断；两者皆不可判定 → null。
 */
export function extractSlideFence(text: string): SlideFence | null {
  if (!text || !text.includes("```")) return null;

  let best: { body: string; style: PptDeckStyle } | null = null;
  const fence = new RegExp(CLOSED_FENCE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = fence.exec(text)) !== null) {
    const body = match[2]?.trim();
    if (!body || !SLIDES_SECTION_PATTERN.test(body) || HTML_DOC_MARKER.test(body)) continue;
    const marker = body.match(DECK_STYLE_MARKER);
    const style = marker
      ? (marker[1].toUpperCase() as PptDeckStyle)
      : inferDeckStyle(body);
    if (!style) continue;
    best = { body, style };
  }
  if (best) return { body: best.body, style: best.style, truncated: false };

  // 截断救捞：slides-only 输出也可能撞预算（页数极多时），修剪后半标签后仍可拼接
  const open = text.match(OPEN_FENCE_AT_END);
  if (open) {
    const trimmed = trimTrailingHalfTag(open[1]);
    if (SLIDES_SECTION_PATTERN.test(trimmed) && !HTML_DOC_MARKER.test(trimmed)) {
      const marker = trimmed.match(DECK_STYLE_MARKER);
      const style = marker
        ? (marker[1].toUpperCase() as PptDeckStyle)
        : inferDeckStyle(trimmed);
      if (style) return { body: trimmed, style, truncated: true };
    }
  }
  return null;
}

// ─── 模板与主题色加载 ────────────────────────────────────────────

const TEMPLATE_FILES: Record<PptDeckStyle, string> = {
  A: "template.html",
  B: "template-swiss.html",
};
const THEME_FILES: Record<PptDeckStyle, string> = {
  A: "themes.md",
  B: "themes-swiss.md",
};

const templateCache = new Map<PptDeckStyle, string>();
const themePaletteCache = new Map<PptDeckStyle, Map<string, Record<string, string>>>();
/** 内嵌兜底只告警一次（避免每轮生成重复刷日志） */
let warnedEmbeddedFallback = false;

/** 从磁盘 vendored 资产读取模板（读不到返回 null） */
function loadTemplateFromDisk(style: PptDeckStyle): string | null {
  const dir = resolveVendoredSkillDir("guizang-ppt-skill");
  if (!dir) return null;
  try {
    return fs.readFileSync(path.join(dir, "assets", TEMPLATE_FILES[style]), "utf-8");
  } catch {
    return null;
  }
}

/** 内嵌模板兜底（2026-11-11）：磁盘缺失时使用随代码分发的生成副本（零 fs 依赖） */
export function loadEmbeddedTemplate(style: PptDeckStyle): string {
  const bundled = style === "A" ? PPT_TEMPLATE_A : PPT_TEMPLATE_B;
  if (!warnedEmbeddedFallback) {
    warnedEmbeddedFallback = true;
    console.warn(
      "[ppt-deck-stitch] vendored 模板不可读（cwd/部署形态漂移），使用内嵌模板兜底（ppt-deck-template-bundle.ts）",
    );
  }
  return bundled;
}

/**
 * 加载模板：磁盘 vendored 资产优先（与 SKILL.md 同源、可热更新），
 * 缺失时退回内嵌 bundle —— 拼接在任何 cwd / 部署形态下都不再因模板缺失返回 null
 * （此前生产镜像只拷贝仓库根 .agents 导致拼接永远失败、预览只剩裸文本）。
 */
function loadTemplate(style: PptDeckStyle): string {
  const cached = templateCache.get(style);
  if (cached) return cached;
  const template = loadTemplateFromDisk(style) ?? loadEmbeddedTemplate(style);
  templateCache.set(style, template);
  return template;
}

/** 从 themes*.md 解析「标题关键词 → { cssVar: value }」调色板表 */
function loadThemePalettes(style: PptDeckStyle): Map<string, Record<string, string>> {
  const cached = themePaletteCache.get(style);
  if (cached) return cached;
  const palettes = new Map<string, Record<string, string>>();
  const dir = resolveVendoredSkillDir("guizang-ppt-skill");
  const keywordOf = style === "A" ? STYLE_A_THEME_KEYS : STYLE_B_THEME_KEYS;
  if (dir) {
    try {
      const md = fs.readFileSync(path.join(dir, "references", THEME_FILES[style]), "utf-8");
      // 逐个 ```css 块，归属到其前方最近的 `## ` 标题（标题与代码块之间可能隔「适合/调性」段落）；
      // 标题关键词映射到稳定 key
      const blockRe = /```css\r?\n([\s\S]*?)```/g;
      let m: RegExpExecArray | null;
      while ((m = blockRe.exec(md)) !== null) {
        const beforeLines = md.slice(0, m.index).split(/\r?\n/);
        let title = "";
        for (let i = beforeLines.length - 1; i >= 0; i--) {
          const h = beforeLines[i].match(/^##\s+(.+)/);
          if (h) { title = h[1].trim(); break; }
        }
        if (!title) continue;
        const key = Object.entries(keywordOf).find(([, kw]) => title.includes(kw))?.[0];
        if (!key) continue;
        const vars: Record<string, string> = {};
        for (const line of m[1].split(/\r?\n/)) {
          const v = line.match(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/);
          if (v) vars[v[1]] = v[2].trim();
        }
        if (Object.keys(vars).length > 0) palettes.set(key, vars);
      }
    } catch {
      // 主题文件缺失 → 调色板为空，仅跳过换色，不影响拼接
    }
  }
  themePaletteCache.set(style, palettes);
  return palettes;
}

/** 把调色板变量替换进模板的 :root 定义（仅命中 `--name:value;` 定义形态，不影响 var() 使用处） */
function applyThemePalette(template: string, palette: Record<string, string>): string {
  let out = template;
  for (const [name, value] of Object.entries(palette)) {
    out = out.replace(new RegExp(`${name}\\s*:\\s*[^;]+;`), `${name}:${value};`);
  }
  return out;
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * 无脚本降级样式（2026-11-04，随 noscript 注入）：
 * 模板的横向翻页布局依赖 JS（#deck 为 position:fixed + 10000vw 横排 + transform 平移，
 * html/body 均 overflow:hidden）——在禁用脚本的预览沙箱（iframe sandbox 无 allow-scripts）
 * 中第 2 页起物理上不可达，只见封面。noscript 块在 JS 可用时被浏览器完全忽略
 * （模板体验零影响），JS 被禁用时把 deck 退化为纵向逐页滚动，保证内容完整可读。
 *
 * 覆盖点与两套模板（template.html / template-swiss.html）的布局机制一一对应：
 * - html,body overflow:hidden → 恢复滚动；
 * - #deck fixed/10000vw/flex 横排 → 静态文档流纵向排列；
 * - .slide 保持 100vw×100vh 逐页占满一屏，配 scroll-snap 逐页吸附；
 * - canvas 仅作装饰性背景（WebGL/ASCII），无脚本时不会绘制，隐藏以免混合模式染色；
 * - #nav/#hint 是 JS 翻页控件，无脚本时无意义，隐藏；
 * - [data-anim] 兜底强制可见（正常情况无 motion-ready 时默认可见，双保险）。
 */
const NOSCRIPT_FALLBACK_CSS = `
html,body{overflow:auto!important;overflow-x:hidden!important;height:auto!important}
#deck{position:static!important;width:100%!important;height:auto!important;transform:none!important;transition:none!important;display:block!important;flex-wrap:wrap!important;will-change:auto!important}
.slide{flex:none!important;width:100%!important;height:100vh!important;scroll-snap-align:start!important}
html{scroll-snap-type:y mandatory!important}
canvas{display:none!important}
#nav,#hint,#overview{display:none!important}
[data-anim]{opacity:1!important;transform:none!important}
`;

/** 把 noscript 降级块注入 head（JS 可用时浏览器忽略 noscript 内容，模板体验不变） */
function injectNoscriptFallback(head: string): string {
  const block = `<noscript><style>/* 无脚本降级：预览沙箱禁用 JS 时退化为纵向逐页滚动 */${NOSCRIPT_FALLBACK_CSS}</style></noscript>`;
  const closeIdx = head.toLowerCase().lastIndexOf("</head>");
  if (closeIdx < 0) return head;
  return `${head.slice(0, closeIdx)}${block}${head.slice(closeIdx)}`;
}

/** 从幻灯片内容推导 deck 标题（首个 h1/h2 文本），与 deliverable-service 的 deriveTitle 对齐 */
function deriveDeckTitle(slides: string, fallbackTitle: string): string {
  const heading = slides.match(/<h1[^>]*>([\s\S]*?)<\/h1>|<h2[^>]*>([\s\S]*?)<\/h2>/i);
  if (heading) {
    const raw = (heading[1] || heading[2] || "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (raw) return raw.slice(0, 120);
  }
  return fallbackTitle.trim().slice(0, 120) || "演示文稿";
}

/**
 * 把 slides-only 幻灯片围栏拼接进 vendored guizang-ppt-skill 模板，产出完整单文件 HTML。
 *
 * @param assistantText assistant 完整回复文本（从中抽取幻灯片围栏）
 * @param fallbackTitle 标题兜底（幻灯片内无 h1/h2 时用）
 * @returns 完整 HTML 文档；不满足拼接条件返回 null（调用方保留原始输出）
 */
export function stitchPptDeck(assistantText: string, fallbackTitle = ""): string | null {
  const fence = extractSlideFence(assistantText);
  if (!fence) return null;

  // 模板已由内嵌 bundle 兜底（loadTemplate 恒返回字符串），此处只需防模板结构异常
  const template = loadTemplate(fence.style);

  const deckOpen = '<div id="deck">';
  const navOpen = '<div id="nav">';
  const deckOpenIdx = template.indexOf(deckOpen);
  const navIdx = template.indexOf(navOpen);
  if (deckOpenIdx < 0 || navIdx < 0 || navIdx <= deckOpenIdx) return null;

  let head = template.slice(0, deckOpenIdx + deckOpen.length);
  const tail = template.slice(navIdx);

  // 无脚本降级（2026-11-04）：预览沙箱禁用 JS 时模板横向翻页布局不可达第 2 页起，
  // noscript 块把 deck 退化为纵向逐页滚动；JS 可用时浏览器忽略 noscript，零影响
  head = injectNoscriptFallback(head);

  // 高亮色切换（可选标记）：只换 :root 定义，模板其余部分全走 var()
  const accent = fence.body.match(DECK_ACCENT_MARKER);
  if (accent) {
    const palette = loadThemePalettes(fence.style).get(accent[1].toLowerCase());
    if (palette) head = applyThemePalette(head, palette);
  }

  // 剥离标记注释行（deck-style / deck-accent 不进入产物正文）
  const slides = fence.body
    .replace(/<!--\s*deck-(?:style|accent):[^>]*-->/gi, "")
    .trim();

  const title = escapeHtmlAttr(deriveDeckTitle(slides, fallbackTitle));
  return `${head}\n${slides}\n</div>\n\n${tail}`.replace(
    /<title>[^<]*<\/title>/i,
    `<title>${title}</title>`,
  );
}
