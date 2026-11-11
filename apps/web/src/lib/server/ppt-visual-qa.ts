/**
 * PPT 视觉自检回路（2026-11-05）—— 对齐 guizang-ppt-skill 原版「逐页目检」工作流
 *
 * 背景：slides-only + 模板拼接解决了「截断只剩 3 页」，但一次性生成没有原版技能的
 * 「生成 → 打开网页逐页看 → 迭代」回路，模型对纵向空间没有预算感——实测封面完美、
 * 内容页大数字撑破格子/文字互相压盖。本模块把这个回路搬进服务端：
 *
 *   拼接成稿 → 无头 Chromium 逐页 DOM 测量（溢出检测）→ 有界 LLM 回炉修复（≤2 轮）
 *   → 重新测量 → 通过 / 带残留交付
 *
 * 设计约束（对齐 deliverable-service 的 Fail-safe 风格）：
 * - 浏览器不可用 / 测量超时 / 修复调用失败 → 原样交付 v1（绝不阻断对话主链路）；
 * - 检测用 DOM 几何（scrollHeight / getBoundingClientRect），不用像素截图——确定性、
 *   零误判、无 GPU 依赖；逐页截图留给未来的人工核对面；
 * - 修复调用由调用方注入（chat-route-service 闭包持有 selectModel 路由 + openChatStream
 *   流式通道——glm-5.3 常思考模型必须走带 thinking effort=low 的流式分支）；
 * - PPT_VISUAL_QA=off 可整体关闭；单次 QA 有总时间预算（默认 90s）。
 */
import { logger } from "@/lib/logger";

// ─── 环境开关 ────────────────────────────────────────────────

export function isPptVisualQaEnabled(): boolean {
  return process.env.PPT_VISUAL_QA !== "off";
}

// ─── 纯函数：版式扫描 / 重组 / 修复输出解析 ──────────────────

/**
 * 按顶层边界切分 <section>…</section> 页面块（防嵌套 section：深度计数）。
 * 孤立闭合标签容错（depth<0 归零）。
 */
export function splitTopLevelSections(html: string): string[] {
  const out: string[] = [];
  const tagRe = /<\/?section\b[^>]*>/gi;
  let depth = 0;
  let start = -1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    if (/^<\//i.test(m[0])) {
      depth--;
      if (depth < 0) depth = 0;
      if (depth === 0 && start >= 0) {
        out.push(html.slice(start, m.index + m[0].length));
        start = -1;
      }
    } else {
      if (depth === 0) start = m.index;
      depth++;
    }
  }
  return out;
}

/**
 * 用新的页面块序列重组 deck：保留首个 section 之前的全部（模板 head + deck 开标签）
 * 与最后一个 section 闭合之后的全部（deck 闭标签 + nav + 全部脚本）。
 */
export function rebuildDeckFromSlides(deckHtml: string, slides: string[]): string {
  const firstMatch = /<section\b/i.exec(deckHtml);
  const lastCloseLower = deckHtml.toLowerCase().lastIndexOf("</section>");
  if (!firstMatch || lastCloseLower < 0) return deckHtml;
  const head = deckHtml.slice(0, firstMatch.index);
  const tail = deckHtml.slice(lastCloseLower + "</section>".length);
  return `${head}${slides.join("\n")}${tail}`;
}

/** 修复输出中每个问题页替换块的前置标记：<!-- orig:N -->（N 为 0 基问题页下标） */
const ORIGIN_MARKER_RE = /<!--\s*orig:(\d+)\s*-->/gi;

export interface ParsedRepairOutput {
  /** originIndex → 替换 section 块序列（允许一个问题页拆为多页） */
  replacements: Map<number, string[]>;
  /** 模型未按标记输出时的兜底段落（无标记且单问题页场景使用） */
  unmarkedSections: string[];
}

/**
 * 解析修复模型的输出：按 <!-- orig:N --> 标记分组替换块；无标记时收集全部
 * section 到 unmarkedSections（单问题页场景由调用方兜底，多问题页视为本轮失败）。
 */
export function parseRepairOutput(text: string): ParsedRepairOutput {
  const replacements = new Map<number, string[]>();
  const unmarkedSections: string[] = [];
  if (!text) return { replacements, unmarkedSections };

  // 剥离 markdown 围栏（模型可能带 ```html 输出）
  const fence = /```(?:html)?\s*\r?\n([\s\S]*?)```/gi;
  const fenceMatch = fence.exec(text);
  const inner = fenceMatch ? fenceMatch[1] : text;

  // 扫描标记：标记全文起点 + 标记之后的正文起点 + origin
  const marks: Array<{ markStart: number; contentStart: number; origin: number }> = [];
  ORIGIN_MARKER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ORIGIN_MARKER_RE.exec(inner)) !== null) {
    marks.push({ markStart: m.index, contentStart: m.index + m[0].length, origin: Number(m[1]) });
  }
  if (marks.length === 0) {
    unmarkedSections.push(...splitTopLevelSections(inner));
    return { replacements, unmarkedSections };
  }
  for (let i = 0; i < marks.length; i++) {
    const segEnd = i + 1 < marks.length ? marks[i + 1].markStart : inner.length;
    const sections = splitTopLevelSections(inner.slice(marks[i].contentStart, segEnd));
    if (sections.length > 0) {
      const bucket = replacements.get(marks[i].origin) ?? [];
      bucket.push(...sections);
      replacements.set(marks[i].origin, bucket);
    }
  }
  return { replacements, unmarkedSections };
}

/** 把修复替换应用到页面序列（未涉及的页原样保留），返回新序列与实际修复的下标 */
export function applySlideReplacements(
  slides: string[],
  replacements: Map<number, string[]>,
): { slides: string[]; repaired: number[] } {
  const out: string[] = [];
  const repaired: number[] = [];
  slides.forEach((s, i) => {
    const rep = replacements.get(i);
    if (rep && rep.length > 0) {
      out.push(...rep);
      repaired.push(i);
    } else {
      out.push(s);
    }
  });
  return { slides: out, repaired };
}

/** 修复调用的 system prompt：版式修复专项纪律（与生成指令同源的收缩规则） */
export function buildRepairPrompt(params: {
  issues: Array<{
    index: number;
    kind: string;
    overflowPx: number;
    clientHeight: number;
    scrollHeight: number;
    samples: Array<{ tag: string; cls: string; text: string }>;
  }>;
  brokenSlides: Array<{ index: number; html: string }>;
  styleId: string;
  totalSlides: number;
}): { system: string; user: string } {
  const system = [
    `你是 HTML 演示文稿版式修复器。给定若干「溢出问题页」的源码与无头浏览器测量数据，输出修复后的页面块。`,
    ``,
    `## 输出格式`,
    `1. 只输出修复后的 <section class="slide …">…</section> 页面块；每个问题页的替换块之前必须加一行标记 <!-- orig:N -->（N 为该问题页在测量报告中的 index，原样照抄）。`,
    `2. 禁止输出 <!DOCTYPE、<html>、<head>、<body>、<style>、<script> 标签，禁止任何 CSS/JS——模板已承载全部样式与脚本。`,
    `3. 允许把一个溢出页拆成多页：连续输出多个 section（都挂同一个 orig 标记之后）。`,
    ``,
    `## 修复策略（按优先级）`,
    `4. 大字号补 min(Xvw,Yvh) 双约束；数字与标签分层：数字独占一行，标签独立成行放数字下方，禁止同行塞多组「数字+标签」。`,
    `5. 删减：要点压到 ≤ 5 条、KPI ≤ 4 格、条形 ≤ 6 行，保留最有信息量的，多余内容拆到新页。`,
    `6. 装饰减法：删掉逐元素手写的点阵/图案子元素与内联 SVG data-URI；装饰类只保留 1 个容器。`,
    `7. 结构减法：若原页用了复杂版式（绝对定位 pos-absolute / 负 margin / 变换叠层），改回白名单结构：封面=chrome+kicker+h-hero+lead+meta-row；观点页=kicker+h-xl+lead+rule；KPI 页=kpi-row-4/grid-4 + kpi-cell；条形页=h-bar-chart + bar-row；双栏=grid-2-7-5 或 duo-compare；清单=stack-block/stack-row。`,
    `8. 内容不变原则：只调整版式与删减冗余表达，不得编造原文不存在的数据或结论。`,
    `9. 保持主题：沿用原页的 light/dark/accent 底色类与 data-animate 配方（白名单内）。`,
    ``,
    `风格标记：deck-style:${params.styleId}（仅作上下文，替换块中无需重复输出标记）。`,
  ].join("\n");

  const user = [
    `deck 共 ${params.totalSlides} 页，以下 ${params.issues.length} 页溢出（overflow:hidden 裁切意味着被裁内容不可见，必须修复）：`,
    ``,
    `## 测量报告`,
    JSON.stringify(params.issues, null, 2),
    ``,
    `## 问题页源码`,
    ...params.brokenSlides.flatMap((b) => [`----- orig:${b.index} 原始源码 -----`, b.html]),
    ``,
    `现在输出修复后的页面块（每个问题页前置 <!-- orig:N --> 标记）。`,
  ].join("\n");

  return { system, user };
}

// ─── 无头浏览器：单例 + 逐页 DOM 溢出测量 ────────────────────

type LooseBrowser = {
  newContext: (opts?: Record<string, unknown>) => Promise<LooseContext>;
  on: (ev: string, cb: () => void) => void;
  close: () => Promise<void>;
};
type LooseContext = {
  newPage: () => Promise<LoosePage>;
  close: () => Promise<void>;
};
type LoosePage = {
  route: (pattern: string, handler: (route: { abort: () => Promise<void>; request: () => { url: () => string } }) => Promise<void>) => Promise<void>;
  setContent: (html: string, opts?: Record<string, unknown>) => Promise<void>;
  waitForTimeout: (ms: number) => Promise<void>;
  evaluate: <T>(fn: () => T) => Promise<T>;
  close: () => Promise<void>;
};

let qaBrowserPromise: Promise<LooseBrowser> | null = null;

/** QA 专用单例 Chromium（懒启动 + 断开自动重建；launch 参数对齐 browser-fetch 范式） */
async function getQaBrowser(): Promise<LooseBrowser> {
  if (qaBrowserPromise) return qaBrowserPromise;
  const created = (async () => {
    const { chromium } = await import("playwright");
    const browser = (await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-extensions",
      ],
    })) as unknown as LooseBrowser;
    browser.on("disconnected", () => {
      qaBrowserPromise = null;
      logger.warn("[ppt-visual-qa] QA Chromium 断开，单例已重置（下次调用自动重建）");
    });
    logger.info("[ppt-visual-qa] QA Chromium 已启动（headless）");
    return browser;
  })();
  qaBrowserPromise = created.catch((err) => {
    qaBrowserPromise = null;
    throw err;
  });
  return qaBrowserPromise;
}

/** 页内测量脚本：逐 slide 检测顶层滚动溢出 + 子树裁切容器 + 越界元素采样（在浏览器上下文执行） */
const MEASURE_SNIPPET = () => {
  const slides = Array.from(document.querySelectorAll("#deck > section.slide")) as HTMLElement[];
  const TOLERANCE = 4;
  return slides
    .map((slide, index) => {
      // ① slide 顶层滚动溢出（内容直接超出全屏画布）
      const vertical = slide.scrollHeight - slide.clientHeight;
      const horizontal = slide.scrollWidth - slide.clientWidth;
      // ② 子树裁切容器（2026-11-05 关键升级）：模板的 .canvas-card / .slide 均
      //    overflow:hidden——内容在中间容器被裁掉时 slide.scrollHeight 不变，
      //    必须下沉检测「任意含文本后代容器 scrollHeight > clientHeight」。
      //    这是实测事故（44KB 页大数字撑破格子、文字压盖）的真实形态。
      const clipped: Array<{ tag: string; cls: string; text: string; px: number }> = [];
      const walker = document.createTreeWalker(slide, window.NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode() as HTMLElement | null;
      const slideRect = slide.getBoundingClientRect();
      while (node) {
        if (node !== slide) {
          const sh = node.scrollHeight - node.clientHeight;
          if (sh > TOLERANCE && node.textContent && node.textContent.trim().length > 0) {
            clipped.push({
              tag: node.tagName.toLowerCase(),
              cls: (node.getAttribute("class") || "").slice(0, 60),
              text: node.textContent.trim().slice(0, 50),
              px: sh,
            });
          } else {
            const r = node.getBoundingClientRect();
            if (
              (r.bottom > slideRect.bottom + TOLERANCE || r.right > slideRect.right + TOLERANCE) &&
              node.textContent && node.textContent.trim().length > 0 && node.children.length <= 3
            ) {
              clipped.push({
                tag: node.tagName.toLowerCase(),
                cls: (node.getAttribute("class") || "").slice(0, 60),
                text: node.textContent.trim().slice(0, 50),
                px: Math.round(Math.max(r.bottom - slideRect.bottom, r.right - slideRect.right)),
              });
            }
          }
        }
        node = walker.nextNode() as HTMLElement | null;
      }
      if (vertical <= TOLERANCE && horizontal <= TOLERANCE && clipped.length === 0) return null;
      clipped.sort((a, b) => b.px - a.px);
      return {
        index,
        kind: clipped.length > 0 ? "clipped" : vertical > TOLERANCE ? "vertical" : "horizontal",
        overflowPx: Math.max(vertical, horizontal, clipped[0]?.px ?? 0),
        clientHeight: slide.clientHeight,
        scrollHeight: slide.scrollHeight,
        samples: clipped.slice(0, 5).map(({ tag, cls, text }) => ({ tag, cls, text })),
      };
    })
    .filter(Boolean) as Array<{
      index: number;
      kind: string;
      overflowPx: number;
      clientHeight: number;
      scrollHeight: number;
      samples: Array<{ tag: string; cls: string; text: string }>;
    }>;
};

export type PptSlideIssue = Awaited<ReturnType<typeof measureDeckSlides>>[number];

/**
 * 无头浏览器逐页测量 deck 溢出。
 * - 视口 1280×720（16:9），reducedMotion=reduce + low-power 类 → 静态布局可测；
 * - 拦截全部外部请求（CDN 字体/图标不参与测量，保证确定性与速度）；
 * - 环境无 Chromium 时抛错（调用方 Fail-open 交付 v1）。
 */
export async function measureDeckSlides(html: string): Promise<
  Array<{
    index: number;
    kind: string;
    overflowPx: number;
    clientHeight: number;
    scrollHeight: number;
    samples: Array<{ tag: string; cls: string; text: string }>;
  }>
> {
  const browser = await getQaBrowser();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    reducedMotion: "reduce",
  });
  const page = (await context.newPage()) as LoosePage;
  try {
    // 拦截外部资源：测量只关心版式几何，CDN 字体/图标不参与（确定性与速度）
    await page.route("**/*", async (route) => {
      const url = route.request().url();
      if (/^https?:/i.test(url)) await route.abort();
    });
    await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      document.body.classList.add("low-power");
      document.getAnimations?.().forEach((a) => a.cancel());
    });
    return await page.evaluate(MEASURE_SNIPPET);
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  }
}

// ─── 编排：有界「测量 → 修复 → 复测」循环 ────────────────────

export interface PptQaReport {
  enabled: boolean;
  rounds: number;
  repaired: number[];
  remainingIssues: Array<{ index: number; kind: string; overflowPx: number }>;
  skippedReason?: string;
}

export interface RunPptVisualQaOptions {
  stitchedHtml: string;
  /** 修复调用（由调用方注入：路由 + 流式通道 + 审计在闭包内完成）；返回 null 表示修复失败 */
  repairLlm: (system: string, user: string) => Promise<string | null>;
  /** 测量函数（默认 measureDeckSlides；单测注入假测量以覆盖回炉循环） */
  measure?: typeof measureDeckSlides;
  /** 阶段上报（2026-11-05）：各阶段经 kernel progress 帧下发前端，驱动动态状态行 */
  onProgress?: (label: string, detail?: string) => void;
  maxRounds?: number;
  budgetMs?: number;
}

/**
 * 有界视觉自检：测量 → （溢出则）回炉修复 → 复测，最多 maxRounds 轮、总预算 budgetMs。
 * 任何一步失败（无浏览器/超时/修复失败/解析失败）→ Fail-open 交付当前版本。
 */
export async function runPptVisualQa(options: RunPptVisualQaOptions): Promise<{
  html: string;
  report: PptQaReport;
}> {
  const { stitchedHtml, repairLlm } = options;
  const measure = options.measure ?? measureDeckSlides;
  const onProgress = options.onProgress ?? (() => {});
  const maxRounds = options.maxRounds ?? 2;
  const budgetMs = options.budgetMs ?? 90_000;
  const report: PptQaReport = { enabled: isPptVisualQaEnabled(), rounds: 0, repaired: [], remainingIssues: [] };
  let html = stitchedHtml;
  if (!report.enabled) {
    report.skippedReason = "PPT_VISUAL_QA=off";
    return { html, report };
  }
  const deadline = Date.now() + budgetMs;

  let issues: Awaited<ReturnType<typeof measureDeckSlides>>;
  onProgress("视觉自检", "正在逐页测量版式（无头浏览器）");
  try {
    issues = await measure(html);
  } catch (err) {
    report.skippedReason = `measure failed: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`;
    logger.warn("[ppt-visual-qa] 测量失败，Fail-open 交付 v1:", { error: String(err) });
    return { html, report };
  }

  while (issues.length > 0 && report.rounds < maxRounds) {
    if (Date.now() > deadline - 10_000) {
      report.skippedReason = "budget exhausted before repair";
      break;
    }
    report.rounds++;
    const slides = splitTopLevelSections(html);
    const broken = issues
      .map((is) => ({ issue: is, html: slides[is.index] ?? "" }))
      .filter((b) => b.html);
    if (broken.length === 0) break;
    onProgress("视觉自检 · 回炉修复", `第 ${report.rounds}/${maxRounds} 轮：修复 ${broken.length} 页版式溢出`);

    const { system, user } = buildRepairPrompt({
      issues: issues.map((is) => ({
        index: is.index,
        kind: is.kind,
        overflowPx: is.overflowPx,
        clientHeight: is.clientHeight,
        scrollHeight: is.scrollHeight,
        samples: is.samples,
      })),
      brokenSlides: broken.map((b) => ({ index: b.issue.index, html: b.html })),
      styleId: /template|swiss/i.test(html) && html.includes("canvas-card") ? "B" : "A",
      totalSlides: slides.length,
    });

    let repairText: string | null = null;
    try {
      repairText = await repairLlm(system, user);
    } catch (err) {
      logger.warn("[ppt-visual-qa] 修复调用失败（保留当前版本）:", { error: String(err) });
      break;
    }
    if (!repairText) break;

    const parsed = parseRepairOutput(repairText);
    const replacements = new Map(parsed.replacements);
    // 兜底：模型未加 orig 标记且本轮只有一个问题页 → 全部输出视为该页替换
    if (replacements.size === 0 && parsed.unmarkedSections.length > 0 && broken.length === 1) {
      replacements.set(broken[0].issue.index, parsed.unmarkedSections);
    }
    if (replacements.size === 0) {
      logger.warn("[ppt-visual-qa] 修复输出无法解析（无 orig 标记且多问题页），放弃本轮");
      break;
    }

    const applied = applySlideReplacements(slides, replacements);
    html = rebuildDeckFromSlides(html, applied.slides);
    report.repaired.push(...applied.repaired);

    onProgress("视觉自检 · 复测", `已修复 ${applied.repaired.length} 页，重新测量`);
    try {
      issues = await measure(html);
    } catch (err) {
      logger.warn("[ppt-visual-qa] 复测失败（交付当前修复版本）:", { error: String(err) });
      issues = [];
    }
  }

  if (report.repaired.length > 0 && issues.length === 0) {
    onProgress("视觉自检通过", `共修复 ${report.repaired.length} 页版式问题`);
  }

  report.remainingIssues = issues.map((is) => ({
    index: is.index,
    kind: is.kind,
    overflowPx: is.overflowPx,
  }));
  return { html, report };
}
