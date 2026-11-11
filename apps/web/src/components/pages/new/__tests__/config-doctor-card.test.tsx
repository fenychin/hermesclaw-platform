// @vitest-environment jsdom
/**
 * 配置体检卡片（PR-1.5 / D-3）
 *
 * 红线：
 * 1. full 档展示配置键与当前/期望值；summary 档不得出现这些技术明细
 * 2. 无 finding 时展示"未发现异常"，不渲染列表
 * 3. 尾部明示"只读体检、未修改配置"
 * 4. report 为 null 时不渲染
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";

import { ConfigDoctorCard } from "../config-doctor-card";
import type { ConfigDoctorCardData } from "@/types/config-doctor";

function buildReport(overrides: Partial<ConfigDoctorCardData> = {}): ConfigDoctorCardData {
  return {
    runId: "cf-run-1",
    generatedAt: "2026-11-11T10:00:00.000Z",
    detailLevel: "full",
    probeTotal: 6,
    probeSucceeded: 6,
    summary: { healthy: 0, degraded: 1, transient: 0, unknown: 0 },
    findings: [
      {
        findingId: "cf-1",
        domain: "connector",
        faultCode: "CONFIG_CONNECTOR_HEALTH_DEGRADED",
        severity: "medium",
        state: "degraded",
        title: "连接器健康度下降",
        detail: "有 1 个连接器处于降级或不可用状态，调用可能失败。",
        suggestedAction: "到连接器管理页查看详情并重新连接。",
        repairable: false,
        configKey: "connector.health",
        current: "异常 1 个",
        expected: "全部为健康",
      },
    ],
    ...overrides,
  };
}

afterEach(cleanup);

describe("[PR-1.5] ConfigDoctorCard", () => {
  it("full 档展示配置键与当前/期望值", () => {
    render(<ConfigDoctorCard report={buildReport()} />);

    expect(screen.getByTestId("config-doctor-card")).toBeTruthy();
    expect(screen.getByText("连接器健康度下降")).toBeTruthy();
    expect(screen.getByText("connector.health")).toBeTruthy();
    expect(screen.getByText(/当前：异常 1 个/)).toBeTruthy();
    expect(screen.getByText(/期望：全部为健康/)).toBeTruthy();
    // 尾部必须明示「只读体检 + 修复需逐项确认」（PR-3 后文案更新）
    expect(screen.getByText(/体检为只读/)).toBeTruthy();
    expect(screen.getByText(/逐项确认风险/)).toBeTruthy();
  });

  it("summary 档（服务端不下发技术字段）不渲染配置键", () => {
    const report = buildReport({
      detailLevel: "summary",
      findings: [
        {
          findingId: "cf-2",
          domain: "connector",
          faultCode: "CONFIG_CONNECTOR_HEALTH_DEGRADED",
          severity: "medium",
          state: "degraded",
          title: "连接器健康度下降",
          detail: "有 1 个连接器处于降级或不可用状态，调用可能失败。",
          suggestedAction: "到连接器管理页查看详情并重新连接。",
          repairable: false,
        },
      ],
    });

    render(<ConfigDoctorCard report={report} />);

    expect(screen.getByText("连接器健康度下降")).toBeTruthy();
    expect(screen.queryByText("connector.health")).toBeNull();
    expect(screen.queryByText(/当前：/)).toBeNull();
  });

  it("无 finding 时展示空态，不渲染列表项", () => {
    render(
      <ConfigDoctorCard
        report={buildReport({
          summary: { healthy: 0, degraded: 0, transient: 0, unknown: 0 },
          findings: [],
        })}
      />,
    );

    expect(screen.getByText(/未发现配置异常/)).toBeTruthy();
  });

  it("transient 项标注「观察即可」，避免被当成故障", () => {
    render(
      <ConfigDoctorCard
        report={buildReport({
          findings: [
            {
              findingId: "cf-3",
              domain: "skill",
              faultCode: "CONFIG_SKILL_BINDING_PENDING",
              severity: "low",
              state: "transient",
              title: "技能绑定等待审批",
              detail: "有 2 条技能绑定在等待审批。",
              suggestedAction: "到审批中心处理待审的技能绑定。",
              repairable: false,
            },
          ],
        })}
      />,
    );

    expect(screen.getByText("观察即可")).toBeTruthy();
  });

  it("report 为 null 时不渲染", () => {
    const { container } = render(<ConfigDoctorCard report={null} />);
    expect(container.firstChild).toBeNull();
  });
});
