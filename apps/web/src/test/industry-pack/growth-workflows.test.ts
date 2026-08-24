/**
 * CC-2 契约测试 —— Growth Pack 工作流 DAG 与任务输入门禁
 *
 * 覆盖（ORRIX CC-2）：
 *   1. outbound / content-factory 两个 DAG 资产可装载且符合 WorkflowDagFileSchema
 *   2. 外部动作节点（connector-call）必须有 human-approval 前置门（审批缺失即停住）
 *   3. 负路径门禁：无 compliance profile / 无 evidence / maxProspects>20 均被拒
 *   （重复 idempotency key 由 TaskEnvelope @@unique 在 dispatch 层拦截，见 CC-3）
 */
import { describe, it, expect } from "vitest"
import { loadIndustryWorkflowDag } from "@orrix/agent-os/sdk"
import {
  OutboundCampaignInputSchema,
  ContentFactoryInputSchema,
} from "@foreign-trade/growth-schemas"

/** 反向遍历边，判断某节点上游是否存在 human-approval 节点 */
function hasApprovalGateBefore(
  dag: { nodes: any[]; edges: any[] },
  nodeId: string,
  visited = new Set<string>(),
): boolean {
  if (visited.has(nodeId)) return false
  visited.add(nodeId)
  const node = dag.nodes.find((n) => n.id === nodeId)
  if (!node) return false
  if (node.config?.nodeType === "human-approval") return true
  const predecessors = dag.edges.filter((e) => e.to === nodeId).map((e) => e.from)
  return predecessors.some((p) => hasApprovalGateBefore(dag, p, visited))
}

function connectorNodes(dag: { nodes: any[] }) {
  return dag.nodes.filter((n) => n.config?.nodeType === "connector-call")
}

/** 外部写动作节点（不可逆副作用），必须审批门控 */
function externalWriteNodes(dag: { nodes: any[] }) {
  return dag.nodes.filter((n) => n.config?.externalWrite === true)
}

describe("Growth Pack 工作流 DAG（CC-2）", () => {
  it("outbound DAG 可装载且结构正确", () => {
    const dag = loadIndustryWorkflowDag("foreign-trade", "outbound")
    expect(dag).not.toBeNull()
    expect(dag!.id).toBe("outbound")
    expect(dag!.nodes.length).toBe(10)
    expect(connectorNodes(dag!).length).toBe(2) // research-prospects + send-test-email
    expect(externalWriteNodes(dag!).length).toBe(1) // 仅 send-test-email
  })

  it("content-factory DAG 可装载且结构正确", () => {
    const dag = loadIndustryWorkflowDag("foreign-trade", "content-factory")
    expect(dag).not.toBeNull()
    expect(dag!.id).toBe("content-factory")
    expect(dag!.nodes.length).toBe(16)
    expect(connectorNodes(dag!).length).toBe(8) // 8 个 OpenClaw 连接器节点
    expect(externalWriteNodes(dag!).length).toBe(1) // 仅 distribute（social.publish）
  })

  it("每个外部写动作节点上游都有 human-approval 前置门（审批缺失即停住）", () => {
    for (const wfId of ["outbound", "content-factory"]) {
      const dag = loadIndustryWorkflowDag("foreign-trade", wfId)!
      expect(externalWriteNodes(dag).length).toBeGreaterThan(0)
      for (const node of externalWriteNodes(dag)) {
        expect(
          hasApprovalGateBefore(dag, node.id),
          `${wfId}:${node.id} 缺少 human-approval 前置门`,
        ).toBe(true)
      }
    }
  })
})

describe("任务输入门禁（CC-2 负路径）", () => {
  const validOutbound = {
    complianceProfileId: "compliance-demo-1",
    knowledgeEvidenceRefs: ["kb-1"],
    payload: {
      campaignName: "北美测试",
      icpProfileId: "icp-demo-1",
      maxProspects: 10,
      channel: "EMAIL_TEST",
      requireHumanApproval: true,
    },
  }

  it("无 compliance profile 被拒", () => {
    const { complianceProfileId: _omit, ...rest } = validOutbound
    expect(() => OutboundCampaignInputSchema.parse(rest)).toThrow()
  })

  it("无 evidence 被拒", () => {
    expect(() =>
      OutboundCampaignInputSchema.parse({
        ...validOutbound,
        knowledgeEvidenceRefs: [],
      }),
    ).toThrow(/knowledgeEvidenceRefs/)
  })

  it("maxProspects > 20 被拒", () => {
    expect(() =>
      OutboundCampaignInputSchema.parse({
        ...validOutbound,
        payload: { ...validOutbound.payload, maxProspects: 21 },
      }),
    ).toThrow(/上限 20/)
  })

  it("合法输入通过", () => {
    expect(OutboundCampaignInputSchema.parse(validOutbound).payload.channel).toBe("EMAIL_TEST")
  })

  it("内容工厂 licenseNote 缺失被拒", () => {
    expect(() =>
      ContentFactoryInputSchema.parse({
        complianceProfileId: "compliance-demo-1",
        reference: { type: "VIDEO_URL", sourceUrl: "https://example.com/v" },
        ipContext: {
          personaProfileId: "persona-demo-1",
          knowledgeEvidenceRefs: ["kb-1"],
          brandKitId: "brandkit-demo-1",
        },
        production: { renderProfileId: "render-demo-1" },
      }),
    ).toThrow(/licenseNote/)
  })
})
