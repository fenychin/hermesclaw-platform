/**
 * 知识证据中心组件测试（KB-2）
 *
 * 覆盖工单测试门禁：
 * 1. 页面能渲染空状态。
 * 2. 能显示 insufficient_evidence / access_denied / approval_required / service_degraded。
 * 3. 证据项能跳转到来源摘要与审计 Trace。
 */
// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssetsView } from "../assets-view";
import { EvidenceView } from "../evidence-view";
import { RiskAuditView } from "../risk-audit-view";
import { BrandSystemView } from "../brand-system-view";
import type { KnowledgeAssetView, KnowledgeQueryView, KnowledgeReceiptView, BrandAssetView } from "@/lib/knowledge-types";

// AssetsView 使用 useMutation，测试需要 QueryClient 包装。
function withQC(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
}

const asset: KnowledgeAssetView = {
  assetId: "asset-1",
  title: "产品手册",
  kind: "document",
  sensitivity: "internal",
  status: "active",
  owner: "alice",
  aclVersion: "1.0.0",
  indexSnapshotId: "snap-12345678",
  auditTraceId: "trace-12345678",
  businessDomain: "product",
  createdAt: "2026-08-14T00:00:00+08:00",
};

function makeQuery(status: KnowledgeQueryView["answerStatus"]): KnowledgeQueryView {
  return {
    queryId: `q-${status}`,
    query: "CTA 使用什么颜色",
    answerStatus: status,
    retrievalMode: "hybrid",
    riskLevel: "low",
    policySnapshotId: "policy-1",
    indexSnapshotId: "snap-1",
    auditTraceId: "trace-1",
    retrievalConfidence: 0,
    evidence: [],
    createdAt: "2026-08-14T00:00:00+08:00",
  };
}

describe("AssetsView · 空状态与字段展示", () => {
  it("空列表渲染空状态，不展示营销式指标", () => {
    render(withQC(<AssetsView assets={[]} loading={false} />));
    expect(screen.getByText(/暂无知识资产/)).toBeTruthy();
  });

  it("展示 assetId/title/status/owner/aclVersion/indexSnapshotId/auditTraceId 真实字段", () => {
    render(withQC(<AssetsView assets={[asset]} loading={false} />));
    expect(screen.getByText("产品手册")).toBeTruthy();
    expect(screen.getByText("生效中")).toBeTruthy();
    expect(screen.getByText("alice")).toBeTruthy();
    expect(screen.getByText("1.0.0")).toBeTruthy();
    expect(screen.getByText(/snap-123/)).toBeTruthy();
    expect(screen.getByText(/trace-12/)).toBeTruthy();
  });
});

describe("EvidenceView · 四态展示", () => {
  for (const status of ["insufficient_evidence", "access_denied", "approval_required", "service_degraded"] as const) {
    it(`显示 ${status} 状态`, () => {
      render(<EvidenceView queries={[makeQuery(status)]} loading={false} />);
      const labels: Record<string, string> = {
        insufficient_evidence: "证据不足",
        access_denied: "访问被拒",
        approval_required: "需要审批",
        service_degraded: "服务降级",
      };
      expect(screen.getByText(new RegExp(labels[status]))).toBeTruthy();
    });
  }

  it("空列表渲染空状态", () => {
    render(<EvidenceView queries={[]} loading={false} />);
    expect(screen.getByText(/暂无检索记录/)).toBeTruthy();
  });
});

describe("EvidenceView · 证据跳转审计 Trace", () => {
  it("证据项提供指向审计 Trace 的链接", () => {
    const query: KnowledgeQueryView = {
      ...makeQuery("grounded"),
      retrievalConfidence: 0.8,
      evidence: [
        {
          evidenceId: "ev-1",
          assetVersionId: "av-12345678",
          derivativeId: "d-1",
          locator: { type: "paragraph", paragraph: "1" },
          sourceDigest: "sha256:abcdef12",
          aclDecisionId: "acl-12345678",
          relevanceScore: 0.9,
        },
      ],
    };
    render(<EvidenceView queries={[query]} loading={false} />);
    fireEvent.click(screen.getByText(/CTA 使用什么颜色/));
    const link = screen.getByText(/查看审计 Trace →/);
    expect(link.getAttribute("href")).toContain("traceId=trace-1");
    expect(screen.getByText(/sha256:abcdef12/)).toBeTruthy();
    expect(screen.getByText(/段落 1/)).toBeTruthy();
  });
});

describe("RiskAuditView · 空状态与字段展示", () => {
  it("空列表渲染空状态", () => {
    render(<RiskAuditView receipts={[]} loading={false} />);
    expect(screen.getByText(/暂无审计回执/)).toBeTruthy();
  });

  it("展示 automationLevel/riskLevel/approvalStatus/eventStreamStatus/receiptCompleteness", () => {
    const receipt: KnowledgeReceiptView = {
      receiptId: "r-12345678",
      queryId: "q-1",
      taskId: "task-1",
      workflowRunId: "wf-1",
      tenantId: "tenant-a",
      actorId: "alice",
      auditTraceId: "trace-abc12345",
      policySnapshotId: "policy-1",
      indexSnapshotId: "snap-1",
      answerStatus: "grounded",
      automationLevel: "L1",
      riskLevel: "low",
      approvalStatus: "not_required",
      eventStreamStatus: "not_started",
      receiptCompleteness: "not_applicable",
      evidenceCount: 1,
      createdAt: "2026-08-14T00:00:00+08:00",
    };
    render(<RiskAuditView receipts={[receipt]} loading={false} />);
    expect(screen.getByText("L1")).toBeTruthy();
    expect(screen.getByText("not_required")).toBeTruthy();
    expect(screen.getByText("not_started")).toBeTruthy();
    expect(screen.getByText("not_applicable")).toBeTruthy();
  });
});

describe("BrandSystemView · 空状态与官方/草稿展示", () => {
  it("空列表渲染空状态", () => {
    render(<BrandSystemView assets={[]} loading={false} />);
    expect(screen.getByText(/暂无品牌设计系统资产/)).toBeTruthy();
  });

  it("展示 Token 树、官方状态与审批状态", () => {
    const brandAsset: BrandAssetView = {
      assetId: "brand-1",
      title: "品牌主色 Tokens",
      kind: "design_tokens",
      sensitivity: "internal",
      status: "active",
      owner: "alice",
      aclVersion: "1.0.0",
      indexSnapshotId: "snap-1",
      auditTraceId: "trace-b",
      businessDomain: "brand",
      isOfficial: true,
      approvalStatus: "approved",
      createdAt: "2026-08-14T00:00:00+08:00",
      derivatives: [
        { derivativeId: "d-1", assetVersionId: "av-1", kind: "design_token", tokenPath: "color.brand.primary", tokenType: "color", tokenValue: "#0057FF", componentId: null, componentName: null, usageRule: null, prohibitionRule: null, accessibilityNote: null, sourceParagraph: 1, sourceDigest: "sha256:brand", version: null },
      ],
    };
    render(<BrandSystemView assets={[brandAsset]} loading={false} />);
    expect(screen.getByText("品牌主色 Tokens")).toBeTruthy();
    expect(screen.getByText("官方版本")).toBeTruthy();
    expect(screen.getByText("color.brand.primary")).toBeTruthy();
    expect(screen.getByText("#0057FF")).toBeTruthy();
  });

  it("草稿（未发布）版本标注为草稿", () => {
    const draft: BrandAssetView = {
      assetId: "brand-2",
      title: "草稿品牌",
      kind: "design_tokens",
      sensitivity: "internal",
      status: "evaluated",
      owner: "alice",
      aclVersion: "1.0.0",
      indexSnapshotId: null,
      auditTraceId: "trace-b",
      businessDomain: "brand",
      isOfficial: false,
      approvalStatus: "pending",
      createdAt: "2026-08-14T00:00:00+08:00",
      derivatives: [],
    };
    render(<BrandSystemView assets={[draft]} loading={false} />);
    expect(screen.getByText("草稿（未发布）")).toBeTruthy();
  });
});
