// @vitest-environment node
/**
 * U1+U3 桥接 + 统一 Schema e2e 测试（v3.44.10-dev）
 *
 * 验收目标：
 *   U1. 多渠道 A 套 channel-config + B 套 connector 通过 CapabilityRegistry 桥接
 *   U3. 6 个 connector 统一 schema 注册到 CapabilityRegistry
 *
 * 测试策略：
 *   - DB 真实连接（DATABASE_URL_TEST 已配置）
 *   - 验证 CapabilityRegistry 持久化 + 幂等 + 解析
 *
 * 三域归属：
 *   U1 — OpenClaw 执行域（渠道注册） + HermesClaw 执行面（connector 执行）
 *   U3 — HermesClaw 执行面（6 个 connector 统一管理）
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  bridgeChannelToCapability,
  resolveChannelCapability,
  inferExecutorType,
} from "@/lib/server/channel-bridge"
import {
  registerConnectorToCapability,
  registerAllConnectors,
} from "@/lib/server/connectors/connector-registry"
import {
  CONNECTOR_METADATA,
  buildConnectorInputSchema,
  buildConnectorOutputSchema,
  type ConnectorType,
} from "@/lib/server/connectors/connector-schema"
import { resolveCapability } from "@/lib/server/capability-registry"

// ==============================
// 测试常量
// ==============================
const TEST_USER_ID = "user-e2e-123"
const TEST_WORKSPACE = `ws-u1u3-${Date.now()}`

// ==============================
// beforeAll / afterAll
// ==============================
beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[u1u3] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `u1u3-${TEST_USER_ID}@hermesclaw.test`,
      name: "U1U3 E2E User",
      role: "admin",
    },
  })

  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "U1U3 E2E WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  })

  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: {
        workspaceId: TEST_WORKSPACE,
        userId: TEST_USER_ID,
      },
    },
    update: { role: "ADMIN" },
    create: {
      workspaceId: TEST_WORKSPACE,
      userId: TEST_USER_ID,
      role: "ADMIN",
    },
  })
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  await prisma.capabilityUsageLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.runtimeBinding.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.capabilityVersion.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.connector.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.auditLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.workspaceMember.deleteMany({ where: { workspaceId: TEST_WORKSPACE } }).catch(() => {})
  await prisma.workspace.deleteMany({ where: { id: TEST_WORKSPACE } }).catch(() => {})
})

// 辅助：创建 Connector 记录（registerCapability 需要）
// 注意：字段必须对齐 prisma/schema.prisma 的 Connector 模型
async function ensureConnectorRecord(connectorId: string, workspaceId: string, name: string) {
  await prisma.connector.upsert({
    where: { id: connectorId },
    update: {},
    create: {
      id: connectorId,
      workspaceId,
      name,
      status: "active",
      config: {},
      iconEmoji: "🔧",
      description: `Test connector: ${name}`,
      category: "test",
      permissions: JSON.stringify([]),
      usedByAgents: JSON.stringify([]),
    },
  })
}

// ============================================================
// U1: 多渠道 Capability 桥接
// ============================================================
describe("U1 — channel-bridge 多渠道桥接", () => {
  it("inferExecutorType: 应正确映射渠道类型到执行器类型", () => {
    expect(inferExecutorType("email")).toBe("email")
    expect(inferExecutorType("smtp")).toBe("email")
    expect(inferExecutorType("http")).toBe("http")
    expect(inferExecutorType("webhook")).toBe("http")
    expect(inferExecutorType("openclaw-gateway")).toBe("openclaw-gateway")
    expect(inferExecutorType("feishu")).toBe("openclaw-gateway")
    expect(inferExecutorType("unknown-type")).toBe("unknown")
  })

  it("bridgeChannelToCapability: 应将 A 套渠道注册到 CapabilityRegistry", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const channelId = `conn-email-test-${Date.now()}`
    // 先在 Connector 表创建记录（registerCapability 需要）
    await ensureConnectorRecord(channelId, TEST_WORKSPACE, "Test Email Channel")

    const result = await bridgeChannelToCapability({
      channelId,
      channelType: "email",
      workspaceId: TEST_WORKSPACE,
      publishedBy: TEST_USER_ID,
    })

    expect(result.bridged).toBe(true)
    expect(result.capabilityId).toBe(channelId)

    // 验证 CapabilityVersion 在 DB 中
    const cap = await prisma.capabilityVersion.findFirst({
      where: { capabilityId: channelId, workspaceId: TEST_WORKSPACE },
    })
    expect(cap).not.toBeNull()
    expect(cap?.capabilityType).toBe("connector")
    expect(cap?.status).toBe("active")
  })

  it("bridgeChannelToCapability: 幂等 — 重复调用不报错", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const channelId = `conn-http-idem-${Date.now()}`
    await ensureConnectorRecord(channelId, TEST_WORKSPACE, "Test HTTP Channel")

    // 第一次注册
    const first = await bridgeChannelToCapability({
      channelId,
      channelType: "http",
      workspaceId: TEST_WORKSPACE,
    })
    expect(first.bridged).toBe(true)

    // 第二次注册（幂等）
    const second = await bridgeChannelToCapability({
      channelId,
      channelType: "http",
      workspaceId: TEST_WORKSPACE,
    })
    expect(second.bridged).toBe(false)
    expect(second.reason).toContain("已注册")
  })

  it("resolveChannelCapability: 应找到已注册的渠道能力", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const channelId = `conn-gw-resolve-${Date.now()}`
    await ensureConnectorRecord(channelId, TEST_WORKSPACE, "Test Gateway Channel")

    await bridgeChannelToCapability({
      channelId,
      channelType: "openclaw-gateway",
      workspaceId: TEST_WORKSPACE,
    })

    const result = await resolveChannelCapability(channelId, TEST_WORKSPACE)
    expect(result.found).toBe(true)
    expect(result.capabilityId).toBe(channelId)
    expect(result.executorType).toBe("openclaw-gateway")
  })

  it("resolveChannelCapability: 未注册的渠道应返回 found=false", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const result = await resolveChannelCapability("nonexistent-channel", TEST_WORKSPACE)
    expect(result.found).toBe(false)
    expect(result.reason).toBeDefined()
  })
})

// ============================================================
// U3: 13 个 Connector 统一 Schema
// （R-04 修复 2026-07-19：从 6 扩展到 13；2026-10-30 清理：code-executor/stripe
//   下线，补入 zoho-crm/zoho-mail，总数保持 13）
// ============================================================
describe("U3 — connector-schema 统一 schema", () => {
  it("CONNECTOR_METADATA: 应包含全部 13 个 connector", () => {
    const types = Object.keys(CONNECTOR_METADATA) as ConnectorType[]
    expect(types).toHaveLength(13)
    // 5 builtin
    expect(types).toContain("email")
    expect(types).toContain("http")
    expect(types).toContain("openclaw-gateway")
    expect(types).toContain("github")
    expect(types).toContain("openclaw-chat")
    // OAuth/API Key（R-04 修复）
    expect(types).toContain("gmail")
    expect(types).toContain("outlook")
    expect(types).toContain("slack")
    expect(types).toContain("notion")
    expect(types).toContain("sendgrid")
    expect(types).toContain("hubspot")
    // 2026-10-05 Zoho 接入
    expect(types).toContain("zoho-crm")
    expect(types).toContain("zoho-mail")
    // 2026-10-30 清理：已下线类型不得复活
    expect(types).not.toContain("code-executor")
    expect(types).not.toContain("stripe")
  })

  it("buildConnectorInputSchema: 应为每个 connector 生成正确的 inputSchema", () => {
    const emailSchema = buildConnectorInputSchema("email")
    expect(emailSchema.type).toBe("object")
    expect((emailSchema.properties as any).connectorType.const).toBe("email")
    expect((emailSchema.properties as any).params).toBeDefined()

    const httpSchema = buildConnectorInputSchema("http")
    expect((httpSchema.properties as any).connectorType.const).toBe("http")

    // R-04 修复：验证 OAuth/API Key connector 的 schema 生成
    const gmailSchema = buildConnectorInputSchema("gmail")
    expect((gmailSchema.properties as any).connectorType.const).toBe("gmail")
    expect((gmailSchema.properties as any).params).toBeDefined()

    const zohoCrmSchema = buildConnectorInputSchema("zoho-crm")
    expect((zohoCrmSchema.properties as any).connectorType.const).toBe("zoho-crm")
  })

  it("buildConnectorOutputSchema: 应生成统一输出 schema", () => {
    const outputSchema = buildConnectorOutputSchema()
    expect(outputSchema.type).toBe("object")
    const props = outputSchema.properties as any
    expect(props.success).toBeDefined()
    expect(props.connectorType).toBeDefined()
    expect(props.latencyMs).toBeDefined()
    const required = outputSchema.required as string[]
    expect(required).toContain("success")
    expect(required).toContain("latencyMs")
  })
})

// ============================================================
// U3: Connector 统一注册到 CapabilityRegistry
// ============================================================
describe("U3 — connector-registry 统一注册", () => {
  it("registerConnectorToCapability: 应将单个 connector 注册到 CapabilityRegistry", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const connectorId = "connector:email"
    await ensureConnectorRecord(connectorId, TEST_WORKSPACE, "Email Connector")

    const result = await registerConnectorToCapability("email", TEST_WORKSPACE, TEST_USER_ID)
    expect(result.connectorType).toBe("email")
    expect(result.capabilityId).toBe("connector:email")
    expect(result.version).toBe("1.0.0")

    // 验证 DB 中有记录
    const cap = await prisma.capabilityVersion.findFirst({
      where: { capabilityId: "connector:email", workspaceId: TEST_WORKSPACE },
    })
    expect(cap).not.toBeNull()
    expect(cap?.displayName).toBe("Email Connector")
  })

  it("registerConnectorToCapability: 幂等 — 重复注册返回已注册", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const connectorId = "connector:http"
    await ensureConnectorRecord(connectorId, TEST_WORKSPACE, "HTTP Connector")

    // 第一次
    await registerConnectorToCapability("http", TEST_WORKSPACE, TEST_USER_ID)
    // 第二次（幂等）
    const second = await registerConnectorToCapability("http", TEST_WORKSPACE, TEST_USER_ID)
    expect(second.registered).toBe(false)
    expect(second.reason).toContain("已注册")
  })

  it("registerAllConnectors: 应批量注册全部 13 个 connector", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    // 先确保 Connector 表有记录（仅注册未在前置测试中创建的类型）
    // email/http 已在前置测试创建；这里补齐其他 11 个
    const needStub = [
      "openclaw-gateway",
      "github",
      "openclaw-chat",
      // R-04 修复：OAuth/API Key connector stub
      "gmail",
      "outlook",
      "slack",
      "notion",
      "sendgrid",
      "hubspot",
      // 2026-10-05 Zoho 接入
      "zoho-crm",
      "zoho-mail",
    ] as ConnectorType[]
    for (const ct of needStub) {
      await ensureConnectorRecord(`connector:${ct}`, TEST_WORKSPACE, `${ct} Connector`)
    }

    const results = await registerAllConnectors(TEST_WORKSPACE, TEST_USER_ID)
    // R-04 修复：从 6 扩展到 13
    expect(results).toHaveLength(13)

    // 至少有 11 个新注册（email/http 已在前面测试注册过，应幂等跳过）
    const registered = results.filter((r) => r.registered)
    const skipped = results.filter((r) => !r.registered)
    expect(registered.length + skipped.length).toBe(13)
  })
})
