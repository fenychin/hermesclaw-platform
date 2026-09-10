import { describe, expect, it } from "vitest"

import {
  extractCardTitle,
  looksLikeMarkdown,
  markdownToFeishuCard,
} from "../markdown-to-feishu-card"

describe("looksLikeMarkdown", () => {
  it("纯文本返回 false", () => {
    expect(looksLikeMarkdown("你好，今天天气不错。")).toBe(false)
  })

  it("识别标题/列表/粗体/行内代码/表格", () => {
    expect(looksLikeMarkdown("## 标题")).toBe(true)
    expect(looksLikeMarkdown("- 项目一")).toBe(true)
    expect(looksLikeMarkdown("1. 第一项")).toBe(true)
    expect(looksLikeMarkdown("**加粗**")).toBe(true)
    expect(looksLikeMarkdown("`code()`")).toBe(true)
    expect(looksLikeMarkdown("| a | b |")).toBe(true)
    expect(looksLikeMarkdown("> 引用")).toBe(true)
    expect(looksLikeMarkdown("---")).toBe(true)
  })
})

describe("extractCardTitle", () => {
  it("从标题提取", () => {
    expect(extractCardTitle("## 我的活动总结\n\n正文")).toBe("我的活动总结")
  })

  it("从整行粗体提取", () => {
    expect(extractCardTitle("**关键结论**\n正文")).toBe("关键结论")
  })

  it("普通首行不作为标题", () => {
    expect(extractCardTitle("普通开头\n## 后面的标题")).toBeUndefined()
  })
})

describe("markdownToFeishuCard", () => {
  it("纯文本返回 null（保持 text 通道）", () => {
    expect(markdownToFeishuCard("一句话回复")).toBeNull()
  })

  it("空输入返回 null", () => {
    expect(markdownToFeishuCard("")).toBeNull()
    expect(markdownToFeishuCard("   \n  ")).toBeNull()
  })

  it("标题转粗体行 + header 提取", () => {
    const card = markdownToFeishuCard("## 近期活动\n\n- Reddit 调研\n- 工作流运行")
    expect(card).not.toBeNull()
    expect(card?.header?.title.content).toBe("近期活动")
    const firstDiv = card?.elements[0] as { text: { content: string } }
    expect(firstDiv.text.content).toBe("**近期活动**")
    // 列表行转 • 前缀
    const listDiv = card?.elements[1] as { text: { content: string } }
    expect(listDiv.text.content).toContain("• Reddit 调研")
    expect(listDiv.text.content).toContain("• 工作流运行")
  })

  it("分割线转 hr 元素", () => {
    const card = markdownToFeishuCard("段落一\n\n---\n\n段落二")
    expect(card).not.toBeNull()
    const tags = card!.elements.map((e) => e.tag)
    expect(tags).toEqual(["div", "hr", "div"])
  })

  it("保留 **粗体** 与 `code` 行内标记供 lark_md 渲染", () => {
    const card = markdownToFeishuCard("请运行 `npm install` 并 **确认** 结果")
    expect(card).not.toBeNull()
    const div = card!.elements[0] as { text: { content: string } }
    expect(div.text.content).toContain("**确认**")
    expect(div.text.content).toContain("`npm install`")
  })

  it("有序列表编号保留", () => {
    const card = markdownToFeishuCard("步骤：\n\n1. 打开页面\n2. 搜索事件\n3. 勾选保存")
    expect(card).not.toBeNull()
    const listDiv = card!.elements[1] as { text: { content: string } }
    expect(listDiv.text.content).toContain("1. 打开页面")
    expect(listDiv.text.content).toContain("2. 搜索事件")
    expect(listDiv.text.content).toContain("3. 勾选保存")
  })

  it("表格转对齐文本行", () => {
    const md = "| 事件 | 说明 |\n|---|---|\n| im.message.receive_v1 | 接收消息 |\n| im.message.reply_v1 | 回复消息 |"
    const card = markdownToFeishuCard(md)
    expect(card).not.toBeNull()
    const tableDiv = card!.elements[0] as { text: { content: string } }
    expect(tableDiv.text.content).toContain("事件 ｜ 说明")
    expect(tableDiv.text.content).toContain("im.message.receive_v1 ｜ 接收消息")
    expect(tableDiv.text.content).not.toContain("---")
  })

  it("引用转 ❝ 前缀", () => {
    const card = markdownToFeishuCard("> 引用一句\n> 第二行")
    expect(card).not.toBeNull()
    const quoteDiv = card!.elements[0] as { text: { content: string } }
    expect(quoteDiv.text.content).toContain("❝ 引用一句")
    expect(quoteDiv.text.content).toContain("❝ 第二行")
  })

  it("代码块保留行内容", () => {
    const card = markdownToFeishuCard("```\nconst a = 1\nconst b = 2\n```")
    expect(card).not.toBeNull()
    const codeDiv = card!.elements[0] as { text: { content: string } }
    expect(codeDiv.text.content).toContain("const a = 1")
    expect(codeDiv.text.content).toContain("const b = 2")
  })

  it("相邻普通段落行合并为单块（控制块数）", () => {
    // 纯多行文本无 markdown 标记时不转换（走 text 通道）
    expect(markdownToFeishuCard("第一行\n第二行\n第三行")).toBeNull()
    // 含行内标记的连续行合并为单块
    const card = markdownToFeishuCard("**要点** 说明一\n说明二\n说明三")
    expect(card).not.toBeNull()
    expect(card!.elements).toHaveLength(1)
  })

  it("超长输入整体放弃转换（返回 null 降级纯文本）", () => {
    const huge = Array.from({ length: 200 }, (_, i) => `## 标题${i}\n\n${"x".repeat(300)}`).join("\n")
    expect(markdownToFeishuCard(huge)).toBeNull()
  })

  it("外部 header 覆盖自动提取的标题（告警语义色场景）", () => {
    const card = markdownToFeishuCard("## 报告标题\n\n正文内容", {
      header: {
        title: { tag: "plain_text", content: "✅ 任务完成｜每日调研" },
        template: "green",
      },
    })
    expect(card).not.toBeNull()
    expect(card?.header?.title.content).toBe("✅ 任务完成｜每日调研")
    expect(card?.header?.template).toBe("green")
  })
})
