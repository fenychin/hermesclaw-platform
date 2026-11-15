/**
 * HTML 演示文稿 → PPTX 转换服务（2026-11-03，V2 风格化重构）
 *
 * 「我的产物」下载 .pptx：把沉淀的完整 HTML deck（pptx-deck 插件契约产物，
 * 章节即页：`<section>` / `.slide` / `.deck-page` 等）转换为真正的 PowerPoint
 * 文件（16:9）。
 *
 * V2：对齐 @zhj7860/ppt（ppt-generator skill）的乔布斯风极简科技感设计语言——
 *   - 统一深色底（#0A0A0A）+ 蓝/紫/青模糊光斑装饰，全套页面同一视觉体系
 *   - 白色大标题（粗黑）+ 灰 #9CA3AF 正文 + 品牌色点缀
 *   - 页面类型版式：封面 / 冲击 / 金句 / 步骤 / 数据 / 对比 / 列表 / 结尾 / 内容页
 *     （类型来源：HTML class 优先，其次内容启发式推断）
 *   - 图文并茂：data URI 直接内嵌；http(s) 图片服务端下载后内嵌（超时/非图/超限
 *     均 fail-soft 跳过，不影响文字）
 *
 * 解析用 jsdom（apps/web 既有依赖），生成用 pptxgenjs（Node 原生）。
 * Fail-soft：单页解析异常跳过该页；单图下载失败不阻断整页。
 */

/** PPTX 尺寸（16:9 英寸） */
const SLIDE_W = 13.33;
const SLIDE_H = 7.5;

// ── 主题常量（@zhj7860/ppt design-spec 对齐）──
const THEME = {
  bg: "0A0A0A", // 深色底
  title: "FFFFFF", // 主文字白
  body: "9CA3AF", // 辅助文字灰
  bodyBright: "D1D5DB", // 列表正文亮灰
  accent: "3B82F6", // 蓝
  accent2: "8B5CF6", // 紫
  accent3: "06B6D4", // 青
  good: "4ADE80", // 对比页「新」绿
  bad: "F87171", // 对比页「旧」红
  quoteMark: "4B5563", // 引号装饰深灰
  font: "Microsoft YaHei",
} as const;

/** 光斑轮换配色（蓝/紫/青） */
const SPOT_COLORS = [THEME.accent, THEME.accent2, THEME.accent3];

/** 页面类型（对齐 ppt skill slide-types.md 八型 + 内容页兜底） */
type SlideKind = "cover" | "impact" | "quote" | "step" | "data" | "compare" | "list" | "ending" | "content";

interface ParsedSlide {
  /** class 显式标注的类型；null = 启发式推断 */
  kindHint: SlideKind | null;
  title: string;
  bullets: string[];
  /** 图片源列表：data URI 或 http(s) URL（渲染前统一下载/内嵌，≤2 张） */
  imageSrcs: string[];
  /** 页面含 blockquote（金句启发式依据） */
  hasQuote: boolean;
}

/** 从整篇 deck HTML 中抽取分页元素：section 优先，其次 .slide/.deck-page/[class*=slide] */
function selectSlideElements(doc: Document): Element[] {
  const bySection = [...doc.querySelectorAll("section")];
  if (bySection.length > 0) return bySection;
  const byClass = [...doc.querySelectorAll<HTMLElement>(".slide, .deck-page, [class*='slide'], [class*='page-']")];
  if (byClass.length > 0) return byClass;
  return [];
}

/** class 中显式的页面类型（cover/impact/quote/step/data/compare/list/ending） */
function kindFromClass(el: Element): SlideKind | null {
  const cls = (el.getAttribute("class") ?? "").toLowerCase();
  const kinds: SlideKind[] = ["cover", "impact", "quote", "step", "data", "compare", "list", "ending"];
  return kinds.find((k) => cls.includes(k)) ?? null;
}

/** 数据页大字：独立数字/百分比/倍数 token（如 10x、98%、3 倍） */
const BIG_TEXT_RE = /^[+-]?\d[\d,.]*\s*(%|x|X|×|\+|万|亿|倍)?$/;

/** 单页 → 结构化内容；fail-soft：异常返回 null 由调用方跳过 */
function parseSlide(el: Element): ParsedSlide | null {
  try {
    const text = (sel: string) =>
      [...el.querySelectorAll(sel)]
        .map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim())
        .filter(Boolean);

    const headings = text("h1, h2, h3");
    const title = headings[0] ?? "";

    // 要点：p / li / blockquote / h4-h6（排除标题重复项与 script/style）
    const bulletTexts = [
      ...text("p, li, blockquote, h4, h5, h6, td, th"),
    ].filter((t) => t !== title);

    // 去重并限流（每页 ≤12 条要点，单条 ≤300 字符）
    const seen = new Set<string>();
    const bullets: string[] = [];
    for (const t of bulletTexts) {
      const key = t.slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);
      bullets.push(t.length > 300 ? `${t.slice(0, 297)}…` : t);
      if (bullets.length >= 12) break;
    }

    // 图片：data URI 直接内嵌；http(s) 交给渲染期下载（均 fail-soft）
    const imageSrcs: string[] = [];
    for (const img of [...el.querySelectorAll("img[src]")].slice(0, 2)) {
      const src = img.getAttribute("src") ?? "";
      if (/^data:image\//.test(src) && src.length < 8_000_000) imageSrcs.push(src);
      else if (/^https?:\/\//.test(src)) imageSrcs.push(src);
    }

    if (!title && bullets.length === 0 && imageSrcs.length === 0) return null;
    return {
      kindHint: kindFromClass(el),
      title,
      bullets,
      imageSrcs,
      hasQuote: el.querySelector("blockquote") !== null || /["“」]/.test(bullets[0] ?? ""),
    };
  } catch {
    return null;
  }
}

/** 内容启发式 → 页面类型（class 显式标注优先） */
function classifySlide(s: ParsedSlide, index: number): SlideKind {
  if (s.kindHint) return s.kindHint;
  const joined = [s.title, ...s.bullets].join(" ");
  if (s.hasQuote && s.title.length <= 60) return "quote";
  if (/谢谢|thank|ending|扫码|现在就|开始行动/i.test(joined)) return "ending";
  // 数据页：标题或首要点是独立数字 token（10x / 98% / 3 倍…）
  const bigCandidate = [s.title, s.bullets[0] ?? ""].find((t) => t && BIG_TEXT_RE.test(t) && t.length <= 12);
  if (bigCandidate && s.bullets.length <= 2) return "data";
  // 步骤页：标题以编号开头（01 / 第 3 步 / Step 2）
  if (/^(第?\s*\d{1,2}\s*[.、步]|step\s*\d)/i.test(s.title)) return "step";
  // ≥3 条要点 → 列表页；无要点短标题 → 冲击页；首页 → 封面
  if (s.bullets.length >= 3 && s.imageSrcs.length === 0) return "list";
  if (s.bullets.length === 0 && s.title.length <= 40 && s.imageSrcs.length === 0) {
    return index === 0 ? "cover" : "impact";
  }
  if (index === 0 && s.bullets.length <= 1) return "cover";
  return "content";
}

/** 无分页结构的降级：整篇按标题 + 段落生成单页/多页 */
function parseWholeDoc(doc: Document): ParsedSlide[] {
  const body = doc.body ?? doc.documentElement;
  const headings = [...body.querySelectorAll("h1, h2, h3")].map(
    (n) => (n.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
  const paragraphs = [...body.querySelectorAll("p, li, blockquote")]
    .map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  if (headings.length === 0 && paragraphs.length === 0) {
    const raw = (body.textContent ?? "").replace(/\s+/g, " ").trim();
    return raw ? [{ kindHint: null, title: raw.slice(0, 80), bullets: raw.length > 80 ? [raw.slice(80, 380)] : [], imageSrcs: [], hasQuote: false }] : [];
  }

  // 有标题：每个标题一页；无标题：段落按 8 条一页切分
  if (headings.length > 0) {
    return headings.slice(0, 50).map((h) => ({ kindHint: null, title: h, bullets: [], imageSrcs: [], hasQuote: false }))
      .map((s, i) => ({ ...s, bullets: paragraphs.slice(i * 8, i * 8 + 8) }));
  }
  const pages: ParsedSlide[] = [];
  for (let i = 0; i < paragraphs.length; i += 8) {
    pages.push({ kindHint: null, title: `第 ${pages.length + 1} 页`, bullets: paragraphs.slice(i, i + 8), imageSrcs: [], hasQuote: false });
  }
  return pages;
}

/** http(s) 图片 → data URI（8s 超时 / 仅 image/* / ≤8MB，失败返回 null） */
async function fetchImageAsDataUri(url: string): Promise<string | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8_000);
    const res = await fetch(url, { signal: ctrl.signal, redirect: "follow" });
    clearTimeout(timer);
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
    if (!type.startsWith("image/")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 8_000_000) return null;
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export interface HtmlToPptxResult {
  buffer: Buffer;
  slideCount: number;
}

// ── 渲染辅助 ─────────────────────────────────────────────────────────────

type Slide = ReturnType<import("pptxgenjs").default["addSlide"]>;

/** 每页统一：深色底 + 1~3 个蓝/紫/青光斑（大椭圆高透明模拟模糊光晕） */
function paintBackground(s: Slide, pptx: import("pptxgenjs").default, pageIndex: number, strong = false) {
  s.background = { color: THEME.bg };
  const n = strong ? 3 : 2;
  for (let i = 0; i < n; i += 1) {
    const color = SPOT_COLORS[(pageIndex + i) % SPOT_COLORS.length];
    const baseX = 1.2 + ((pageIndex * 1.7 + i * 4.3) % 9);
    const baseY = 0.6 + ((pageIndex * 1.1 + i * 2.6) % 4);
    s.addShape(pptx.ShapeType.ellipse, {
      x: baseX, y: baseY, w: 4.2, h: 4.2,
      fill: { color, transparency: strong ? 80 : 86 },
    });
  }
}

/** 每页统一页脚：左侧 deck 标题（灰）+ 右侧页码 */
function paintFooter(s: Slide, deckTitle: string, pageNo: number, total: number) {
  s.addText(`${deckTitle}`, {
    x: 0.6, y: SLIDE_H - 0.42, w: 6, h: 0.3,
    fontSize: 9, color: "6B7280", fontFace: THEME.font, align: "left",
  });
  s.addText(`${pageNo} / ${total}`, {
    x: SLIDE_W - 1.6, y: SLIDE_H - 0.42, w: 1.0, h: 0.3,
    fontSize: 9, color: "6B7280", fontFace: THEME.font, align: "right",
  });
}

/** 要点文字 runs：品牌色圆点 + 亮灰正文（对齐列表页规范） */
function bulletRuns(items: string[], fontSize: number) {
  const runs: {
    text: string;
    options: {
      color: string; bold?: boolean; fontSize: number; fontFace: string;
      breakLine?: boolean; paraSpaceAfter?: number;
    };
  }[] = [];
  for (const t of items) {
    runs.push({ text: "•  ", options: { color: THEME.accent, bold: true, fontSize, fontFace: THEME.font } });
    runs.push({
      text: t,
      options: { color: THEME.bodyBright, fontSize, fontFace: THEME.font, breakLine: true, paraSpaceAfter: 10 },
    });
  }
  return runs;
}

/** 图片添加（fail-soft：异常返回 false） */
function tryAddImage(s: Slide, dataUri: string, opts: { x: number; y: number; w: number; h: number }): boolean {
  try {
    s.addImage({ data: dataUri, ...opts, sizing: { type: "contain", w: opts.w, h: opts.h } });
    return true;
  } catch {
    return false;
  }
}

// ── 各页面类型版式 ───────────────────────────────────────────────────────

function renderCover(s: Slide, pptx: import("pptxgenjs").default, ps: ParsedSlide, deckTitle: string) {
  const title = ps.title || deckTitle;
  // 顶部品牌色细线
  s.addShape(pptx.ShapeType.rect, { x: (SLIDE_W - 0.9) / 2, y: 2.0, w: 0.9, h: 0.055, fill: { color: THEME.accent } });
  s.addText(title, {
    x: 1.2, y: 2.35, w: SLIDE_W - 2.4, h: 1.8,
    fontSize: 40, bold: true, color: THEME.title, fontFace: THEME.font,
    align: "center", valign: "middle",
  });
  const sub = ps.bullets[0] ?? "";
  if (sub) {
    s.addText(sub, {
      x: 2.4, y: 4.35, w: SLIDE_W - 4.8, h: 0.8,
      fontSize: 16, color: THEME.body, fontFace: THEME.font, align: "center",
    });
  }
  // 封面主视觉图（若有）
  if (ps.imageSrcs[0]) tryAddImage(s, ps.imageSrcs[0], { x: 4.42, y: 5.15, w: 4.5, h: 1.9 });
}

function renderImpact(s: Slide, ps: ParsedSlide) {
  s.addText(ps.title, {
    x: 1.0, y: 2.6, w: SLIDE_W - 2.0, h: 2.2,
    fontSize: 36, bold: true, color: THEME.title, fontFace: THEME.font,
    align: "center", valign: "middle",
  });
  if (ps.bullets[0]) {
    s.addText(ps.bullets[0], {
      x: 2.4, y: 4.7, w: SLIDE_W - 4.8, h: 0.7,
      fontSize: 15, color: THEME.body, fontFace: THEME.font, align: "center",
    });
  }
}

function renderQuote(s: Slide, ps: ParsedSlide) {
  s.addText("“", {
    x: 1.6, y: 0.9, w: 2.5, h: 1.8,
    fontSize: 96, bold: true, color: THEME.quoteMark, fontFace: "Georgia",
  });
  const quote = ps.title || ps.bullets[0] || "";
  s.addText(quote, {
    x: 2.0, y: 2.7, w: SLIDE_W - 4.0, h: 1.9,
    fontSize: 24, bold: true, color: THEME.title, fontFace: THEME.font,
    align: "center", valign: "middle", lineSpacingMultiple: 1.3,
  });
  const attribution = ps.bullets[ps.bullets.length - 1];
  if (attribution && attribution !== quote) {
    s.addText(`— ${attribution}`, {
      x: 3.0, y: 4.9, w: SLIDE_W - 6.0, h: 0.6,
      fontSize: 13, color: THEME.body, fontFace: THEME.font, align: "center",
    });
  }
}

function renderStep(s: Slide, ps: ParsedSlide) {
  // 编号徽标：标题或首要点中的独立数字
  const numMatch = ps.title.match(/(\d{1,2})/) ?? ps.bullets[0]?.match(/^(\d{1,2})$/) ?? null;
  if (numMatch) {
    s.addText(numMatch[1].padStart(2, "0"), {
      x: 0, y: 1.2, w: SLIDE_W, h: 1.6,
      fontSize: 64, bold: true, color: THEME.accent, fontFace: THEME.font, align: "center",
    });
  }
  const stepTitle = numMatch ? ps.title.replace(/^第?\s*\d{1,2}\s*[.、步]?\s*/, "").replace(/^\d{1,2}\s*[.、]?\s*/, "") : ps.title;
  s.addText(stepTitle || ps.title, {
    x: 1.5, y: 3.0, w: SLIDE_W - 3.0, h: 1.1,
    fontSize: 28, bold: true, color: THEME.title, fontFace: THEME.font, align: "center",
  });
  const desc = ps.bullets.filter((b) => !/^\d{1,2}$/.test(b)).slice(0, 2);
  if (desc.length > 0) {
    s.addText(desc.join(" "), {
      x: 2.4, y: 4.3, w: SLIDE_W - 4.8, h: 1.2,
      fontSize: 15, color: THEME.body, fontFace: THEME.font, align: "center", lineSpacingMultiple: 1.35,
    });
  }
}

function renderData(s: Slide, ps: ParsedSlide) {
  const candidates = [ps.title, ps.bullets[0] ?? ""];
  const bigIdx = candidates.findIndex((t) => t && BIG_TEXT_RE.test(t) && t.length <= 12);
  const bigText = bigIdx >= 0 ? candidates[bigIdx] : (ps.title.match(/[\d.,]+\s*(%|x|X|×|万|亿|倍)?/) ?? [""])[0];
  const label = bigIdx >= 0 ? candidates[1 - bigIdx] || ps.bullets[1] || "" : ps.bullets[0] || "";
  s.addText(bigText || ps.title, {
    x: 0, y: 2.1, w: SLIDE_W, h: 2.0,
    fontSize: 72, bold: true, color: THEME.accent, fontFace: THEME.font, align: "center",
  });
  if (label) {
    s.addText(label, {
      x: 2.4, y: 4.4, w: SLIDE_W - 4.8, h: 0.9,
      fontSize: 18, color: THEME.body, fontFace: THEME.font, align: "center",
    });
  }
}

function renderCompare(s: Slide, ps: ParsedSlide) {
  if (ps.title) {
    s.addText(ps.title, {
      x: 1.5, y: 0.9, w: SLIDE_W - 3.0, h: 0.9,
      fontSize: 22, bold: true, color: THEME.title, fontFace: THEME.font, align: "center",
    });
  }
  const [bad, good, ...rest] = ps.bullets;
  if (bad) {
    s.addText(bad, {
      x: 2.4, y: 2.1, w: SLIDE_W - 4.8, h: 1.0,
      fontSize: 20, strike: true, color: THEME.bad, fontFace: THEME.font, align: "center",
    });
  }
  if (good) {
    s.addText(good, {
      x: 1.5, y: 3.3, w: SLIDE_W - 3.0, h: 1.5,
      fontSize: 30, bold: true, color: THEME.good, fontFace: THEME.font, align: "center",
    });
  }
  if (rest.length > 0) {
    s.addText(rest.slice(0, 2).join("  ·  "), {
      x: 2.4, y: 5.1, w: SLIDE_W - 4.8, h: 0.7,
      fontSize: 13, color: THEME.body, fontFace: THEME.font, align: "center",
    });
  }
}

function renderList(s: Slide, pptx: import("pptxgenjs").default, ps: ParsedSlide) {
  s.addShape(pptx.ShapeType.rect, { x: 0.9, y: 0.95, w: 0.55, h: 0.07, fill: { color: THEME.accent } });
  s.addText(ps.title, {
    x: 0.9, y: 1.15, w: SLIDE_W - 1.8, h: 1.0,
    fontSize: 26, bold: true, color: THEME.title, fontFace: THEME.font, align: "left",
  });
  s.addText(bulletRuns(ps.bullets.slice(0, 5), 16), {
    x: 1.0, y: 2.5, w: SLIDE_W - 2.0, h: 4.2,
    valign: "top", lineSpacingMultiple: 1.15,
  });
}

function renderEnding(s: Slide, ps: ParsedSlide) {
  s.addText(ps.title, {
    x: 1.5, y: 2.6, w: SLIDE_W - 3.0, h: 1.6,
    fontSize: 32, bold: true, color: THEME.title, fontFace: THEME.font,
    align: "center", valign: "middle",
  });
  if (ps.bullets[0]) {
    s.addText(ps.bullets[0], {
      x: 2.4, y: 4.4, w: SLIDE_W - 4.8, h: 0.8,
      fontSize: 15, color: THEME.body, fontFace: THEME.font, align: "center",
    });
  }
}

function renderContent(s: Slide, pptx: import("pptxgenjs").default, ps: ParsedSlide) {
  // 标题 + 品牌色下划线
  s.addText(ps.title, {
    x: 0.9, y: 0.7, w: SLIDE_W - 1.8, h: 1.0,
    fontSize: 26, bold: true, color: THEME.title, fontFace: THEME.font, align: "left", valign: "middle",
  });
  s.addShape(pptx.ShapeType.rect, { x: 0.92, y: 1.72, w: 1.0, h: 0.05, fill: { color: THEME.accent } });

  const img1 = ps.imageSrcs[0];
  if (img1 && ps.bullets.length > 0) {
    // 图右文左
    tryAddImage(s, img1, { x: 6.9, y: 2.1, w: 5.6, h: 4.5 });
    s.addText(bulletRuns(ps.bullets.slice(0, 8), 13), {
      x: 0.9, y: 2.1, w: 5.7, h: 4.6,
      valign: "top", lineSpacingMultiple: 1.15,
    });
  } else if (img1) {
    // 大图居中
    tryAddImage(s, img1, { x: 2.87, y: 2.0, w: 7.6, h: 4.7 });
  } else {
    s.addText(bulletRuns(ps.bullets.slice(0, 12), 15), {
      x: 1.0, y: 2.15, w: SLIDE_W - 2.0, h: 4.6,
      valign: "top", lineSpacingMultiple: 1.15,
    });
  }
}

// ── 主入口 ───────────────────────────────────────────────────────────────

/**
 * 完整 HTML deck → PPTX Buffer（乔布斯风深色科技感统一版式）。
 * 页面抽取顺序：section > .slide/.deck-page/[class*=slide] > 整篇降级。
 */
export async function htmlToPptx(html: string, docTitle: string): Promise<HtmlToPptxResult> {
  const { JSDOM } = await import("jsdom");
  const PptxGenJS = (await import("pptxgenjs")).default;

  const dom = new JSDOM(html);
  const doc = dom.window.document;

  let slides = [...selectSlideElements(doc)]
    .map(parseSlide)
    .filter((s): s is ParsedSlide => s !== null);
  if (slides.length === 0) slides = parseWholeDoc(doc);
  if (slides.length === 0) {
    slides = [{ kindHint: "cover", title: docTitle || "未命名演示文稿", bullets: [], imageSrcs: [], hasQuote: false }];
  }

  // http(s) 图片预下载（并发、fail-soft：失败置空）
  await Promise.all(
    slides.map(async (ps) => {
      ps.imageSrcs = (
        await Promise.all(
          ps.imageSrcs.map(async (src) =>
            src.startsWith("data:") ? src : await fetchImageAsDataUri(src),
          ),
        )
      ).filter((x): x is string => x !== null);
    }),
  );
  // 下载后可能全部失败：无文字纯图页会变空页，兜底回退
  slides = slides.filter((ps) => ps.title || ps.bullets.length > 0 || ps.imageSrcs.length > 0);
  if (slides.length === 0) {
    slides = [{ kindHint: "cover", title: docTitle || "未命名演示文稿", bullets: [], imageSrcs: [], hasQuote: false }];
  }

  const deckTitle = docTitle || "未命名演示文稿";
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: "W16x9", width: SLIDE_W, height: SLIDE_H });
  pptx.layout = "W16x9";
  pptx.title = deckTitle;
  pptx.theme = { headFontFace: THEME.font, bodyFontFace: THEME.font };

  const total = slides.length;
  slides.forEach((ps, i) => {
    const kind = classifySlide(ps, i);
    const s = pptx.addSlide();
    paintBackground(s, pptx, i, kind === "cover" || kind === "ending");
    switch (kind) {
      case "cover": renderCover(s, pptx, ps, deckTitle); break;
      case "impact": renderImpact(s, ps); break;
      case "quote": renderQuote(s, ps); break;
      case "step": renderStep(s, ps); break;
      case "data": renderData(s, ps); break;
      case "compare": renderCompare(s, ps); break;
      case "list": renderList(s, pptx, ps); break;
      case "ending": renderEnding(s, ps); break;
      default: renderContent(s, pptx, ps); break;
    }
    paintFooter(s, deckTitle, i + 1, total);
  });

  const out = (await pptx.write({ outputType: "nodebuffer" })) as unknown as Buffer;
  return { buffer: Buffer.from(out), slideCount: slides.length };
}
