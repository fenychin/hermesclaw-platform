/**
 * mobile-digest 移动端摘要格式化模块单元测试
 *
 * 验证：
 * - 关键章节（摘要/要点等标题）优先提取 summary 与 li 要点（≤5 条、≤70 字）
 * - 无列表时回退段落首句；空输出/失败无错误信息时兜底文案
 * - 三端格式：plainText 无 markdown 结构符号；wecomMarkdown 使用企微子集（font color/加粗/链接）；
 *   feishuCard 卡片结构（header 颜色模板 + elements + 查看按钮）
 * - 状态元数据（emoji/颜色）与时间标签（Asia/Shanghai）
 * - 代码块/表格/分隔线被跳过；任务名超长截断
 */
import { describe, it, expect } from "vitest"

import { buildMobileDigest } from "../mobile-digest"

const SAMPLE_MD = `## 📊 每日 AI 简报

今日共检索 128 篇文章，筛选出 5 条重要动态。

## 摘要

AI 领域今日最重要的事件是大模型编程助手全面进入企业级落地阶段。

## 要点

- **OpenAI** 发布企业版 Codex，支持内网部署
- | 表格行不应出现在要点中 |

\`\`\`bash
curl https://api.example.com/secret
\`\`\`

- Anthropic 发布 Claude 4.5 新模型
- Google DeepMind 获得芯片突破

## 详情

更多内容请见控制台。`

describe("buildMobileDigest 关键章节提取", () => {
  const digest = buildMobileDigest({
    taskName: "每日 AI 简报",
    status: "success",
    output: SAMPLE_MD,
    timestamp: new Date("2026-09-02T08:30:00+08:00"),
    detailUrl: "https://example.com/report",
  })

  it("summary 优先取「摘要」章节首段（内联 markdown 已剥离）", () => {
    expect(digest.summary).toContain("大模型编程助手全面进入企业级落地阶段")
    expect(digest.summary).not.toMatch(/\*\*|##|`/)
  })

  it("要点取 li 列表（≤5 条），代码块/表格内容被跳过", () => {
    expect(digest.points.length).toBe(3)
    expect(digest.points[0]).toBe("OpenAI 发布企业版 Codex，支持内网部署")
    expect(digest.points.join("\n")).not.toContain("表格行")
    expect(digest.points.join("\n")).not.toContain("curl")
  })

  it("plainText：emoji 信息流 + 无 markdown 结构符号 + 长度受控", () => {
    expect(digest.plainText).toContain("✅ 任务完成｜每日 AI 简报")
    expect(digest.plainText).toContain("📌 " + digest.summary)
    expect(digest.plainText).toContain("🔹 OpenAI 发布企业版 Codex")
    expect(digest.plainText).toContain("⏰ ORRIX 自动化 · 09-02 08:30")
    expect(digest.plainText).toContain("🔗 https://example.com/report")
    expect(digest.plainText).not.toMatch(/^#{1,6}\s|\*\*|~~|```|\|.+\|/m)
    expect(digest.plainText.length).toBeLessThanOrEqual(800)
  })

  it("wecomMarkdown：企微子集（font color=info、加粗、报告链接）", () => {
    expect(digest.wecomMarkdown).toContain('<font color="info">✅ 任务完成</font> **每日 AI 简报**')
    expect(digest.wecomMarkdown).toContain("**📌 摘要**")
    expect(digest.wecomMarkdown).toContain("**🔑 关键要点**")
    expect(digest.wecomMarkdown).toContain("[查看完整报告](https://example.com/report)")
    expect(digest.wecomMarkdown.length).toBeLessThanOrEqual(900)
  })

  it("feishuCard：green 模板 + 摘要/要点元素 + note + 查看按钮", () => {
    expect(digest.feishuCard.header.template).toBe("green")
    const contents = JSON.stringify(digest.feishuCard.elements)
    expect(contents).toContain("📌 摘要")
    expect(contents).toContain("🔑 关键要点")
    const tags = digest.feishuCard.elements.map((e) => e.tag)
    expect(tags).toContain("hr")
    expect(tags).toContain("note")
    expect(tags).toContain("action")
    const action = digest.feishuCard.elements.find((e) => e.tag === "action") as {
      actions: { url: string; text: { content: string } }[]
    }
    expect(action.actions[0].url).toBe("https://example.com/report")
    expect(action.actions[0].text.content).toBe("查看完整报告")
  })
})

describe("buildMobileDigest 状态与降级", () => {
  it("failed 状态：以 errorMessage 为内容源，红色模板", () => {
    const digest = buildMobileDigest({
      taskName: "竞品价格爬虫",
      status: "failed",
      errorMessage: "TimeoutError: 上游接口 30s 无响应",
      timestamp: new Date("2026-09-02T23:05:00+08:00"),
    })
    expect(digest.statusLabel).toBe("执行失败")
    expect(digest.feishuCard.header.template).toBe("red")
    expect(digest.plainText).toContain("❌ 执行失败｜竞品价格爬虫")
    expect(digest.summary).toContain("TimeoutError")
    expect(digest.wecomMarkdown).toContain('<font color="warning">')
    expect(digest.plainText).toContain("09-02 23:05")
    expect(digest.plainText).not.toContain("🔗")
  })

  it("成功但无输出：兜底 summary 文案", () => {
    const digest = buildMobileDigest({ taskName: "空任务", status: "success", output: null })
    expect(digest.summary).toBe("本次执行未返回输出内容")
    expect(digest.points.length).toBe(0)
    expect(digest.plainText).toContain("📌 本次执行未返回输出内容")
  })

  it("失败且无错误信息：兜底 summary 文案", () => {
    const digest = buildMobileDigest({ taskName: "坏任务", status: "failed", errorMessage: undefined })
    expect(digest.summary).toBe("任务执行失败，请查看控制台日志")
  })

  it("info 状态：蓝色模板 + 🔔", () => {
    const digest = buildMobileDigest({ taskName: "通知", status: "info", output: "例行提示" })
    expect(digest.feishuCard.header.template).toBe("blue")
    expect(digest.plainText).toContain("🔔 任务通知｜通知")
    expect(digest.wecomMarkdown).toContain('<font color="comment">')
  })
})

describe("buildMobileDigest 解析边界", () => {
  it("无列表 → 回退段落首句（排除 summary 所在段，≤4 条）", () => {
    const digest = buildMobileDigest({
      taskName: "周报",
      status: "success",
      output: "第一段：市场概况良好。\n\n第二段：竞品 A 发布新品。\n\n第三段：建议关注供应链。",
    })
    expect(digest.summary).toContain("市场概况良好")
    expect(digest.points).toEqual(["第二段：竞品 A 发布新品。", "第三段：建议关注供应链。"])
  })

  it("任务名超长截断为 30 字内，卡片标题 ≤28 字", () => {
    const digest = buildMobileDigest({
      taskName: "这是一个特别特别特别长的自动化任务名称需要被截断处理超出三十个字符",
      status: "success",
      output: "ok",
    })
    expect(digest.headline).toContain("…")
    expect(digest.feishuCard.header.title.content.length).toBeLessThanOrEqual(28)
  })

  it("summary 超 110 字截断；要点超 70 字截断", () => {
    const longPara = "很".repeat(200)
    const digest = buildMobileDigest({
      taskName: "长文任务",
      status: "success",
      output: `${longPara}\n\n- ${"点".repeat(120)}`,
    })
    expect(digest.summary.length).toBeLessThanOrEqual(110)
    expect(digest.summary.endsWith("…")).toBe(true)
    expect(digest.points[0].length).toBeLessThanOrEqual(70)
  })

  it("分隔线（---）与非标题段落不干扰解析", () => {
    const digest = buildMobileDigest({
      taskName: "分隔线任务",
      status: "success",
      output: "---\n\n正文第一段即摘要。\n\n---",
    })
    expect(digest.summary).toBe("正文第一段即摘要。")
  })
})
