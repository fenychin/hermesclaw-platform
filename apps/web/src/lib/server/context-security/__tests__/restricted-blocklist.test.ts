/**
 * RestrictedBlocklist 单元测试（P0 上下文安全边界 · 第一批紧急止血）
 *
 * 覆盖：
 *  - isRestrictedField：各类敏感字段名
 *  - looksLikeRestrictedValue：各类密钥/Token/连接串值模式
 *  - isRestrictedResourceClass：RESTRICTED 资源类判定
 *  - isForbiddenPath：路径遍历/仓库根/配置目录/glob
 *  - isForbiddenRequestField：强制拒绝字段
 *  - scanRestrictedValues：多模式扫描
 *  - isGovernanceFile：治理文件名判定
 */
import { describe, it, expect } from "vitest";
import {
  isRestrictedField,
  looksLikeRestrictedValue,
  isRestrictedResourceClass,
  isForbiddenPath,
  isForbiddenRequestField,
  scanRestrictedValues,
  isGovernanceFile,
  RESTRICTED_RESOURCE_CLASSES,
  RESTRICTED_GOVERNANCE_FILES,
  FORBIDDEN_REQUEST_FIELDS,
} from "@/lib/server/context-security/restricted-blocklist";

describe("RestrictedBlocklist", () => {
  // ─── isRestrictedField ───
  describe("isRestrictedField", () => {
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
      "connection_string",
      "conn_str",
      "database_url",
      "mongodb_uri",
      "redis_url",
      "amqp_url",
      "env",
      "env_database",
      "system_prompt",
      "internal_config",
      "governance_file",
      "policy_snapshot",
      "approval_snapshot",
      "internal_host",
      "internal_url",
      "private_ip",
      "vpc_endpoint",
      "service_mesh",
    ];

    for (const field of sensitiveFields) {
      it(`检测敏感字段名: ${field}`, () => {
        expect(isRestrictedField(field)).toBe(true);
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
      "industryId",
      "",
    ];

    for (const field of safeFields) {
      it(`不误判安全字段名: ${field || "(empty)"}`, () => {
        expect(isRestrictedField(field)).toBe(false);
      });
    }
  });

  // ─── looksLikeRestrictedValue ───
  describe("looksLikeRestrictedValue", () => {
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
      "-----BEGIN EC PRIVATE KEY-----",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "postgresql://user:pass@localhost:5432/db",
      "mongodb://admin:secret@cluster.example.com/db",
      "redis://default:password@redis.local:6379",
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
      'api_key="AKIA1234567890ABCDEF"',
      "access_token:abcdef1234567890ABCDEFghijk",
    ];

    for (const value of sensitiveValues) {
      it(`检测敏感值模式: ${value.slice(0, 40)}${value.length > 40 ? "…" : ""}`, () => {
        expect(looksLikeRestrictedValue(value)).toBe(true);
      });
    }

    const safeValues = [
      "这是一段普通文本",
      "Hello World",
      "2026-07-17T10:30:00Z",
      "user@example.com",
      "https://example.com/public-doc",
      "项目交付报告",
      "",
    ];

    for (const value of safeValues) {
      it(`不误判安全值: ${value.slice(0, 30) || "(empty)"}`, () => {
        expect(looksLikeRestrictedValue(value)).toBe(false);
      });
    }

    it("非字符串输入返回 false", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(looksLikeRestrictedValue(null as any)).toBe(false);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(looksLikeRestrictedValue(undefined as any)).toBe(false);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(looksLikeRestrictedValue(123 as any)).toBe(false);
    });
  });

  // ─── isRestrictedResourceClass ───
  describe("isRestrictedResourceClass", () => {
    it("所有声明的资源类都被识别", () => {
      for (const cls of RESTRICTED_RESOURCE_CLASSES) {
        expect(isRestrictedResourceClass(cls)).toBe(true);
      }
    });

    it("非 RESTRICTED 资源类返回 false", () => {
      expect(isRestrictedResourceClass("document")).toBe(false);
      expect(isRestrictedResourceClass("knowledge_item")).toBe(false);
      expect(isRestrictedResourceClass("record")).toBe(false);
      expect(isRestrictedResourceClass("public_doc")).toBe(false);
      expect(isRestrictedResourceClass("")).toBe(false);
    });
  });

  // ─── isForbiddenPath ───
  describe("isForbiddenPath", () => {
    const forbiddenPaths = [
      "../secret",
      "../../etc/passwd",
      "apps/web/src/lib/server/secret.ts",
      "packages/hermes-kernel/src/config.ts",
      "prisma/schema.prisma",
      "scripts/deploy.sh",
      "docs/architecture.md",
      ".github/workflows/ci.yml",
      ".agents/config.json",
      ".claude/settings.json",
      ".env",
      ".env.local",
      ".git/config",
      "AGENTS.md",
      "agents.md",
      "CLAUDE.md",
      "PRD.md",
      "SOUL.md",
      "glob:*",
      "glob:/apps/**",
    ];

    for (const path of forbiddenPaths) {
      it(`禁止路径: ${path}`, () => {
        expect(isForbiddenPath(path)).toBe(true);
      });
    }

    const safePaths = [
      "doc_abc123",
      "knowledge_item_xyz",
      "record_2026_001",
      "project_summary",
      "",
    ];

    for (const path of safePaths) {
      it(`允许路径: ${path || "(empty)"}`, () => {
        expect(isForbiddenPath(path)).toBe(false);
      });
    }

    it("非字符串输入返回 false", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(isForbiddenPath(null as any)).toBe(false);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(isForbiddenPath(undefined as any)).toBe(false);
    });
  });

  // ─── isForbiddenRequestField ───
  describe("isForbiddenRequestField", () => {
    it("所有声明的强制拒绝字段都被识别", () => {
      for (const field of FORBIDDEN_REQUEST_FIELDS) {
        expect(isForbiddenRequestField(field)).toBe(true);
      }
    });

    it("非强制拒绝字段返回 false", () => {
      expect(isForbiddenRequestField("purpose")).toBe(false);
      expect(isForbiddenRequestField("taskId")).toBe(false);
      expect(isForbiddenRequestField("dataSelectors")).toBe(false);
      expect(isForbiddenRequestField("")).toBe(false);
    });
  });

  // ─── scanRestrictedValues ───
  describe("scanRestrictedValues", () => {
    it("扫描到单个敏感值", () => {
      const text = "配置中的 AWS Key 是 AKIAIOSFODNN7EXAMPLE";
      const hits = scanRestrictedValues(text);
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(hits.some((h) => h.match.includes("AKIA"))).toBe(true);
    });

    it("扫描到多个不同类型的敏感值", () => {
      const text = `配置如下：
AWS_KEY=AKIAIOSFODNN7EXAMPLE
JWT=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature
SLACK=xoxb-1234567890-abcdef`;
      const hits = scanRestrictedValues(text);
      expect(hits.length).toBeGreaterThanOrEqual(3);
    });

    it("无敏感值时返回空数组", () => {
      const text = "这是一段完全正常的文本，没有任何敏感数据。";
      const hits = scanRestrictedValues(text);
      expect(hits).toHaveLength(0);
    });

    it("空字符串返回空数组", () => {
      expect(scanRestrictedValues("")).toHaveLength(0);
    });

    it("命中结果包含 pattern / match / index", () => {
      const text = "key: AKIAIOSFODNN7EXAMPLE";
      const hits = scanRestrictedValues(text);
      expect(hits.length).toBeGreaterThanOrEqual(1);
      const hit = hits[0];
      expect(typeof hit.pattern).toBe("string");
      expect(typeof hit.match).toBe("string");
      expect(typeof hit.index).toBe("number");
      expect(hit.index).toBeGreaterThanOrEqual(0);
    });

    it("match 返回完整匹配字符串（R8 修复：不再截断加 …）", () => {
      const longJwt = `eyJ${"A".repeat(100)}.eyJzdWIiOiIxIn0.signature`;
      const hits = scanRestrictedValues(longJwt);
      const jwtHit = hits.find((h) => h.match.startsWith("eyJ"));
      expect(jwtHit).toBeTruthy();
      if (jwtHit) {
        // R8 修复：match 现在返回完整匹配字符串，不再 slice(0,32)+"…"
        // 原行为会导致调用方用 .replace("…","") 还原时，若合法值本身含 … 则部分匹配
        expect(jwtHit.match.endsWith("…")).toBe(false);
        expect(jwtHit.match.length).toBeGreaterThan(32);
        // match 是 longJwt 的前缀（正则可能不含尾部 signature）
        expect(longJwt.startsWith(jwtHit.match)).toBe(true);
      }
    });
  });

  // ─── isGovernanceFile ───
  describe("isGovernanceFile", () => {
    it("所有声明的治理文件名都被识别", () => {
      for (const file of RESTRICTED_GOVERNANCE_FILES) {
        expect(isGovernanceFile(file)).toBe(true);
      }
    });

    it("带路径前缀的治理文件名被识别", () => {
      expect(isGovernanceFile("/root/AGENTS.md")).toBe(true);
      expect(isGovernanceFile("apps/web/CLAUDE.md")).toBe(true);
      expect(isGovernanceFile("./docs/PRD.md")).toBe(true);
      expect(isGovernanceFile("../SOUL.md")).toBe(true);
    });

    it("大小写不敏感匹配", () => {
      expect(isGovernanceFile("agents.md")).toBe(true);
      expect(isGovernanceFile("Agents.MD")).toBe(true);
      expect(isGovernanceFile("CLAUDE.MD")).toBe(true);
    });

    it("非治理文件返回 false", () => {
      expect(isGovernanceFile("README.md")).toBe(false);
      expect(isGovernanceFile("package.json")).toBe(false);
      expect(isGovernanceFile("src/index.ts")).toBe(false);
      expect(isGovernanceFile("")).toBe(false);
    });
  });
});
