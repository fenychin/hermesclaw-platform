// @vitest-environment jsdom
/**
 * 合规信任组件族测试（阶段 3.5）
 *
 * - ComplianceTrustBar：四条合规承诺完整渲染（无授权禁止反拆/无证据拒绝生成/三重人工审批/全程审计留痕）
 * - OriginalityBadge：通过/风险双态文案严格映射（禁止交叉显示）
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ComplianceTrustBar, OriginalityBadge } from "../compliance-trust";

describe("ComplianceTrustBar（合规信任条）", () => {
  it("渲染四条合规承诺", () => {
    render(<ComplianceTrustBar />);
    const labels = ["无授权禁止反拆", "无证据拒绝生成", "三重人工审批", "全程审计留痕"];
    for (const label of labels) {
      expect(screen.getByText(label, { exact: false })).toBeInTheDocument();
    }
  });

  it("以 list/listitem 语义标注（可访问性）", () => {
    render(<ComplianceTrustBar />);
    expect(screen.getByRole("list", { name: "合规承诺" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  it("compact 模式不渲染副文案", () => {
    const { rerender } = render(<ComplianceTrustBar compact />);
    expect(screen.queryByText("授权声明必填", { exact: false })).not.toBeInTheDocument();
    rerender(<ComplianceTrustBar />);
    expect(screen.getByText("授权声明必填", { exact: false })).toBeInTheDocument();
  });
});

describe("OriginalityBadge（原创性徽章双态）", () => {
  it("pass=true → 原创性检查通过", () => {
    render(<OriginalityBadge pass />);
    expect(screen.getByText("原创性检查通过")).toBeInTheDocument();
    expect(screen.queryByText(/需人工复核/)).not.toBeInTheDocument();
  });

  it("pass=false → 原创性风险 · 需人工复核（不显示通过）", () => {
    render(<OriginalityBadge pass={false} />);
    expect(screen.getByText(/原创性风险/)).toBeInTheDocument();
    expect(screen.queryByText("原创性检查通过")).not.toBeInTheDocument();
  });
});
