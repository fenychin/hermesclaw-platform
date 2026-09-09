import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";

describe("proxy auth bypass", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.DEV_BYPASS_AUTH = "true";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function makeRequest(path: string, method = "POST"): NextRequest {
    const url = new URL(path, "http://localhost:3000");
    return new NextRequest(url, { method });
  }

  it("开发环境 DEV_BYPASS_AUTH=true 时 /api/chat 免认证", () => {
    process.env.NODE_ENV = "development";
    const res = proxy(makeRequest("/api/chat", "POST"));
    expect(res.status).toBe(200);
  });

  it("生产环境 DEV_BYPASS_AUTH=true 时 /api/chat 仍需认证", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/api/chat", "POST"));
    expect(res.status).toBe(401);
  });

  it("生产环境 DEV_BYPASS_AUTH=true 时非 bypass 路由仍需认证", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/api/agents", "POST"));
    expect(res.status).toBe(401);
  });

  it("生产环境 GET 静态资源不受影响", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/_next/static/foo.js", "GET"));
    expect(res.status).toBe(200);
  });
});

describe("reset-password 公开访问（2026-08-24 生产 bug 回归）", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function makeRequest(path: string, method = "GET"): NextRequest {
    const url = new URL(path, "http://localhost:3000");
    return new NextRequest(url, { method });
  }

  it("生产环境未登录访问 /reset-password?token=... 不重定向到 /login（bug 根因回归）", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/reset-password?token=abc123", "GET"));
    // 修复前：307 重定向 /login 且丢弃 token，用户永远到不了新密码输入页
    expect(res.status).toBe(200);
  });

  it("生产环境未登录访问受保护页面仍重定向 /login（负向校验，防 PUBLIC_PAGES 过度放行）", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/settings", "GET"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login");
  });
});

describe("公开静态资源不被未登录重定向劫持（2026-09-09 P0 修复回归）", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function makeRequest(path: string, method = "GET"): NextRequest {
    const url = new URL(path, "http://localhost:3000");
    return new NextRequest(url, { method });
  }

  it("登录页左侧背景图 /auth-side-bg.jpg 不重定向，直接放行", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/auth-side-bg.jpg", "GET"));
    expect(res.status).toBe(200); // 修复前：307 → /login，图片裂
  });

  it("营销页/登录页 logo /logos/orrix-full.png 不重定向，直接放行", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/logos/orrix-full.png", "GET"));
    expect(res.status).toBe(200); // 修复前：307 → /login，logo 缺失
  });

  it("logo 白色版 /logos/orrix-full-white.png 不重定向，直接放行", () => {
    process.env.NODE_ENV = "production";
    const res = proxy(makeRequest("/logos/orrix-full-white.png", "GET"));
    expect(res.status).toBe(200);
  });
});
