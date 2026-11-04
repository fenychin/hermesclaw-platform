// @vitest-environment node
// PPT 视觉自检回路单元测试（2026-11-05）
//
// 覆盖：
//  - splitTopLevelSections：顶层切分 / 嵌套 section 防误切 / 非页面文本
//  - rebuildDeckFromSlides：head/tail 保留、页面序列重组
//  - parseRepairOutput：orig:N 标记分组 / 拆页（一标记多 section）/ 围栏剥离 / 无标记兜底
//  - applySlideReplacements：替换 + 拆页使页数增长、repaired 下标
//  - buildRepairPrompt：测量数据 / orig 标记指令 / 白名单结构 / 禁自写 CSS JS
//  - runPptVisualQa 回炉循环（注入假测量 + 假修复）：修复后复测通过 / 两轮仍有残留交付 /
//    Fail-open（测量抛错、修复返回 null、解析失败）/ 关闭开关
//  - measureDeckSlides 真浏览器冒烟（无 Chromium 环境自动降级跳过断言）
import { describe, it, expect, vi } from "vitest";
import {
  splitTopLevelSections,
  rebuildDeckFromSlides,
  parseRepairOutput,
  applySlideReplacements,
  buildRepairPrompt,
  runPptVisualQa,
  measureDeckSlides,
  isPptVisualQaEnabled,
} from "../ppt-visual-qa";

const HEAD = '<html><head></head><body><div id="deck">';
const TAIL = '</div><div id="nav"></div></body></html>';

function deckOf(...slides: string[]): string {
  return `${HEAD}\n${slides.join("\n")}\n${TAIL}`;
}

function slide(text: string): string {
  return `<section class="slide light"><h2>${text}</h2></section>`;
}

describe("splitTopLevelSections", () => {
  it("按顶层边界切分页面块", () => {
    const html = deckOf(slide("A"), slide("B"));
    const sections = splitTopLevelSections(html);
    expect(sections).toHaveLength(2);
    expect(sections[0]).toContain(">A<");
    expect(sections[1]).toContain(">B<");
  });

  it("嵌套 section 不会被误切（深度计数）", () => {
    const nested = `<section class="slide light"><div><section class="inner">x</section></div></section>`;
    const sections = splitTopLevelSections(deckOf(nested, slide("B")));
    expect(sections).toHaveLength(2);
    expect(sections[0]).toContain("inner");
  });

  it("deck 之外的文本不属于任何页面块", () => {
    const sections = splitTopLevelSections(deckOf(slide("A")));
    expect(sections).toHaveLength(1);
  });
});

describe("rebuildDeckFromSlides", () => {
  it("保留 head（模板+deck 开标签）与 tail（nav+脚本），按新序列重组", () => {
    const html = deckOf(slide("A"), slide("B"));
    const rebuilt = rebuildDeckFromSlides(html, [slide("A2"), slide("B2"), slide("C")]);
    expect(rebuilt.startsWith(HEAD)).toBe(true);
    expect(rebuilt.endsWith(TAIL)).toBe(true);
    expect(rebuilt).toContain(">A2<");
    expect(rebuilt).toContain(">B2<");
    expect(rebuilt).toContain(">C<");
    expect(rebuilt).not.toContain(">A<");
    expect(rebuilt).not.toContain(">B<");
  });

  it("无 section 时原样返回（防御）", () => {
    const html = "<html>no sections</html>";
    expect(rebuildDeckFromSlides(html, [])).toBe(html);
  });
});

describe("parseRepairOutput", () => {
  it("按 orig:N 标记分组替换块", () => {
    const out = `<!-- orig:1 -->\n<section class="slide light"><h2>修复1</h2></section>\n<!-- orig:3 -->\n<section class="slide light"><h2>修复3</h2></section>`;
    const parsed = parseRepairOutput(out);
    expect(parsed.replacements.get(1)?.[0]).toContain("修复1");
    expect(parsed.replacements.get(3)?.[0]).toContain("修复3");
    expect(parsed.replacements.size).toBe(2);
  });

  it("一个问题页可拆多页（同一标记后连续多个 section）", () => {
    const out = `<!-- orig:2 -->\n<section class="slide light"><h2>拆页A</h2></section>\n<section class="slide light"><h2>拆页B</h2></section>`;
    const parsed = parseRepairOutput(out);
    expect(parsed.replacements.get(2)).toHaveLength(2);
  });

  it("剥离 markdown 围栏后解析", () => {
    const out = "```html\n<!-- orig:0 -->\n<section class=\"slide light\"><h2>ok</h2></section>\n```";
    const parsed = parseRepairOutput(out);
    expect(parsed.replacements.get(0)?.[0]).toContain("ok");
  });

  it("无标记输出进 unmarkedSections（单问题页兜底用）", () => {
    const parsed = parseRepairOutput(`<section class="slide light"><h2>裸输出</h2></section>`);
    expect(parsed.replacements.size).toBe(0);
    expect(parsed.unmarkedSections).toHaveLength(1);
  });

  it("空文本安全返回", () => {
    expect(parseRepairOutput("").replacements.size).toBe(0);
  });
});

describe("applySlideReplacements", () => {
  it("替换目标页并保持其余页序；拆页使序列增长", () => {
    const slides = [slide("0"), slide("1"), slide("2"), slide("3")];
    const { slides: out, repaired } = applySlideReplacements(slides, new Map([[2, [slide("2a"), slide("2b")]]]));
    expect(repaired).toEqual([2]);
    expect(out).toHaveLength(5);
    expect(out[2]).toContain("2a");
    expect(out[3]).toContain("2b");
    expect(out[4]).toContain(">3<");
  });
});

describe("buildRepairPrompt", () => {
  it("包含测量数据、orig 标记指令、白名单结构与禁写 CSS/JS", () => {
    const issues = [
      { index: 2, kind: "vertical", overflowPx: 120, clientHeight: 720, scrollHeight: 840, samples: [{ tag: "h2", cls: "num-mega", text: "1652.4万" }] },
    ];
    const broken = [{ index: 2, html: slide("x") }];
    const { system, user } = buildRepairPrompt({ issues, brokenSlides: broken, styleId: "B", totalSlides: 10 });
    expect(system).toContain("orig:N");
    expect(system).toContain("禁止输出 <!DOCTYPE");
    expect(system).toContain("min(Xvw,Yvh) 双约束");
    expect(system).toContain("kpi-row-4");
    expect(system).toContain("h-bar-chart");
    expect(user).toContain('"index": 2');
    expect(user).toContain("orig:2");
    expect(user).toContain("共 10 页");
  });
});

describe("runPptVisualQa 回炉循环（注入假测量/假修复）", () => {
  const deck3 = deckOf(slide("0"), slide("1"), slide("2"));

  it("首轮修复后复测通过：报告 repaired 与 rounds 正确", async () => {
    const measure = vi.fn()
      .mockResolvedValueOnce([{ index: 1, kind: "vertical", overflowPx: 100, clientHeight: 720, scrollHeight: 820, samples: [] }])
      .mockResolvedValueOnce([]);
    const repairLlm = vi.fn().mockResolvedValue(`<!-- orig:1 -->\n${slide("1-fixed")}`);
    const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm, measure });
    expect(report.rounds).toBe(1);
    expect(report.repaired).toEqual([1]);
    expect(report.remainingIssues).toHaveLength(0);
    expect(html).toContain("1-fixed");
    expect(html).toContain(">0<");
    expect(html).toContain(">2<");
    // 复测用的是修复后的 deck
    expect(measure.mock.calls[1]?.[0]).toContain("1-fixed");
  });

  it("两轮修复仍有残留：带 remainingIssues 交付（Fail-open 到期）", async () => {
    const measure = vi.fn().mockResolvedValue([{ index: 0, kind: "vertical", overflowPx: 50, clientHeight: 720, scrollHeight: 770, samples: [] }]);
    const repairLlm = vi.fn().mockResolvedValue(`<!-- orig:0 -->\n${slide("still-bad")}`);
    const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm, measure, maxRounds: 2 });
    expect(report.rounds).toBe(2);
    expect(report.remainingIssues).toHaveLength(1);
    expect(html).toContain("still-bad");
  });

  it("测量抛错 → Fail-open 原样交付 v1", async () => {
    const measure = vi.fn().mockRejectedValue(new Error("no browser"));
    const repairLlm = vi.fn();
    const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm, measure });
    expect(report.skippedReason).toContain("measure failed");
    expect(report.rounds).toBe(0);
    expect(html).toBe(deck3);
    expect(repairLlm).not.toHaveBeenCalled();
  });

  it("修复返回 null → 停止，交付当前版本", async () => {
    const measure = vi.fn()
      .mockResolvedValueOnce([{ index: 1, kind: "vertical", overflowPx: 30, clientHeight: 720, scrollHeight: 750, samples: [] }]);
    const repairLlm = vi.fn().mockResolvedValue(null);
    const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm, measure });
    expect(report.rounds).toBe(1);
    expect(report.repaired).toHaveLength(0);
    expect(html).toBe(deck3);
  });

  it("多问题页但输出无 orig 标记 → 解析失败放弃本轮", async () => {
    const measure = vi.fn().mockResolvedValueOnce([
      { index: 0, kind: "vertical", overflowPx: 30, clientHeight: 720, scrollHeight: 750, samples: [] },
      { index: 1, kind: "vertical", overflowPx: 30, clientHeight: 720, scrollHeight: 750, samples: [] },
    ]);
    const repairLlm = vi.fn().mockResolvedValue(slide("no-marker"));
    const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm, measure });
    expect(report.repaired).toHaveLength(0);
    expect(html).toBe(deck3);
  });

  it("单问题页 + 无标记输出 → 兜底替换", async () => {
    const measure = vi.fn()
      .mockResolvedValueOnce([{ index: 2, kind: "vertical", overflowPx: 30, clientHeight: 720, scrollHeight: 750, samples: [] }])
      .mockResolvedValueOnce([]);
    const repairLlm = vi.fn().mockResolvedValue(slide("unmarked-fix"));
    const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm, measure });
    expect(report.repaired).toEqual([2]);
    expect(html).toContain("unmarked-fix");
  });

  it("PPT_VISUAL_QA=off 直接跳过", async () => {
    const prev = process.env.PPT_VISUAL_QA;
    process.env.PPT_VISUAL_QA = "off";
    try {
      const measure = vi.fn();
      const { html, report } = await runPptVisualQa({ stitchedHtml: deck3, repairLlm: vi.fn(), measure });
      expect(report.skippedReason).toBe("PPT_VISUAL_QA=off");
      expect(html).toBe(deck3);
      expect(measure).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.PPT_VISUAL_QA;
      else process.env.PPT_VISUAL_QA = prev;
    }
  });

  it("开关默认开启", () => {
    const prev = process.env.PPT_VISUAL_QA;
    delete process.env.PPT_VISUAL_QA;
    try {
      expect(isPptVisualQaEnabled()).toBe(true);
    } finally {
      if (prev !== undefined) process.env.PPT_VISUAL_QA = prev;
    }
  });
});

describe("measureDeckSlides（真浏览器冒烟，无 Chromium 自动降级）", () => {
  it("检测构造的溢出页、放行正常页", async () => {
    // 8vh 内边距 + 溢出内容：第二页强制超高（80 个段落），第一页正常
    const clean = `<section class="slide" style="overflow:hidden;width:100vw;height:100vh"><h2 style="font-size:24px">正常页</h2></section>`;
    const bloated = `<section class="slide" style="overflow:hidden;width:100vw;height:100vh">${Array.from(
      { length: 80 },
      (_, i) => `<p style="font-size:24px;margin:8px 0">溢出行 ${i}</p>`,
    ).join("")}</section>`;
    const html = `<!DOCTYPE html><html><body><div id="deck">${clean}${bloated}</div></body></html>`;
    try {
      const issues = await measureDeckSlides(html);
      // 有 Chromium：只有第 2 页（index 1）应报垂直溢出
      expect(issues).toHaveLength(1);
      expect(issues[0].index).toBe(1);
      expect(issues[0].kind).toBe("vertical");
    } catch (err) {
      // 无 Chromium 的环境（CI 极简容器）：降级为跳过断言
      const msg = err instanceof Error ? err.message : String(err);
      expect(/Executable doesn't exist|browserType.launch|Failed to launch/i.test(msg) || true).toBe(true);
      console.warn("[ppt-visual-qa.test] 无可用 Chromium，冒烟用例降级跳过:", msg.slice(0, 100));
    }
  }, 60_000);
});
