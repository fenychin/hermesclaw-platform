/**
 * 深度研究输出机密防护测试（2026-11-12 复核，ADR-041）[长期红线]
 *
 * 覆盖：JSON 出口过滤（命中替换+审计 / 正常透传）、SSE 帧级过滤
 * （aggregator_done 重写含 id 行、其余帧透传、帧截断跨 chunk、ping 帧透传、收尾残余帧）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} as unknown as import("@/generated/prisma-v3/client").PrismaClient }))
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, createLogger: vi.fn() }))
vi.mock("@/lib/server/audit", () => ({ writeAuditLog: vi.fn().mockResolvedValue(undefined), actorFromSession: vi.fn().mockResolvedValue("tester@example.com") }))

import { writeAuditLog } from "@/lib/server/audit"
import {
  guardResearchSynthesis,
  createResearchSseFilter,
  RESEARCH_CONFIDENTIAL_REFUSAL,
} from "@/app/api/search/_lib/confidential-research-guard"

const LEAKY = "本项目治理见 AGENTS.md 第六章，接口为 /api/rollbacks。"
const CLEAN = "## 一、研究概要\n欧洲灯具市场 2026 年规模约 42 亿欧元，数据缺失处已标注。"

describe("guardResearchSynthesis [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  it("泄漏报告 → 替换为统一拒绝话术 + 写高风险审计", () => {
    const out = guardResearchSynthesis(LEAKY, { workspaceId: "ws-1", channel: "deep_research_json" })
    expect(out).not.toContain("AGENTS.md")
    expect(out).toBe(RESEARCH_CONFIDENTIAL_REFUSAL)
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "dialog.confidential.leak.blocked",
      riskLevel: "high",
      workspaceId: "ws-1",
    }))
  })

  it("正常报告原样返回，不写审计", () => {
    const out = guardResearchSynthesis(CLEAN, { workspaceId: "ws-1", channel: "deep_research_json" })
    expect(out).toBe(CLEAN)
    expect(writeAuditLog).not.toHaveBeenCalled()
  })

  it("空串直通", () => {
    expect(guardResearchSynthesis("", { workspaceId: "ws-1", channel: "research_stream_sse" })).toBe("")
  })
})

describe("createResearchSseFilter [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  const frame = (event: string, data: Record<string, unknown>, id?: number) =>
    (id !== undefined ? `id: ${id}\n` : "") + "data: " + JSON.stringify({ event, ...data }) + "\n\n"

  it("aggregator_done 泄漏帧 → synthesis 被重写，id 行与 seq 保留", () => {
    const filter = createResearchSseFilter({ workspaceId: "ws-1" })
    const raw = frame("aggregator_done", { synthesis: LEAKY, seq: 7, degraded: false }, 7)
    const out = filter(raw, false)
    expect(out).toContain("id: 7\n")
    const payload = JSON.parse(out.split("\n").find((l) => l.startsWith("data: "))!.slice(5))
    expect(payload.synthesis).toBe(RESEARCH_CONFIDENTIAL_REFUSAL)
    expect(payload.seq).toBe(7)
    expect(out).not.toContain("AGENTS.md")
    expect(writeAuditLog).toHaveBeenCalled()
  })

  it("正常 aggregator_done 与其他事件帧原样透传", () => {
    const filter = createResearchSseFilter({ workspaceId: "ws-1" })
    const raw =
      frame("plan_ready", { sub_queries: ["q1"], seq: 1 }, 1) +
      frame("aggregator_done", { synthesis: CLEAN, seq: 9 }, 9) +
      frame("done", { status: "ok", seq: 10 }, 10)
    expect(filter(raw, false)).toBe(raw)
    expect(writeAuditLog).not.toHaveBeenCalled()
  })

  it("帧截断跨 chunk：拆成两半喂入，结果与整喂一致", () => {
    const raw = frame("aggregator_done", { synthesis: CLEAN, seq: 3 }, 3)
    const cut = Math.floor(raw.length / 2)
    const filter = createResearchSseFilter({ workspaceId: "ws-1" })
    expect(filter(raw.slice(0, cut), false)).toBe("") // 前半块无完整帧，不产出
    expect(filter(raw.slice(cut), true)).toBe(raw) // 后半块拼齐后原样透传
  })

  it("ping 帧与非 JSON 帧原样透传", () => {
    const filter = createResearchSseFilter({ workspaceId: "ws-1" })
    const ping = "data: " + JSON.stringify({ event: "ping", timestamp: "2026-11-12T00:00:00+08:00" }) + "\n\n"
    const malformed = "data: not-json\n\n"
    expect(filter(ping + malformed, false)).toBe(ping + malformed)
  })
})
