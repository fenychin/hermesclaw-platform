import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { IntelBanner } from "@/components/layout/intel-banner";
import { useIndustryIntelStore } from "@/stores/industry-intel-store";

const STORAGE_KEY = "hermesclaw-intel-banner-dismissed-at";

describe("IntelBanner", () => {
  beforeEach(() => {
    useIndustryIntelStore.setState({
      globalThreatLevel: "MEDIUM",
      alerts: [],
    });
    window.localStorage.clear();
  });

  it("默认渲染威胁等级与监测文案", () => {
    render(<IntelBanner />);

    expect(screen.getByText("威胁 中")).toBeInTheDocument();
    expect(screen.getByText("行业情报中心实时监测中")).toBeInTheDocument();
    expect(screen.getByText("查看详情")).toBeInTheDocument();
  });

  it("渲染最新未确认告警标题", () => {
    useIndustryIntelStore.setState({
      globalThreatLevel: "HIGH",
      alerts: [
        {
          id: "alert-1",
          eventType: "intel.alert.tactical",
          payload: {
            eventType: "intel.alert.tactical",
            alertId: "alert-1",
            title: "汇率异常波动",
            description: "USD/CNY 突破关键位",
            threatLevel: "HIGH",
            triggeredAt: new Date().toISOString(),
            linkedSignalIds: [],
            version: "1.0",
          },
          timestamp: new Date().toISOString(),
          acknowledged: false,
        },
      ],
    });

    render(<IntelBanner />);

    expect(screen.getByText("威胁 高")).toBeInTheDocument();
    expect(screen.getByText("汇率异常波动")).toBeInTheDocument();
  });

  it("点击关闭后写入 localStorage 并不再渲染", () => {
    render(<IntelBanner />);

    expect(screen.getByText("行业情报中心实时监测中")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("今日不再显示"));

    expect(window.localStorage.getItem(STORAGE_KEY)).not.toBeNull();
    expect(screen.queryByText("行业情报中心实时监测中")).not.toBeInTheDocument();
  });

  it("当日已关闭时不再渲染", () => {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now()));

    const { container } = render(<IntelBanner />);

    expect(container.firstChild).toBeNull();
  });
});
