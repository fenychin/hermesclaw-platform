"use client"

import type { CSSProperties } from "react"
import { BRAND } from "@/lib/branding"

export function MarketingFooter() {
  return (
    <footer
      data-testid="marketing-footer"
      className="bg-background border-t border-border"
      style={{
        padding: "64px 24px 32px",
      }}
    >
      <div style={{ maxWidth: 1200, margin: "0 auto" }}>
        <div
          style={{
            display: "grid",
            gap: 32,
            gridTemplateColumns: "2fr 1fr 1fr 1fr",
          }}
          className="footer-grid"
        >
          {/* 品牌描述 */}
          <div>
            <div className="text-foreground" style={{ display: "block", fontSize: "1.1rem", fontWeight: 800, marginBottom: 32 }}>
              <div style={{ display: "flex", alignItems: "center" }}>
                <img
                  src="/logos/orrix-full.svg"
                  alt={BRAND.product}
                  className="dark:hidden"
                  style={{ height: 20 }}
                />
                <img
                  src="/logos/orrix-full-white.svg"
                  alt={BRAND.product}
                  className="hidden dark:block"
                  style={{ height: 20 }}
                />
              </div>
            </div>
            <p
              className="text-muted-foreground"
              style={{ fontSize: "0.875rem", lineHeight: 1.8 }}
            >
              面向中小企业的 AI 数字员工操作系统。<br />
              三域架构，真实闭环，可治理可回滚。
            </p>
          </div>

          {/* 产品链接 */}
          <div className="footer-col">
            <div
              className="text-muted-foreground"
              style={{
                fontSize: "0.7rem",
                fontWeight: 700,
                letterSpacing: ".12em",
                textTransform: "uppercase",
                marginBottom: 14,
              }}
            >
              产品
            </div>
            <a href="#architecture" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              三域架构
            </a>
            <a href="#industry" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              行业插件
            </a>
            <a href="#governance" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              治理中心
            </a>
          </div>

          {/* 开发者链接 */}
          <div className="footer-col">
            <div
              className="text-muted-foreground"
              style={{
                fontSize: "0.7rem",
                fontWeight: 700,
                letterSpacing: ".12em",
                textTransform: "uppercase",
                marginBottom: 14,
              }}
            >
              开发者
            </div>
            <a href="/docs" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              文档
            </a>
            <a href="/api" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              API 参考
            </a>
          </div>

          {/* 法律链接 */}
          <div className="footer-col">
            <div
              className="text-muted-foreground"
              style={{
                fontSize: "0.7rem",
                fontWeight: 700,
                letterSpacing: ".12em",
                textTransform: "uppercase",
                marginBottom: 14,
              }}
            >
              法律
            </div>
            <a href="/privacy" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              隐私政策
            </a>
            <a href="/terms" style={footerLink} onMouseEnter={linkHover} onMouseLeave={linkRest}>
              服务条款
            </a>
          </div>
        </div>

        {/* 底部版权 */}
        <div
          className="text-muted-foreground border-t border-border"
          style={{
            marginTop: 48,
            paddingTop: 24,
            textAlign: "center",
            fontSize: "0.75rem",
          }}
        >
          &copy; 2026 {BRAND.product} &middot; 版本 {BRAND.displayVersion}
        </div>
      </div>

      {/* Responsive grid via <style> — only way without CSS-in-JS in SSR-safe manner */}
      <style>{`
        @media (max-width: 768px) {
          [data-testid="marketing-footer"] .footer-grid { grid-template-columns: 1fr 1fr !important; }
        }
      `}</style>
    </footer>
  )
}

const footerLink: CSSProperties = {
  display: "block",
  fontSize: "0.875rem",
  color: "var(--muted-foreground)",
  marginBottom: 10,
  textDecoration: "none",
  transition: "color .2s",
}

function linkHover(e: React.MouseEvent<HTMLAnchorElement>) {
  e.currentTarget.style.color = "var(--foreground)"
}
function linkRest(e: React.MouseEvent<HTMLAnchorElement>) {
  e.currentTarget.style.color = "var(--muted-foreground)"
}
