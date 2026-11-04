// @vitest-environment node
// 我的产物 / 交付物抽取服务 —— 纯函数单元测试（2026-11-03）
// 覆盖：
//  - extractDeliverableFromAssistantText：
//      · 完整 ```html 文档（<!DOCTYPE / <html）被抽取
//      · PPT 信号（slide/deck/演示）→ kind=ppt；报告信号 → report；其余 → document
//      · 前置普通代码块（```javascript）不阻断后续 html 围栏抽取
//      · html 片段（无 DOCTYPE/<html）不沉淀
//      · 无围栏 / 空文本 → null
//      · 标题优先级：h1/h2/title → 用户输入 → 兜底
import { describe, it, expect } from "vitest";
import { extractDeliverableFromAssistantText } from "../deliverable-service";

const PPT_HTML = `<!DOCTYPE html>
<html lang="zh">
<head><title>Q4 经营复盘</title></head>
<body><section class="slide"><h1>Q4 经营复盘</h1></section><section class="slide"><p>第二页</p></section></body>
</html>`;

const REPORT_HTML = `<!DOCTYPE html>
<html><head><title>市场研究报告</title></head><body><h1>市场研究报告</h1></body></html>`;

describe("extractDeliverableFromAssistantText", () => {
  it("抽取完整 ```html 文档并识别为 PPT（slide 信号）", () => {
    const result = extractDeliverableFromAssistantText(
      "已生成演示文稿：\n\n\`\`\`html\n" + PPT_HTML + "\n\`\`\`\n\n使用说明…",
      "做个 PPT",
    );
    expect(result).not.toBeNull();
    expect(result!.kind).toBe("ppt");
    expect(result!.content).toContain("<!DOCTYPE html>");
    expect(result!.title).toBe("Q4 经营复盘");
  });

  it("deck 信号同样识别为 ppt（guizang 风格产物）", () => {
    const result = extractDeliverableFromAssistantText(
      "\`\`\`html\n<html><body class=\"deck\"><h1>T</h1></body></html>\n\`\`\`",
      "",
    );
    expect(result).not.toBeNull();
    expect(result!.kind).toBe("ppt");
  });

  it("报告类 html 识别为 report", () => {
    const result = extractDeliverableFromAssistantText(
      "\`\`\`html\n" + REPORT_HTML + "\n\`\`\`",
      "",
    );
    expect(result!.kind).toBe("report");
    expect(result!.title).toBe("市场研究报告");
  });

  it("前置普通代码块不阻断后续 html 围栏抽取", () => {
    const text = "先看脚本：\n\n\`\`\`javascript\nconsole.log(1);\n\`\`\`\n\n交付如下：\n\n\`\`\`html\n" + PPT_HTML + "\n\`\`\`";
    const result = extractDeliverableFromAssistantText(text, "");
    expect(result).not.toBeNull();
    expect(result!.kind).toBe("ppt");
  });

  it("html 片段（无 DOCTYPE/<html）不沉淀", () => {
    const result = extractDeliverableFromAssistantText(
      "\`\`\`html\n<div>仅片段</div>\n\`\`\`",
      "",
    );
    expect(result).toBeNull();
  });

  it("无围栏 / 空文本返回 null", () => {
    expect(extractDeliverableFromAssistantText("普通文本回复", "")).toBeNull();
    expect(extractDeliverableFromAssistantText("", "")).toBeNull();
  });

  it("未闭合围栏但含 HTML 文档标记：救捞修复后沉淀（repaired 标记）", () => {
    // 模拟输出被 max_tokens 截断：围栏未闭合，末尾还有半个被切断的标签
    const truncated =
      "<!DOCTYPE html>\n<html><head><title>截断的演示</title></head><body>\n<section class=\"slide\"><h1>第一页</h1></section>\n<section cla";
    const result = extractDeliverableFromAssistantText("```html\n" + truncated, "做个 PPT");
    expect(result).not.toBeNull();
    expect(result!.repaired).toBe(true);
    expect(result!.kind).toBe("ppt");
    expect(result!.title).toBe("截断的演示");
    // 半个标签被切掉，且补齐了闭合标签
    expect(result!.content).not.toContain("<section cla\n");
    expect(result!.content.endsWith("</body>\n</html>")).toBe(true);
    // 已有完整 </body> 时不重复补
    const truncated2 =
      "<!DOCTYPE html>\n<html><body><section class=\"slide\"><h1>P1</h1></section></body>";
    const r2 = extractDeliverableFromAssistantText("```html\n" + truncated2, "");
    expect(r2!.content.endsWith("</body>\n</html>")).toBe(true);
  });

  it("未闭合围栏语言标记带尾随空白：同样可救捞", () => {
    const truncated = "<!DOCTYPE html>\n<html><body><section class=\"slide\"><h1>P1</h1></section>";
    const result = extractDeliverableFromAssistantText("```html \n" + truncated, "");
    expect(result).not.toBeNull();
    expect(result!.repaired).toBe(true);
    expect(result!.content.endsWith("</body>\n</html>")).toBe(true);
  });

  it("未闭合围栏且无 HTML 文档标记：不误存片段", () => {
    const result = extractDeliverableFromAssistantText(
      "```html\n<div>仅片段，被截断…",
      "",
    );
    expect(result).toBeNull();
  });

  it("标题兜底：无标题标签时用用户输入", () => {
    const result = extractDeliverableFromAssistantText(
      "\`\`\`html\n<html><body><p>无标题</p></body></html>\n\`\`\`",
      "帮我做一份渠道复盘演示",
    );
    expect(result!.title).toBe("帮我做一份渠道复盘演示");
  });
});
