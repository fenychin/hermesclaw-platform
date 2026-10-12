// @vitest-environment node
// 导入链 json-extractor → harness-llm → llm-provider 会在模块顶层实例化
// Anthropic SDK，jsdom 环境触发 dangerouslyAllowBrowser 防护，故声明 node 环境。
import { describe, it, expect } from "vitest"
import { extractStrictJson } from "../json-extractor"

describe("extractStrictJson（v3.45 Deep Research 实战经验 · 2026-08-29）", () => {
  describe("策略 1：raw 直接解析", () => {
    it("严格 JSON 字符串直接解析", () => {
      const r = extractStrictJson('{"foo": "bar", "n": 1}')
      expect(r.strategy).toBe("raw")
      expect(r.json).toEqual({ foo: "bar", n: 1 })
    })

    it("非字符串输入直接返回", () => {
      const r = extractStrictJson({ foo: "bar" })
      expect(r.strategy).toBe("raw")
      expect(r.json).toEqual({ foo: "bar" })
    })

    it("前后空白不影响解析", () => {
      const r = extractStrictJson('   \n  {"foo":"bar"}\n  ')
      expect(r.strategy).toBe("raw")
      expect(r.json).toEqual({ foo: "bar" })
    })

    it("嵌套 JSON 正确解析", () => {
      const r = extractStrictJson(
        '{"questions":[{"id":"q1","text":"x","options":[{"id":"a","label":"A"}]}]}',
      )
      expect(r.strategy).toBe("raw")
      expect((r.json as { questions: unknown[] }).questions).toHaveLength(1)
    })
  })

  describe("策略 2：fenced 剥离 ```json 包裹", () => {
    it("首尾 ```json ... ``` 包裹", () => {
      const r = extractStrictJson('```json\n{"foo":"bar"}\n```')
      expect(r.strategy).toBe("fenced")
      expect(r.json).toEqual({ foo: "bar" })
    })

    it("首尾 ``` ... ``` 不带 json 标签", () => {
      const r = extractStrictJson('```\n{"foo":"bar"}\n```')
      expect(r.strategy).toBe("fenced")
      expect(r.json).toEqual({ foo: "bar" })
    })

    it("大小写 JSON 标签", () => {
      const r = extractStrictJson('```JSON\n{"foo":"bar"}\n```')
      expect(r.strategy).toBe("fenced")
      expect(r.json).toEqual({ foo: "bar" })
    })
  })

  describe("策略 3：first 贪婪取第一个完整 JSON", () => {
    it("前缀文本 + JSON + 后缀文本（典型 LLM 输出）", () => {
      const r = extractStrictJson(
        '好的，让我帮你分析。\n{"questions":[{"id":"q1"}],"summary":"动力电池"}\n希望对你有帮助！',
      )
      expect(r.strategy).toBe("first")
      expect((r.json as { questions: unknown[] }).questions).toHaveLength(1)
    })

    it("多行字符串字段正确提取", () => {
      const r = extractStrictJson(
        '```json\n{"text":"line1\\nline2\\nline3","value":42}\n```',
      )
      expect(r.json).toEqual({ text: "line1\nline2\nline3", value: 42 })
    })

    it("Markdown 标题 + JSON 块", () => {
      const r = extractStrictJson('## AI 助手输出\n\n{"foo":"bar"}')
      expect(r.strategy).toBe("first")
      expect(r.json).toEqual({ foo: "bar" })
    })
  })

  describe("失败路径", () => {
    it("纯文本无 JSON 抛错", () => {
      expect(() => extractStrictJson("好的，让我帮你研究一下。")).toThrow(
        /无法解析为 JSON/,
      )
    })

    it("空字符串抛错", () => {
      expect(() => extractStrictJson("")).toThrow(/输出为空字符串/)
    })

    it("错误信息包含原始文本前 500 字符（便于调试）", () => {
      const longText = "纯文本" + "x".repeat(600)
      try {
        extractStrictJson(longText)
        expect.fail("应该抛错")
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        expect(msg).toContain("纯文本")
        // 不应包含完整 600 个 x
        expect(msg.length).toBeLessThan(longText.length + 200)
      }
    })
  })

  describe("真实 LLM 输出场景（回归案例）", () => {
    it("Claude 风格 markdown 包裹", () => {
      const llmOutput = `Here is the JSON output you requested:

\`\`\`json
{
  "summary": "动力电池行业研究",
  "questions": [
    {"id": "q1", "text": "范围", "options": [{"id": "a", "label": "全球"}]}
  ]
}
\`\`\`

Let me know if you need more.`
      const r = extractStrictJson(llmOutput)
      expect((r.json as { summary: string }).summary).toBe("动力电池行业研究")
    })

    it("DeepSeek 偶尔的尾部注释", () => {
      const llmOutput = `{"planId":"plan_abc","summary":"x"}
# 注释：上面是方案`
      const r = extractStrictJson(llmOutput)
      expect((r.json as { planId: string }).planId).toBe("plan_abc")
    })

    it("嵌套 markdown 注释 + JSON", () => {
      const llmOutput = `好的，让我先解释一下思路...

\`\`\`json
{"topic":"动力电池"}
\`\`\`

上面就是研究主题，你可以基于此继续。`
      const r = extractStrictJson(llmOutput)
      expect((r.json as { topic: string }).topic).toBe("动力电池")
    })
  })
})
