import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

describe("middleware auth bypass", () => {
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
    const res = middleware(makeRequest("/api/chat", "POST"));
    expect(res.status).toBe(200);
  });

  it("生产环境 DEV_BYPASS_AUTH=true 时 /api/chat 仍需认证", () => {
    process.env.NODE_ENV = "production";
    const res = middleware(makeRequest("/api/chat", "POST"));
    expect(res.status).toBe(401);
  });

  it("生产环境 DEV_BYPASS_AUTH=true 时非 bypass 路由仍需认证", () => {
    process.env.NODE_ENV = "production";
    const res = middleware(makeRequest("/api/agents", "POST"));
    expect(res.status).toBe(401);
  });

  it("生产环境 GET 静态资源不受影响", () => {
    process.env.NODE_ENV = "production";
    const res = middleware(makeRequest("/_next/static/foo.js", "GET"));
    expect(res.status).toBe(200);
  });
});
