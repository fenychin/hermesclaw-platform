/**
 * Logger redact 层单元测试（P0 上下文安全边界 · 第一批紧急止血）
 *
 * 覆盖：
 *  - isSensitiveField：各类敏感字段名
 *  - looksLikeSensitiveValue：各类密钥/Token 值模式
 *  - redactContext：字段名匹配脱敏
 *  - redactContext：值匹配脱敏
 *  - redactContext：嵌套对象递归
 *  - redactContext：数组递归
 *  - redactContext：正常字段不脱敏
 */
import { describe, it, expect } from "vitest";
import {
  redactContext,
  isSensitiveField,
  looksLikeSensitiveValue,
} from "@/lib/logger";

describe("Logger - isSensitiveField", () => {
  const sensitiveFields = [
    "password",
    "PASSWORD",
    "passwd",
    "secret",
    "api_key",
    "apiKey",
    "api-key",
    "access_key",
    "secretKey",
    "private_key",
    "clientSecret",
    "auth_token",
    "accessToken",
    "refresh_token",
    "bearer",
    "jwt",
    "session_token",
    "csrf_token",
    "webhook_secret",
    "encryption_key",
    "secrets_encryption_key",
    "invite_recipient_key",
    "openclaw_gateway_token",
    "internal_api_token",
    "cron_secret",
    "authorization",
    "cookie",
    "credential",
  ];

  for (const field of sensitiveFields) {
    it(`检测敏感字段名: ${field}`, () => {
      expect(isSensitiveField(field)).toBe(true);
    });
  }

  const safeFields = [
    "title",
    "description",
    "content",
    "userId",
    "workspaceId",
    "taskId",
    "messages",
    "createdAt",
    "status",
    "name",
    "email",
    "",
  ];

  for (const field of safeFields) {
    it(`不误判安全字段名: ${field || "(empty)"}`, () => {
      expect(isSensitiveField(field)).toBe(false);
    });
  }
});

describe("Logger - looksLikeSensitiveValue", () => {
  const sensitiveValues = [
    "AKIAIOSFODNN7EXAMPLE",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD",
    "xoxb-1234567890-abcdef",
    "sk_live_1234567890abcdefABCDEF",
    "sk_test_1234567890abcdefABCDEF",
    "AIzaSyA1234567890abcdefghijklmnopqrstuv",
    "-----BEGIN RSA PRIVATE KEY-----",
    "-----BEGIN PRIVATE KEY-----",
    "postgresql://user:pass@localhost:5432/db",
    "mongodb://admin:secret@cluster.example.com/db",
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
  ];

  for (const value of sensitiveValues) {
    it(`检测敏感值: ${value.slice(0, 40)}${value.length > 40 ? "…" : ""}`, () => {
      expect(looksLikeSensitiveValue(value)).toBe(true);
    });
  }

  const safeValues = [
    "普通文本",
    "Hello World",
    "2026-07-17T10:30:00Z",
    "user@example.com",
    "https://example.com",
    "",
  ];

  for (const value of safeValues) {
    it(`不误判安全值: ${value.slice(0, 30) || "(empty)"}`, () => {
      expect(looksLikeSensitiveValue(value)).toBe(false);
    });
  }

  it("非字符串输入返回 false", () => {
    expect(looksLikeSensitiveValue(null)).toBe(false);
    expect(looksLikeSensitiveValue(undefined)).toBe(false);
    expect(looksLikeSensitiveValue(123)).toBe(false);
    expect(looksLikeSensitiveValue({})).toBe(false);
  });
});

describe("Logger - redactContext", () => {
  it("字段名匹配敏感模式 → 值替换为 [REDACTED]", () => {
    const ctx = {
      password: "mySecret123",
      api_key: "AKIAIOSFODNN7EXAMPLE",
      normalField: "保留原值",
    };
    const redacted = redactContext(ctx);
    expect(redacted.password).toBe("[REDACTED]");
    expect(redacted.api_key).toBe("[REDACTED]");
    expect(redacted.normalField).toBe("保留原值");
  });

  it("值匹配敏感模式 → 替换为 [REDACTED]", () => {
    const ctx = {
      token: "AKIAIOSFODNN7EXAMPLE",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
      description: "正常描述",
    };
    const redacted = redactContext(ctx);
    expect(redacted.token).toBe("[REDACTED]");
    expect(redacted.jwt).toBe("[REDACTED]");
    expect(redacted.description).toBe("正常描述");
  });

  it("嵌套对象递归脱敏", () => {
    const ctx = {
      config: {
        database: {
          password: "dbPassword",
          url: "postgresql://user:pass@host:5432/db",
        },
        name: "正常配置",
      },
      top_level: "保留",
    };
    const redacted = redactContext(ctx);
    expect(redacted.config.database.password).toBe("[REDACTED]");
    expect(redacted.config.database.url).toBe("[REDACTED]");
    expect(redacted.config.name).toBe("正常配置");
    expect(redacted.top_level).toBe("保留");
  });

  it("数组中的对象递归脱敏", () => {
    const ctx = {
      users: [
        { name: "Alice", password: "pass1" },
        { name: "Bob", password: "pass2" },
      ],
      tags: ["normal", "safe"],
    };
    const redacted = redactContext(ctx);
    expect(redacted.users[0].name).toBe("Alice");
    expect(redacted.users[0].password).toBe("[REDACTED]");
    expect(redacted.users[1].name).toBe("Bob");
    expect(redacted.users[1].password).toBe("[REDACTED]");
    expect(redacted.tags).toEqual(["normal", "safe"]);
  });

  it("数组中的敏感字符串值被脱敏", () => {
    const ctx = {
      tokens: [
        "AKIAIOSFODNN7EXAMPLE",
        "正常值",
        "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD",
      ],
    };
    const redacted = redactContext(ctx);
    expect(redacted.tokens[0]).toBe("[REDACTED]");
    expect(redacted.tokens[1]).toBe("正常值");
    expect(redacted.tokens[2]).toBe("[REDACTED]");
  });

  it("null 和 undefined 保留", () => {
    const ctx = {
      nullable: null,
      undefinable: undefined,
      password: null,
    };
    const redacted = redactContext(ctx);
    expect(redacted.nullable).toBeNull();
    expect(redacted.undefinable).toBeUndefined();
    // password 字段名匹配 → 替换为 [REDACTED]（即使值为 null）
    expect(redacted.password).toBe("[REDACTED]");
  });

  it("数字和布尔值保留", () => {
    const ctx = {
      count: 42,
      enabled: true,
      ratio: 3.14,
    };
    const redacted = redactContext(ctx);
    expect(redacted.count).toBe(42);
    expect(redacted.enabled).toBe(true);
    expect(redacted.ratio).toBe(3.14);
  });

  it("空对象返回空对象", () => {
    expect(redactContext({})).toEqual({});
  });

  it("复杂嵌套结构完整脱敏", () => {
    const ctx = {
      level1: {
        level2: {
          level3: {
            secret: "AKIAIOSFODNN7EXAMPLE",
            normal: "保留",
            array: [
              { password: "p1" },
              { token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig" },
            ],
          },
        },
      },
    };
    const redacted = redactContext(ctx);
    expect(redacted.level1.level2.level3.secret).toBe("[REDACTED]");
    expect(redacted.level1.level2.level3.normal).toBe("保留");
    expect(redacted.level1.level2.level3.array[0].password).toBe("[REDACTED]");
    expect(redacted.level1.level2.level3.array[1].token).toBe("[REDACTED]");
  });
});
