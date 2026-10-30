"use client"

import { useState, type FormEvent } from "react"
import { BRAND } from "@/lib/branding"

/** 统计块短版本号：V3.00.24.00-Beta → V3.00 */
const SHORT_VERSION = `V${BRAND.displayVersion.replace(/^V/, "").split(".").slice(0, 2).join(".")}`

const STATS = [
  { value: "4+", label: "行业 Pack" },
  { value: "20+", label: "连接器" },
  { value: "100%", label: "审计字段覆盖" },
  { value: SHORT_VERSION, label: "当前版本" },
] as const

type SubmitStatus = "idle" | "loading" | "success" | "error"

export function CTASection() {
  const [email, setEmail] = useState("")
  const [company, setCompany] = useState("")
  const [useCase, setUseCase] = useState("")
  const [status, setStatus] = useState<SubmitStatus>("idle")
  const [resultMessage, setResultMessage] = useState("")

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const trimmed = email.trim()
    if (!trimmed) return

    setStatus("loading")
    setResultMessage("")

    try {
      const res = await fetch("/api/marketing/early-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmed,
          company: company.trim() || undefined,
          useCase: useCase.trim() || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`)
      }

      // 后端返回 status: PENDING | ALREADY_APPLIED | APPROVED
      setStatus("success")
      const backendStatus = (data as { status?: string }).status
      const message =
        (data as { message?: string }).message
        || (backendStatus === "ALREADY_APPLIED"
          ? "已收到您的申请，正在审核中"
          : backendStatus === "APPROVED"
            ? "您的申请已通过，请查收邀约邮件"
            : "申请已提交，等待管理员审核")
      setResultMessage(message)
      // 成功后清空表单
      setEmail("")
      setCompany("")
      setUseCase("")
    } catch (err: unknown) {
      setStatus("error")
      setResultMessage(
        err instanceof Error ? err.message : "提交失败，请稍后重试",
      )
    }
  }

  return (
    <section
      id="cta"
      data-testid="cta-section"
      style={{
        position: "relative",
        overflow: "hidden",
        textAlign: "center",
        padding: "128px 24px",
      }}
    >
      {/* 光晕 */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            width: 900,
            height: 600,
            borderRadius: "50%",
            background:
              "radial-gradient(circle, color-mix(in srgb, var(--brand) 9%, transparent) 0%, transparent 70%)",
          }}
        />
      </div>

      <div
        style={{
          position: "relative",
          zIndex: 2,
          maxWidth: 700,
          margin: "0 auto",
        }}
      >
        {/* 统计栏 */}
        <div
          data-testid="stats-bar"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: "12px 48px",
            marginBottom: 48,
          }}
        >
          {STATS.map((stat) => (
            <div key={stat.label}>
              <div
                className="text-brand"
                style={{
                  fontSize: "2.5rem",
                  fontWeight: 900,
                  lineHeight: 1,
                }}
              >
                {stat.value}
              </div>
              <div
                className="text-muted-foreground"
                style={{
                  fontSize: "0.8rem",
                  marginTop: 4,
                }}
              >
                {stat.label}
              </div>
            </div>
          ))}
        </div>

        {/* 标题 */}
        <h2
          className="text-foreground"
          style={{
            fontSize: "clamp(2rem, 5vw, 3.5rem)",
            fontWeight: 900,
            lineHeight: 1.15,
            marginBottom: 16,
          }}
        >
          现在就建立你的
          <br />
          <span className="text-brand">AI 数字员工系统</span>
        </h2>

        {/* 副标题 */}
        <p
          className="text-muted-foreground"
          style={{
            fontSize: "1.1rem",
            marginBottom: 24,
          }}
        >
          受控邀约测试中，仅向受邀企业开放专属架构咨询 + Industry Pack 配置支持。
        </p>

        {/* 邀约注册制提示卡片 */}
        <div
          data-testid="cta-invite-notice"
          className="rounded-lg text-left"
          style={{
            border: "1px solid color-mix(in srgb, var(--brand) 30%, transparent)",
            background: "color-mix(in srgb, var(--brand) 6%, transparent)",
            padding: "16px 20px",
            marginBottom: 24,
            maxWidth: 560,
            margin: "0 auto 24px",
          }}
        >
          <p
            className="text-foreground"
            style={{
              fontSize: "0.9rem",
              fontWeight: 600,
              lineHeight: 1.5,
            }}
          >
            测试阶段，暂时不对外开放个人注册，实施邀约注册制。提交下方申请，管理员审核通过后将向您发送邀约邮件。
          </p>
        </div>

        {/* 申请表单 — 仅在非 success 状态展示 */}
        {status !== "success" && (
          <form
            data-testid="cta-form"
            onSubmit={handleSubmit}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 12,
              maxWidth: 480,
              margin: "0 auto",
            }}
          >
            <input
              type="email"
              required
              data-testid="cta-email-input"
              placeholder="企业邮箱 *"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="bg-card text-foreground border border-input rounded-lg"
              style={{
                padding: "14px 18px",
                fontSize: "1rem",
                outline: "none",
                transition: "border-color .25s",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = "color-mix(in srgb, var(--brand) 50%, transparent)"
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor = "var(--input)"
              }}
            />
            <input
              type="text"
              data-testid="cta-company-input"
              placeholder="公司名称（可选）"
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              maxLength={120}
              className="bg-card text-foreground border border-input rounded-lg"
              style={{
                padding: "14px 18px",
                fontSize: "1rem",
                outline: "none",
                transition: "border-color .25s",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = "color-mix(in srgb, var(--brand) 50%, transparent)"
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor = "var(--input)"
              }}
            />
            <textarea
              data-testid="cta-usecase-input"
              placeholder="使用场景（可选，便于审批通过率）"
              value={useCase}
              onChange={(e) => setUseCase(e.target.value)}
              maxLength={500}
              rows={3}
              className="bg-card text-foreground border border-input rounded-lg"
              style={{
                padding: "14px 18px",
                fontSize: "1rem",
                outline: "none",
                transition: "border-color .25s",
                resize: "vertical",
                fontFamily: "inherit",
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = "color-mix(in srgb, var(--brand) 50%, transparent)"
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor = "var(--input)"
              }}
            />
            <button
              type="submit"
              data-testid="cta-submit-btn"
              disabled={status === "loading"}
              className="bg-brand text-brand-foreground hover:bg-brand-muted rounded-lg"
              style={{
                fontWeight: 800,
                padding: "16px 32px",
                fontSize: "1rem",
                transition: "transform .15s, opacity .2s",
                whiteSpace: "nowrap",
                cursor: status === "loading" ? "not-allowed" : "pointer",
                opacity: status === "loading" ? 0.55 : 1,
                border: "none",
              }}
              onMouseEnter={(e) => {
                if (status !== "loading") {
                  e.currentTarget.style.transform = "scale(1.02)"
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = "scale(1)"
              }}
            >
              {status === "loading" ? "提交中..." : "申请内测 →"}
            </button>
          </form>
        )}

        {/* 成功提示 */}
        {status === "success" && (
          <div
            data-testid="cta-success"
            className="text-success rounded-lg"
            style={{
              border: "1px solid color-mix(in srgb, var(--success) 35%, transparent)",
              background: "color-mix(in srgb, var(--success) 12%, transparent)",
              padding: "20px 28px",
              fontSize: "0.95rem",
              fontWeight: 600,
              maxWidth: 480,
              margin: "0 auto",
            }}
          >
            ✅ {resultMessage}
          </div>
        )}

        {/* 错误提示 */}
        {status === "error" && (
          <p
            data-testid="cta-error"
            className="text-destructive"
            style={{
              marginTop: 12,
              fontSize: "0.875rem",
            }}
          >
            {resultMessage}
          </p>
        )}

        {/* 底部说明 */}
        <p
          data-testid="cta-note"
          className="text-muted-foreground"
          style={{
            marginTop: 20,
            fontSize: "0.8rem",
          }}
        >
          所有申请经人工审批后签发邀约 &middot; 数据受 AuditLog 保护 &middot;
          不用于任何第三方营销
        </p>
      </div>
    </section>
  )
}
