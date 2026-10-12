/**
 * ConnectorExecuteInputSchema — discriminated union 校验测试（M11.2 #1）
 * ========================================================================
 *
 * 覆盖：
 * 1. 各 category 分支合法 payload 通过校验
 * 2. 缺少必填字段被拒
 * 3. category 不匹配（如 http 分支但 category="im"）被拒
 * 4. GenericConnectorInputSchema 兜底契约允许任意额外键
 */
import { describe, it, expect } from "vitest"
import {
  ConnectorExecuteInputSchema,
  HttpConnectorInputSchema,
  ImConnectorInputSchema,
  ScraperConnectorInputSchema,
  CodeExecutorInputSchema,
  GenericConnectorInputSchema,
} from "../connector-lease"

describe("HttpConnectorInputSchema（category=http）", () => {
  it("合法 payload 通过（最小集）", () => {
    const parsed = HttpConnectorInputSchema.parse({
      category: "http",
      connectorId: "conn_http_001",
      url: "https://api.example.com/v1/hook",
    })
    expect(parsed.category).toBe("http")
    // zod .default("POST") 在 parse 后会填充默认值
    expect(parsed.method).toBe("POST")
  })

  it("合法 payload 通过（含 method/headers/body）", () => {
    const parsed = HttpConnectorInputSchema.parse({
      category: "http",
      connectorId: "conn_http_001",
      url: "https://api.example.com/v1/hook",
      method: "PUT",
      headers: { "X-Custom": "value-1" },
      body: { foo: "bar", n: 1 },
    })
    expect(parsed.method).toBe("PUT")
    expect(parsed.headers).toEqual({ "X-Custom": "value-1" })
  })

  it("缺 url 字段被拒", () => {
    expect(
      HttpConnectorInputSchema.safeParse({
        category: "http",
        connectorId: "conn_http_001",
      }).success,
    ).toBe(false)
  })

  it("url 非法（非 URL）被拒", () => {
    expect(
      HttpConnectorInputSchema.safeParse({
        category: "http",
        connectorId: "conn_http_001",
        url: "not-a-url",
      }).success,
    ).toBe(false)
  })

  it("非法 method 枚举被拒", () => {
    expect(
      HttpConnectorInputSchema.safeParse({
        category: "http",
        connectorId: "conn_http_001",
        url: "https://api.example.com",
        method: "INVALID_METHOD",
      }).success,
    ).toBe(false)
  })

  it("缺 connectorId 被拒", () => {
    expect(
      HttpConnectorInputSchema.safeParse({
        category: "http",
        url: "https://api.example.com",
      }).success,
    ).toBe(false)
  })
})

describe("ImConnectorInputSchema（category=im）", () => {
  it("合法 payload 通过", () => {
    const parsed = ImConnectorInputSchema.parse({
      category: "im",
      connectorId: "conn_im_001",
      channel: "wechat",
      to: "openid_xyz",
      body: "hello",
    })
    expect(parsed.channel).toBe("wechat")
  })

  it("channel 枚举非法被拒", () => {
    expect(
      ImConnectorInputSchema.safeParse({
        category: "im",
        connectorId: "conn_im_001",
        channel: "msteams",
        to: "x",
        body: "y",
      }).success,
    ).toBe(false)
  })

  it("缺 body 被拒", () => {
    expect(
      ImConnectorInputSchema.safeParse({
        category: "im",
        connectorId: "conn_im_001",
        channel: "email",
        to: "x@y.com",
      }).success,
    ).toBe(false)
  })
})

describe("ScraperConnectorInputSchema（category=scraper）", () => {
  it("合法 payload 通过（最小集）", () => {
    const parsed = ScraperConnectorInputSchema.parse({
      category: "scraper",
      connectorId: "conn_scraper_001",
      url: "https://example.com",
    })
    expect(parsed.category).toBe("scraper")
  })

  it("url 非法被拒", () => {
    // zod 4 的 z.string().url() 默认接受 http/https/ftp 等多种 scheme，
    // 因此用纯字符串 "not-a-url" 作为非法 url 测试
    expect(
      ScraperConnectorInputSchema.safeParse({
        category: "scraper",
        connectorId: "conn_scraper_001",
        url: "not-a-url",
      }).success,
    ).toBe(false)
  })

  it("maxBytes 超过 10MB 上限被拒", () => {
    expect(
      ScraperConnectorInputSchema.safeParse({
        category: "scraper",
        connectorId: "conn_scraper_001",
        url: "https://example.com",
        maxBytes: 100 * 1024 * 1024,
      }).success,
    ).toBe(false)
  })
})

describe("CodeExecutorInputSchema（category=code-executor）", () => {
  it("合法 payload 通过（python）", () => {
    const parsed = CodeExecutorInputSchema.parse({
      category: "code-executor",
      connectorId: "conn_codexec_001",
      language: "python",
      code: "print('hi')",
    })
    expect(parsed.language).toBe("python")
  })

  it("合法 payload 通过（node + timeout + workingDir）", () => {
    const parsed = CodeExecutorInputSchema.parse({
      category: "code-executor",
      connectorId: "conn_codexec_001",
      language: "node",
      code: "console.log(1)",
      timeoutMs: 5000,
      workingDir: "/tmp",
    })
    expect(parsed.timeoutMs).toBe(5000)
    expect(parsed.workingDir).toBe("/tmp")
  })

  it("language 枚举非法被拒", () => {
    expect(
      CodeExecutorInputSchema.safeParse({
        category: "code-executor",
        connectorId: "conn_codexec_001",
        language: "ruby",
        code: "puts 'hi'",
      }).success,
    ).toBe(false)
  })

  it("code 为空字符串被拒", () => {
    expect(
      CodeExecutorInputSchema.safeParse({
        category: "code-executor",
        connectorId: "conn_codexec_001",
        language: "bash",
        code: "",
      }).success,
    ).toBe(false)
  })

  it("code 超过 50000 字符上限被拒", () => {
    expect(
      CodeExecutorInputSchema.safeParse({
        category: "code-executor",
        connectorId: "conn_codexec_001",
        language: "bash",
        code: "x".repeat(50_001),
      }).success,
    ).toBe(false)
  })

  it("timeoutMs 超过 60s 上限被拒", () => {
    expect(
      CodeExecutorInputSchema.safeParse({
        category: "code-executor",
        connectorId: "conn_codexec_001",
        language: "bash",
        code: "echo hi",
        timeoutMs: 120_000,
      }).success,
    ).toBe(false)
  })
})

describe("ConnectorExecuteInputSchema（discriminatedUnion）", () => {
  it("category=http 命中 HttpConnectorInputSchema 分支", () => {
    const parsed = ConnectorExecuteInputSchema.parse({
      category: "http",
      connectorId: "conn_http_001",
      url: "https://api.example.com",
    })
    expect(parsed.category).toBe("http")
  })

  it("category=im 命中 ImConnectorInputSchema 分支", () => {
    const parsed = ConnectorExecuteInputSchema.parse({
      category: "im",
      connectorId: "conn_im_001",
      channel: "email",
      to: "x@y.com",
      body: "hi",
    })
    // 类型断言：discriminatedUnion parse 后是 union 类型
    expect((parsed as { channel: string }).channel).toBe("email")
  })

  it("category=scraper 命中 ScraperConnectorInputSchema 分支", () => {
    const parsed = ConnectorExecuteInputSchema.parse({
      category: "scraper",
      connectorId: "conn_scraper_001",
      url: "https://example.com",
    })
    expect((parsed as { category: string }).category).toBe("scraper")
  })

  it("category=code-executor 命中 CodeExecutorInputSchema 分支", () => {
    const parsed = ConnectorExecuteInputSchema.parse({
      category: "code-executor",
      connectorId: "conn_codexec_001",
      language: "python",
      code: "print(1)",
    })
    expect((parsed as { language: string }).language).toBe("python")
  })

  it("category 不匹配被拒（http 分支但 category='im'）", () => {
    expect(
      ConnectorExecuteInputSchema.safeParse({
        category: "im",
        connectorId: "conn_x",
        url: "https://example.com", // ← HttpConnectorInputSchema 才有的字段
      }).success,
    ).toBe(false)
  })

  it("未识别 category 被拒", () => {
    expect(
      ConnectorExecuteInputSchema.safeParse({
        category: "unknown-category",
        connectorId: "conn_x",
      }).success,
    ).toBe(false)
  })

  it("缺 category 字段被拒", () => {
    expect(
      ConnectorExecuteInputSchema.safeParse({
        connectorId: "conn_x",
        url: "https://example.com",
      }).success,
    ).toBe(false)
  })
})

describe("GenericConnectorInputSchema（兜底契约）", () => {
  it("任意 category + 任意额外键通过（兜底）", () => {
    const parsed = GenericConnectorInputSchema.parse({
      category: "legacy-category",
      connectorId: "conn_x",
      customField1: { nested: "value" },
      customField2: [1, 2, 3],
    })
    expect(parsed.customField1).toEqual({ nested: "value" })
    expect(parsed.customField2).toEqual([1, 2, 3])
  })

  it("允许空对象", () => {
    const parsed = GenericConnectorInputSchema.parse({})
    expect(parsed).toBeDefined()
  })
})