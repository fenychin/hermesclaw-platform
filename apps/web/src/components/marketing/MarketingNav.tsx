"use client"

import { useState } from "react"
import { BRAND } from "@/lib/branding"

const NAV_LINKS = [
  { label: "架构", href: "#architecture" },
  { label: "行业插件", href: "#industry" },
  { label: "治理", href: "#governance" },
] as const

export function MarketingNav() {
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <nav
      data-testid="marketing-nav"
      className="border-b border-border"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 100,
        background: "color-mix(in srgb, var(--background) 80%, transparent)",
        backdropFilter: "blur(16px)",
      }}
    >
      <div
        style={{
          maxWidth: 1200,
          margin: "0 auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "16px 24px",
        }}
      >
        {/* Logo */}
        <a
          href="/"
          data-testid="marketing-nav-logo"
          className="text-foreground"
          style={{
            fontSize: "1.2rem",
            fontWeight: 800,
            display: "flex",
            alignItems: "center",
            gap: 8,
            textDecoration: "none",
          }}
        >
          <img
            src="/logos/orrix-full.svg"
            alt="ORRIX"
            className="dark:hidden"
            style={{ height: 22 }}
          />
          <img
            src="/logos/orrix-full-white.svg"
            alt="ORRIX"
            className="hidden dark:block"
            style={{ height: 22 }}
          />
        </a>

        {/* Desktop nav links */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 32,
          }}
          className="nav-links-desktop"
        >
          {NAV_LINKS.map((link) => (
            <a
              key={link.label}
              href={link.href}
              className="text-muted-foreground"
              style={{
                fontSize: "0.875rem",
                textDecoration: "none",
                transition: "color .2s",
              }}
              onMouseEnter={(e) => (e.currentTarget.style.color = "var(--foreground)")}
              onMouseLeave={(e) =>
                (e.currentTarget.style.color = "var(--muted-foreground)")
              }
            >
              {link.label}
            </a>
          ))}
          <a
            href="/login"
            className="text-muted-foreground"
            style={{
              fontSize: "0.875rem",
              textDecoration: "none",
              transition: "color .2s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.color = "var(--foreground)")}
            onMouseLeave={(e) =>
              (e.currentTarget.style.color = "var(--muted-foreground)")
            }
          >
            登录
          </a>
          <a
            href="#cta"
            data-testid="marketing-nav-cta"
            className="bg-brand text-brand-foreground hover:bg-brand-muted rounded-md"
            style={{
              fontWeight: 700,
              padding: "8px 20px",
              fontSize: "0.875rem",
              textDecoration: "none",
              transition: "transform .15s",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.transform = "scale(1.04)"
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.transform = "scale(1)"
            }}
          >
            申请内测
          </a>
        </div>

        {/* Mobile toggle */}
        <button
          type="button"
          aria-label="菜单"
          onClick={() => setMobileOpen(!mobileOpen)}
          className="text-foreground nav-mobile-toggle"
          style={{
            display: "none",
            fontSize: "1.5rem",
            background: "none",
            border: "none",
            cursor: "pointer",
          }}
        >
          ☰
        </button>

        <style jsx>{`
          @media (max-width: 768px) {
            .nav-links-desktop { display: none !important; }
            .nav-mobile-toggle { display: block !important; }
          }
        `}</style>
      </div>

      {/* Mobile menu */}
      {mobileOpen && (
        <div
          data-testid="marketing-nav-mobile"
          className="border-t border-border"
          style={{
            padding: "12px 24px 16px",
          }}
        >
          {NAV_LINKS.map((link) => (
            <a
              key={link.label}
              href={link.href}
              onClick={() => setMobileOpen(false)}
              className="text-muted-foreground"
              style={{
                display: "block",
                padding: "10px 0",
                fontSize: "0.9rem",
                textDecoration: "none",
              }}
            >
              {link.label}
            </a>
          ))}
          <a
            href="#cta"
            onClick={() => setMobileOpen(false)}
            className="bg-brand text-brand-foreground hover:bg-brand-muted rounded-md"
            style={{
              display: "block",
              textAlign: "center",
              marginTop: 12,
              padding: 12,
              fontWeight: 700,
              fontSize: "0.875rem",
              textDecoration: "none",
            }}
          >
            申请内测
          </a>
        </div>
      )}
    </nav>
  )
}
