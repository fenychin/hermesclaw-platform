// @vitest-environment node
// PPT 幻灯片模板拼接器 —— 单元测试（2026-11-04 slides-only 根源修复）
//
// 覆盖：
//  - extractSlideFence：闭合围栏抽取 / 截断救捞（半标签修剪）/ 完整 HTML 文档不误判 /
//    deck-style 显式标记 / 类名特征推断 / 不可判定返回 null
//  - stitchPptDeck：A/B 双模板拼接（读真实 vendored 模板）、示例页剔除、
//    标题替换、deck-accent 主题变量替换、模板结构完整性（deck/nav/翻页脚本保留）
//  - Fail-safe：非 slides 内容 / 空文本 → null（调用方保留原始输出）
//  - 内嵌模板兜底（2026-11-11）：bundle 与 vendored 资产逐字节一致、结构满足拼接契约
//
// [长期红线] 拼接必须保留模板的翻页脚本与动效引擎；示例页必须被剔除；
//            内嵌 bundle 必须与磁盘资产保持同步（资产更新后重跑 scripts/gen-ppt-template-bundle.mjs）。
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractSlideFence, stitchPptDeck, loadEmbeddedTemplate } from "../ppt-deck-stitch";

/** 构造一段 slides-only 模型输出（带 deck-style 标记） */
function slidesOutput(style: "A" | "B", n = 3, opts: { accent?: string; truncate?: boolean } = {}): string {
  const sections = Array.from({ length: n }, (_, i) =>
    `<section class="slide light" data-animate="cascade">\n  <h1>第 ${i + 1} 页标题</h1>\n  <p>内容 ${i + 1}</p>\n</section>`,
  ).join("\n");
  const header = opts.accent
    ? `<!-- deck-style:${style} -->\n<!-- deck-accent:${opts.accent} -->\n`
    : `<!-- deck-style:${style} -->\n`;
  if (opts.truncate) {
    // 截断：最后一页被拦腰切断（无闭合围栏）
    return `好的，以下是幻灯片页面：\n\`\`\`html\n${header}${sections}\n<section class="slide light"><h1>未完页 <p`;
  }
  return `好的，以下是幻灯片页面：\n\n\`\`\`html\n${header}${sections}\n\`\`\`\n\n以上就是全部内容。`;
}

describe("extractSlideFence", () => {
  it("抽取闭合围栏中的 slides-only 页面块与显式风格标记", () => {
    const fence = extractSlideFence(slidesOutput("B", 3, { accent: "lemon" }));
    expect(fence).not.toBeNull();
    expect(fence!.style).toBe("B");
    expect(fence!.truncated).toBe(false);
    expect(fence!.body).toContain('<section class="slide light"');
    expect((fence!.body.match(/<section/g) ?? []).length).toBe(3);
  });

  it("截断的未闭合围栏可救捞：修剪半标签并标记 truncated", () => {
    const fence = extractSlideFence(slidesOutput("A", 2, { truncate: true }));
    expect(fence).not.toBeNull();
    expect(fence!.truncated).toBe(true);
    expect(fence!.body.endsWith("<p")).toBe(false);
    expect(fence!.body).toContain("</section>");
  });

  it("无显式标记时按类名特征推断风格（B：canvas-card；A：stat-card）", () => {
    const b = extractSlideFence(
      '```html\n<section class="slide dark"><div class="canvas-card"><h2 class="num-mega">3</h2></div></section>\n```',
    );
    expect(b?.style).toBe("B");
    const a = extractSlideFence(
      '```html\n<section class="slide light"><div class="stat-card"><div class="stat-nb">42</div></div></section>\n```',
    );
    expect(a?.style).toBe("A");
  });

  it("完整 HTML 文档（模型未遵循 slides-only）不误判为 slides 围栏", () => {
    const full = '```html\n<!DOCTYPE html>\n<html><body><section class="slide light">x</section></body></html>\n```';
    expect(extractSlideFence(full)).toBeNull();
  });

  it("普通片段 / 空文本返回 null", () => {
    expect(extractSlideFence("```html\n<div>普通片段</div>\n```")).toBeNull();
    expect(extractSlideFence("")).toBeNull();
    expect(extractSlideFence("没有围栏的普通回复")).toBeNull();
  });

  it("无标记且类名特征不明确时返回 null（不猜风格）", () => {
    const ambiguous = '```html\n<section class="slide light"><h1>只有标题</h1></section>\n```';
    expect(extractSlideFence(ambiguous)).toBeNull();
  });
});

describe("stitchPptDeck（读真实 vendored 模板）", () => {
  it("Style B：拼接进 template-swiss.html，剔除示例页，保留翻页脚本与动效引擎", () => {
    const out = stitchPptDeck(slidesOutput("B", 10), "电池格局报告");
    expect(out).not.toBeNull();
    const html = out!;
    // 完整文档骨架来自模板
    expect(html).toMatch(/^<!(DOCTYPE|doctype)/);
    expect(html).toContain("</html>");
    // 模板结构保留：WebGL 背景 canvas、翻页脚本、动效引擎、导航
    expect(html).toContain('<canvas id="bg-grid"');
    expect(html).toContain('<div id="nav">');
    expect(html).toContain("RECIPES");
    expect(html).toContain("playSlide");
    expect(html).toContain("lucide");
    // 无脚本降级（预览沙箱禁用 JS 时退化为纵向逐页滚动；JS 可用时被忽略）
    expect(html).toContain("<noscript><style>");
    expect(html).toContain("#deck{position:static");
    expect(html).toContain("</head>");
    // noscript 降级块位于 head 内、deck 打开之前
    expect(html.indexOf("</noscript>")).toBeLessThan(html.indexOf('<div id="deck">'));
    // 模板自带的示例页必须被剔除
    expect(html).not.toContain("[必填] 中文主标题");
    expect(html).not.toContain("SLIDES_HERE");
    // 模型页面块进入 deck 容器
    expect(html).toContain('<div id="deck">');
    expect((html.match(/<section class="slide light" data-animate="cascade">/g) ?? []).length).toBe(10);
    // 标题从首个 h1 推导并替换 <title>
    expect(html).toContain("<title>第 1 页标题</title>");
    // deck-style 标记不进入产物
    expect(html).not.toContain("deck-style");
  });

  it("Style A：拼接进 template.html（电子杂志），结构与标题正确", () => {
    const out = stitchPptDeck(slidesOutput("A", 5), "杂志风报告");
    expect(out).not.toBeNull();
    const html = out!;
    expect(html).toMatch(/^<!(DOCTYPE|doctype)/);
    expect(html).toContain('<canvas id="bg-dark"');
    expect(html).toContain('<div id="nav">');
    // 无脚本降级同样注入
    expect(html).toContain("<noscript><style>");
    expect(html).toContain(".slide{flex:none");
    expect(html).toContain("<title>第 1 页标题</title>");
    expect((html.match(/<section class="slide light" data-animate="cascade">/g) ?? []).length).toBe(5);
    expect(html).not.toContain("SLIDES_HERE");
  });

  it("deck-accent 标记替换主题变量（B: lemon / A: porcelain）", () => {
    const b = stitchPptDeck(slidesOutput("B", 3, { accent: "lemon" }))!;
    // 色值以 vendored themes-swiss.md 为准（柠檬黄 #FFD500）
    expect(b).toContain("--accent:#FFD500;");
    expect(b).toContain("--accent-rgb:255,213,0;");
    // 默认 IKB 被替换
    expect(b).not.toContain("--accent:#002FA7;");
    const a = stitchPptDeck(slidesOutput("A", 3, { accent: "porcelain" }))!;
    expect(a).toContain("--ink:#0a1f3d;");
    expect(a).not.toContain("--ink:#0a0a0b;");
  });

  it("未知 accent 键被忽略，模板保持默认主题", () => {
    const out = stitchPptDeck(slidesOutput("B", 3, { accent: "purple" }))!;
    expect(out).toContain("--accent:#002FA7;");
  });

  it("fallbackTitle 兜底：幻灯片无 h1/h2 时用于 <title>", () => {
    const body = '```html\n<!-- deck-style:A -->\n<section class="slide light"><p>无标题页</p></section>\n```';
    const out = stitchPptDeck(body, "兜底标题")!;
    expect(out).toContain("<title>兜底标题</title>");
  });

  it("Fail-safe：非 slides 内容 / 空文本 → null", () => {
    expect(stitchPptDeck("普通回复，无围栏")).toBeNull();
    expect(stitchPptDeck("")).toBeNull();
    expect(stitchPptDeck("```html\n<div>片段</div>\n```")).toBeNull();
  });

  it("截断的 slides 输出仍可拼接（救捞后主体完整）", () => {
    const out = stitchPptDeck(slidesOutput("B", 2, { truncate: true }));
    expect(out).not.toBeNull();
    expect(out).toContain("</html>");
    expect(out).toMatch(/<\/section>/);
  });
});

describe("内嵌模板兜底（ppt-deck-template-bundle）", () => {
  const ASSET_DIR = join(__dirname, "..", "..", "..", "..", ".agents", "skills", "guizang-ppt-skill", "assets");

  it("A/B 内嵌模板均满足拼接契约（deck/nav 容器 + 完整文档骨架）", () => {
    for (const style of ["A", "B"] as const) {
      const tpl = loadEmbeddedTemplate(style);
      expect(tpl).toMatch(/^<!(DOCTYPE|doctype)/);
      expect(tpl).toContain("</html>");
      expect(tpl).toContain('<div id="deck">');
      expect(tpl).toContain('<div id="nav">');
      // 拼接切点顺序契约：deck 容器先于 nav 容器
      expect(tpl.indexOf('<div id="deck">')).toBeLessThan(tpl.indexOf('<div id="nav">'));
    }
  });

  it("内嵌 bundle 与磁盘 vendored 资产逐字节一致（同步守卫）", () => {
    // 资产更新而未重跑 scripts/gen-ppt-template-bundle.mjs 时此测试失败，
    // 提醒重新生成内嵌 bundle（零 fs 依赖兜底的同步红线）。
    expect(loadEmbeddedTemplate("A")).toBe(readFileSync(join(ASSET_DIR, "template.html"), "utf-8"));
    expect(loadEmbeddedTemplate("B")).toBe(readFileSync(join(ASSET_DIR, "template-swiss.html"), "utf-8"));
  });
});
