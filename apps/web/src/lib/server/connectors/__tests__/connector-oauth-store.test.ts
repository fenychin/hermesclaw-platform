/**
 * 连接器 OAuth 待连接会话存储单元测试
 *
 * 验证：
 * - startConnectorOAuth 生成 co_ 前缀 state 并填充 startedAt
 * - consumeConnectorOAuth 单次有效：命中返回会话并删除，二次消费返回 null
 * - consumeConnectorOAuth 未知 state 返回 null
 * - peekConnectorOAuth 幂等检测（不消费，仍返回 true）
 * - 过期自动清理：超过 5 分钟 TTL 后 peek / consume 返回 false / null
 */
// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  startConnectorOAuth,
  consumeConnectorOAuth,
  peekConnectorOAuth,
} from "../connector-oauth-store";

function sessions() {
  // connector-oauth-store 通过 declare global 挂载，类型已知
  return globalThis.__connectorOAuthStore!.sessions;
}

beforeEach(() => {
  sessions().clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("startConnectorOAuth", () => {
  it("生成 co_ 前缀的 state，并自动填充 startedAt", () => {
    const state = startConnectorOAuth({ workspaceId: "ws_1", connectorId: "conn-real-github" });
    expect(state).toMatch(/^co_/);
    expect(sessions().has(state)).toBe(true);
    const saved = sessions().get(state);
    expect(saved!.workspaceId).toBe("ws_1");
    expect(saved!.connectorId).toBe("conn-real-github");
    expect(typeof saved!.startedAt).toBe("number");
  });

  it("保留可选 userId 审计字段", () => {
    const state = startConnectorOAuth({
      workspaceId: "ws_2",
      connectorId: "conn-real-github",
      userId: "user_42",
    });
    const saved = sessions().get(state);
    expect(saved!.userId).toBe("user_42");
  });
});

describe("consumeConnectorOAuth", () => {
  it("命中返回会话并删除（单次有效）", () => {
    const state = startConnectorOAuth({ workspaceId: "ws_1", connectorId: "conn-real-github" });
    const session = consumeConnectorOAuth(state);
    expect(session?.workspaceId).toBe("ws_1");
    expect(session?.connectorId).toBe("conn-real-github");
    // 二次消费 → null（防重放）
    expect(consumeConnectorOAuth(state)).toBeNull();
  });

  it("未知 state → 返回 null", () => {
    expect(consumeConnectorOAuth("co_nonexistent")).toBeNull();
  });
});

describe("peekConnectorOAuth", () => {
  it("pending 中返回 true，且不消费（仍可继续 consume）", () => {
    const state = startConnectorOAuth({ workspaceId: "ws_1", connectorId: "conn-real-github" });
    expect(peekConnectorOAuth(state)).toBe(true);
    // peek 不应删除
    expect(consumeConnectorOAuth(state)).not.toBeNull();
    expect(consumeConnectorOAuth(state)).toBeNull();
  });

  it("未知 state → 返回 false", () => {
    expect(peekConnectorOAuth("co_unknown")).toBe(false);
  });
});

describe("过期清理（5 分钟 TTL）", () => {
  it("未过期 → peek 仍 true", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000000);
    const state = startConnectorOAuth({ workspaceId: "ws_1", connectorId: "conn-real-github" });
    vi.advanceTimersByTime(1000 * 60 * 4); // 4 分钟
    expect(peekConnectorOAuth(state)).toBe(true);
  });

  it("超过 5 分钟 → peek 返回 false，consume 返回 null（过期自动清理）", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2000000);
    const state = startConnectorOAuth({ workspaceId: "ws_1", connectorId: "conn-real-github" });
    vi.advanceTimersByTime(1000 * 60 * 6); // 6 分钟
    expect(peekConnectorOAuth(state)).toBe(false);
    expect(consumeConnectorOAuth(state)).toBeNull();
  });
});
