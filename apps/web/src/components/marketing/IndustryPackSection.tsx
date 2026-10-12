"use client"

import { useState, useEffect, useRef } from "react"
import { BRAND } from "@/lib/branding"

// 真实可用行业包清单（仅列出后端实际存在 manifest.yaml 的包）
// P1 修复（2026-07-30）：移除虚构的 medical/education/finance 三个占位 tab，
//   仅保留 foreign-trade（与 industry-packs/foreign-trade/manifest.yaml 对齐）。
//   agents/workflows/connectors 取自 manifest.yaml 实际声明的资源子集。
const TABS = [
  {
    id: "foreign-trade",
    label: "外贸行业包",
    icon: "🌐",
    color: "var(--brand)",
    agents: ["询盘跟进员", "线索分级员", "开发信写手", "报价代理", "客户跟进员"],
    workflows: ["询盘自动分级", "开发信生成", "报价审批流", "订单跟踪", "客户画像"],
    connectors: ["WhatsApp", "Alibaba RFQ", "海关数据", "CRM", "邮件群发"],
    kpis: ["询盘转化率", "报价响应时效", "订单周期", "客户满意度"],
  },
] as const

export function IndustryPackSection() {
  const [activeTab, setActiveTab] = useState<string>("foreign-trade")

  const pack = TABS.find((t) => t.id === activeTab)!

  const sectionRef = useRef<HTMLElement>(null)
  const detailRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = sectionRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("visible")
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.12 },
    )
    const targets = el.querySelectorAll(".fade-in")
    targets.forEach((t) => observer.observe(t))
    return () => observer.disconnect()
  }, [])

  // 切换 tab 时重置 detail fade-in 并立即触发
  useEffect(() => {
    if (detailRef.current) {
      detailRef.current.classList.remove("visible")
      // force reflow then add visible back for the fade-in animation
      void detailRef.current.offsetWidth
      detailRef.current.classList.add("visible")
    }
  }, [activeTab])

  return (
    <section
      ref={sectionRef}
      id="industry"
      data-testid="industry-pack-section"
      className="bg-background"
      style={{
        padding: "96px 24px",
      }}
    >
      <div style={{ maxWidth: 1200, margin: "0 auto" }}>
        {/* 标题 — matches .section-header */}
        <div
          className="fade-in"
          style={{
            textAlign: "center",
            marginBottom: 56,
          }}
        >
          <h2
            className="text-foreground"
            style={{
              fontSize: "clamp(2rem, 4vw, 3rem)",
              fontWeight: 800,
              marginBottom: 12,
            }}
          >
            Industry Pack 行业插件
          </h2>
          <p className="text-muted-foreground" style={{ fontSize: "1.1rem" }}>
            可装载、可停用、可升级、可回滚的行业能力包。
          </p>
        </div>

        {/* Tab buttons — matches .pack-tabs */}
        <div
          data-testid="industry-pack-tabs"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: 12,
            marginBottom: 32,
          }}
        >
          {TABS.map((tab) => {
            const isActive = activeTab === tab.id
            return (
              <button
                key={tab.id}
                data-testid={`industry-tab-${tab.id}`}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className="rounded-lg"
                style={{
                  border: `1px solid ${isActive ? `color-mix(in srgb, ${tab.color} 60%, transparent)` : "var(--border)"}`,
                  padding: "10px 22px",
                  fontSize: "0.875rem",
                  fontWeight: 600,
                  color: isActive ? tab.color : "var(--muted-foreground)",
                  background: isActive ? `color-mix(in srgb, ${tab.color} 13%, transparent)` : "transparent",
                  transition: "all .25s",
                  cursor: "pointer",
                }}
              >
                {tab.icon} {tab.label}
              </button>
            )
          })}
        </div>

        {/* Detail panel — matches .pack-detail */}
        <div
          ref={detailRef}
          data-testid="industry-pack-detail"
          className="fade-in"
          style={{
            border: `1px solid color-mix(in srgb, ${pack.color} 40%, transparent)`,
            borderRadius: 20,
            padding: 36,
            background: `color-mix(in srgb, ${pack.color} 8%, transparent)`,
            display: "grid",
            gap: 24,
            gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
            transition: "all .3s",
          }}
        >
          {/* Roles — matches .pack-col-title + .pack-item */}
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: "0.75rem",
                fontWeight: 700,
                letterSpacing: ".1em",
                textTransform: "uppercase",
                color: pack.color,
                marginBottom: 12,
              }}
            >
              <span>👤</span> 数字员工角色
            </div>
            {pack.agents.map((a) => (
              <div
                key={a}
                className="border border-border bg-card text-muted-foreground rounded-md"
                style={{
                  padding: "8px 12px",
                  fontSize: "0.85rem",
                  marginBottom: 8,
                }}
              >
                {a}
              </div>
            ))}
          </div>

          {/* Workflows */}
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: "0.75rem",
                fontWeight: 700,
                letterSpacing: ".1em",
                textTransform: "uppercase",
                color: pack.color,
                marginBottom: 12,
              }}
            >
              <span>⚙️</span> 工作流模板
            </div>
            {pack.workflows.map((w) => (
              <div
                key={w}
                className="border border-border bg-card text-muted-foreground rounded-md"
                style={{
                  padding: "8px 12px",
                  fontSize: "0.85rem",
                  marginBottom: 8,
                }}
              >
                {w}
              </div>
            ))}
          </div>

          {/* Connectors */}
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: "0.75rem",
                fontWeight: 700,
                letterSpacing: ".1em",
                textTransform: "uppercase",
                color: pack.color,
                marginBottom: 12,
              }}
            >
              <span>🔌</span> 连接器
            </div>
            {pack.connectors.map((c) => (
              <div
                key={c}
                className="border border-border bg-card text-muted-foreground rounded-md"
                style={{
                  padding: "8px 12px",
                  fontSize: "0.85rem",
                  marginBottom: 8,
                }}
              >
                {c}
              </div>
            ))}
          </div>

          {/* KPIs */}
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: "0.75rem",
                fontWeight: 700,
                letterSpacing: ".1em",
                textTransform: "uppercase",
                color: pack.color,
                marginBottom: 12,
              }}
            >
              <span>📊</span> KPI 指标
            </div>
            {pack.kpis.map((k) => (
              <div
                key={k}
                className="border border-border bg-card text-muted-foreground rounded-md"
                style={{
                  padding: "8px 12px",
                  fontSize: "0.85rem",
                  marginBottom: 8,
                }}
              >
                {k}
              </div>
            ))}
          </div>
        </div>

        <p
          className="text-muted-foreground"
          style={{
            textAlign: "center",
            marginTop: 20,
            fontSize: "0.8rem",
          }}
        >
          Industry Pack 不会侵入 {BRAND.controlPlane} / {BRAND.executionPlane} 核心——行业逻辑完全收敛在插件层
        </p>
      </div>

      <style>{`
        .fade-in { opacity: 0; transform: translateY(24px); transition: opacity .6s ease, transform .6s ease; }
        .fade-in.visible { opacity: 1; transform: translateY(0); }
      `}</style>
    </section>
  )
}
