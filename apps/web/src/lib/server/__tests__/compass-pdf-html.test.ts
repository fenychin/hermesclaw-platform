/**
 * 诊断罗盘 · PDF 打印 HTML 构建器测试
 *
 * 长期红线（pdf 技能规范）：
 * - @page A4 显式声明 + html/body 背景与内容一致（禁浏览器默认边距/子像素白边）
 * - CJK 字体栈必须含通用族兜底（sans-serif）
 * - 真实分页规则：h2 break-after: avoid / thead table-header-group / tr break-inside: avoid
 * - LLM 产物 <script> 与内联事件必须剥离
 */

import { describe, expect, it } from "vitest";
import { renderProposalHtml, renderSignoffHtml } from "@/lib/server/compass-pdf-html";
import { toCompassSubmission } from "@/lib/compass/compass-draft";
import { DEMO_PRESETS } from "@/lib/compass/demo-presets";
import { createEmptyFiveGetsChecklist } from "@orrix/agent-os/event-contracts";

const MARKDOWN = `# 标题

## 一、执行摘要与三本经营账

| 经营账 | 金额 |
| --- | --- |
| 省人账 | HK$79,200 |

- 要点一
> 📊 图表解读：测试结论
`;

describe("renderProposalHtml", () => {
  const html = renderProposalHtml({ title: "测试方案", meta: "生成于 测试", markdown: MARKDOWN });

  it("@page A4 显式声明 + html/body 白底一致", () => {
    expect(html).toContain("@page { size: A4;");
    expect(html).toContain("html, body { margin: 0; padding: 0; background: #ffffff; }");
  });

  it("CJK 字体栈含 sans-serif 通用兜底", () => {
    expect(html).toContain('"Microsoft YaHei"');
    expect(html).toContain("sans-serif");
  });

  it("真实分页规则齐备（孤儿标题/表头重复/行不跨页）", () => {
    expect(html).toContain("break-after: avoid");
    expect(html).toContain("display: table-header-group");
    expect(html).toContain("break-inside: avoid");
    expect(html).toContain("orphans: 2");
  });

  it("Markdown 转换：GFM 表格/引用渲染 + 页眉标题", () => {
    expect(html).toContain("<table>");
    expect(html).toContain("HK$79,200");
    expect(html).toContain("📊 图表解读：测试结论");
    expect(html).toContain("测试方案");
  });

  it("机密红线：<script> 与内联事件被剥离", () => {
    const dirty = renderProposalHtml({
      title: "注入测试",
      markdown: '正文\n<script>alert(1)</script>\n<img src=x onerror="alert(1)">\n表格',
    });
    expect(dirty).not.toContain("<script");
    expect(dirty).not.toContain("onerror");
    expect(dirty).toContain("表格");
  });
});

describe("renderSignoffHtml", () => {
  const submission = toCompassSubmission(DEMO_PRESETS[0].draft);
  const fiveGets = {
    ...createEmptyFiveGetsChecklist(),
    knowledgeSampleHandoverConfirmed: false,
    pilotScope: "尖沙咀旗舰店先行",
    decisionMaker: "林太（创始人）",
  };

  it("五拿条目齐备：唯一目标/试点范围/预算决策链/数据钥匙/时间表 + 签核区", () => {
    const html = renderSignoffHtml({
      title: "五拿确认单",
      submission,
      fiveGets,
    });
    expect(html).toContain("拿「唯一目标」");
    expect(html).toContain("拿「试点范围」");
    expect(html).toContain("尖沙咀旗舰店先行");
    expect(html).toContain("林太（创始人）");
    expect(html).toContain("拿「数据钥匙」开放清单");
    expect(html).toContain("拿「下次会议与立项时间表」");
    expect(html).toContain("客户签核人");
  });

  it("套餐 3 专属知识库移交项按需出现", () => {
    const knowledge = renderSignoffHtml({
      title: "五拿确认单",
      submission: { ...submission, packageMode: "knowledge_infra" },
      fiveGets,
    });
    expect(knowledge).toContain("知识库测试集」移交承诺");

    const growth = renderSignoffHtml({ title: "五拿确认单", submission, fiveGets });
    expect(growth).not.toContain("知识库测试集」移交承诺");
  });
});
