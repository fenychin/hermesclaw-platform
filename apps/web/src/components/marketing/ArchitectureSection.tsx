"use client"

import { useEffect, useRef } from "react"
import { BRAND } from "@/lib/branding"

const DOMAINS = [
  {
    id: "hermes",
    tag: "控制内核",
    title: `${BRAND.controlPlane} — 控制内核`,
    color: "var(--brand)",
    borderColor: "color-mix(in srgb, var(--brand) 25%, transparent)",
    bg: "color-mix(in srgb, var(--brand) 6%, transparent)",
    items: [
      "意图解析 → TaskEnvelope",
      "DAG Workflow 生成与编排",
      "多层记忆管理（会话/项目/组织）",
      "Agent Policy 治理与自动化等级",
      "Evaluation + Proposal + Rollback",
      "AuditLog 写入（治理真相源）",
    ],
  },
  {
    id: "openclaw",
    tag: "执行运行时",
    title: `${BRAND.executionPlane} — 执行运行时`,
    color: "var(--chart-2)",
    borderColor: "color-mix(in srgb, var(--chart-2) 25%, transparent)",
    bg: "color-mix(in srgb, var(--chart-2) 6%, transparent)",
    items: [
      "渠道会话与设备在线状态",
      "连接器动作执行（Connectors/Tools）",
      "长连接事件流（WebSocket / SSE）",
      "ExecutionEvent 流回传",
      "ActionReceipt 存储",
      "Sandbox 模式与主会话切换",
    ],
  },
  {
    id: "industry",
    tag: "行业插件层",
    title: `${BRAND.industryLayer} — 行业插件层`,
    color: "var(--chart-3)",
    borderColor: "color-mix(in srgb, var(--chart-3) 25%, transparent)",
    bg: "color-mix(in srgb, var(--chart-3) 6%, transparent)",
    items: [
      "行业 Agent 模板（岗位化）",
      "行业 Workflow Templates",
      "技能包 + SOP",
      "行业 KPI Schema + Dashboard",
      "行业知识包与字段 schema",
      "行业连接器映射（CRM/ERP/邮件）",
    ],
  },
] as const

const LOOP_STEPS = [
  { label: "TaskEnvelope", color: "var(--brand)" },
  { label: "WorkflowRun", color: "var(--brand)" },
  { label: "ExecutionEvent", color: "var(--chart-2)" },
  { label: "ActionReceipt", color: "var(--chart-2)" },
  { label: "EvaluationReport", color: "var(--chart-3)" },
  { label: "Proposal → Approve", color: "var(--chart-3)" },
]

export function ArchitectureSection() {
  const sectionRef = useRef<HTMLElement>(null)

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

  return (
    <section
      ref={sectionRef}
      id="architecture"
      data-testid="architecture-section"
      style={{ padding: "96px 24px" }}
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
            三域架构
          </h2>
          <p className="text-muted-foreground" style={{ fontSize: "1.1rem" }}>
            每一步都有迹可查，每一次偏差都进入治理流程。
          </p>
        </div>

        {/* 三领域卡片 — matches .arch-grid */}
        <div
          style={{
            display: "grid",
            gap: 20,
            gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))",
            marginBottom: 40,
          }}
        >
          {DOMAINS.map((domain) => (
            <div
              key={domain.id}
              data-testid={`arch-layer-${domain.id}`}
              className="fade-in"
              style={{
                border: `1px solid ${domain.borderColor}`,
                borderRadius: 18,
                padding: 28,
                background: domain.bg,
              }}
            >
              <div
                style={{
                  fontSize: "0.7rem",
                  fontWeight: 700,
                  letterSpacing: ".12em",
                  textTransform: "uppercase",
                  color: domain.color,
                  marginBottom: 4,
                }}
              >
                {domain.tag}
              </div>
              <h3
                className="text-foreground"
                style={{
                  fontSize: "1.05rem",
                  fontWeight: 800,
                  marginBottom: 16,
                }}
              >
                {domain.title}
              </h3>
              <ul style={{ listStyle: "none" }}>
                {domain.items.map((item) => (
                  <li
                    key={item}
                    className="text-muted-foreground"
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 8,
                      fontSize: "0.85rem",
                      marginBottom: 8,
                    }}
                  >
                    <span style={{ color: domain.color, fontSize: "1rem", marginTop: 2 }}>
                      ›
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* 核心业务闭环 — matches .arch-loop */}
        <div
          data-testid="arch-loop"
          className="fade-in border border-border bg-card"
          style={{
            borderRadius: 18,
            padding: "36px 28px",
            textAlign: "center",
          }}
        >
          <h3
            className="text-foreground"
            style={{ fontSize: "1.1rem", fontWeight: 800, marginBottom: 24 }}
          >
            核心业务闭环
          </h3>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            }}
          >
            {LOOP_STEPS.map((step, i) => (
              <div
                key={step.label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <div
                  className="rounded-md"
                  style={{
                    border: `1px solid color-mix(in srgb, ${step.color} 40%, transparent)`,
                    padding: "8px 18px",
                    fontSize: "0.85rem",
                    fontWeight: 600,
                    background: `color-mix(in srgb, ${step.color} 10%, transparent)`,
                    color: step.color,
                  }}
                >
                  {step.label}
                </div>
                {i < LOOP_STEPS.length - 1 && (
                  <span
                    style={{
                      color: "color-mix(in srgb, var(--foreground) 25%, transparent)",
                      fontSize: "0.9rem",
                      userSelect: "none",
                    }}
                  >
                    →
                  </span>
                )}
              </div>
            ))}
          </div>
          <p
            style={{
              marginTop: 20,
              fontSize: "0.8rem",
              color: "color-mix(in srgb, var(--foreground) 25%, transparent)",
            }}
          >
            每步产生审计事件 &middot; 每次执行绑定 workflowRunId &middot;
            每个外部动作可追溯 receipt
          </p>
        </div>
      </div>

      <style>{`
        .fade-in { opacity: 0; transform: translateY(24px); transition: opacity .6s ease, transform .6s ease; }
        .fade-in.visible { opacity: 1; transform: translateY(0); }
      `}</style>
    </section>
  )
}
