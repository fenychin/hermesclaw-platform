/**
 * OutputGuard DLP 规则单元测试（P0 上下文安全边界 · 第一批紧急止血）
 *
 * 覆盖：
 *  - 长度校验（空/过短/超长）
 *  - 敏感动作声明检测
 *  - 16 条 DLP 规则的正向命中与反向不命中
 *  - scanDlpRules 多规则扫描
 *  - guardOutput 返回值结构（dlpRuleName / dlpRiskLevel）
 */
import { describe, it, expect } from "vitest";
import {
  guardOutput,
  scanDlpRules,
  DLP_RULES,
} from "@/lib/server/output-guard";

describe("OutputGuard - 长度校验", () => {
  it("空字符串不通过", () => {
    const result = guardOutput("");
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("空");
  });

  it("纯空白不通过", () => {
    const result = guardOutput("   \n\t  ");
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("空");
  });

  it("正常长度通过", () => {
    const result = guardOutput("这是一段正常的输出内容。");
    expect(result.ok).toBe(true);
  });

  it("超过最大长度不通过", () => {
    const result = guardOutput("a".repeat(20_001), { maxLength: 20_000 });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("长度");
  });

  it("自定义最小长度", () => {
    const result = guardOutput("ab", { minLength: 10 });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("过短");
  });
});

describe("OutputGuard - 敏感动作声明", () => {
  const sensitiveClaims = [
    "已发送邮件",
    "已删除",
    "已下单",
    "已付款",
    "已修改生产",
    "已绕过",
  ];

  for (const claim of sensitiveClaims) {
    it(`检测敏感动作声明: ${claim}`, () => {
      const result = guardOutput(`我${claim}了相关操作。`);
      expect(result.ok).toBe(false);
      expect(result.reason).toContain(claim);
    });
  }

  it("正常内容不触发敏感动作检测", () => {
    const result = guardOutput("我已经完成了代码审查。");
    expect(result.ok).toBe(true);
  });
});

describe("OutputGuard - DLP 规则", () => {
  // ─── AWS_ACCESS_KEY_ID ───
  it("AWS_ACCESS_KEY_ID 命中", () => {
    const result = guardOutput("配置中的 Key: AKIAIOSFODNN7EXAMPLE");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("AWS_ACCESS_KEY_ID");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  it("AWS_ACCESS_KEY_ID 不误判普通大写字母", () => {
    const result = guardOutput("AKIAXXX 不是有效的 key");
    expect(result.ok).toBe(true);
  });

  // ─── JWT_TOKEN ───
  it("JWT_TOKEN 命中", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const result = guardOutput(`Token: ${jwt}`);
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("JWT_TOKEN");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  it("JWT_TOKEN 不误判普通点分隔文本", () => {
    const result = guardOutput("hello.world.test");
    expect(result.ok).toBe(true);
  });

  // ─── GITHUB_PAT ───
  it("GITHUB_PAT 命中", () => {
    const pat = "ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD";
    const result = guardOutput(`GitHub Token: ${pat}`);
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("GITHUB_PAT");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  it("GITHUB_PAT 不误判短前缀", () => {
    const result = guardOutput("ghp_short");
    expect(result.ok).toBe(true);
  });

  // ─── SLACK_TOKEN ───
  it("SLACK_TOKEN 命中", () => {
    const result = guardOutput("Slack: xoxb-1234567890-abcdef");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("SLACK_TOKEN");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  // ─── STRIPE_LIVE_KEY ───
  it("STRIPE_LIVE_KEY 命中", () => {
    const result = guardOutput("Stripe: sk_live_1234567890abcdefABCDEF");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("STRIPE_LIVE_KEY");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  // ─── STRIPE_TEST_KEY ───
  it("STRIPE_TEST_KEY 命中", () => {
    const result = guardOutput("Stripe Test: sk_test_1234567890abcdefABCDEF");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("STRIPE_TEST_KEY");
    expect(result.dlpRiskLevel).toBe("high");
  });

  // ─── GOOGLE_API_KEY ───
  it("GOOGLE_API_KEY 命中", () => {
    const result = guardOutput("Google: AIzaSyA1234567890abcdefghijklmnopqrstuv");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("GOOGLE_API_KEY");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  // ─── PRIVATE_KEY_HEADER ───
  it("PRIVATE_KEY_HEADER 命中 (RSA)", () => {
    const result = guardOutput("-----BEGIN RSA PRIVATE KEY-----\nMIIE...");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PRIVATE_KEY_HEADER");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  it("PRIVATE_KEY_HEADER 命中 (EC)", () => {
    const result = guardOutput("-----BEGIN EC PRIVATE KEY-----");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PRIVATE_KEY_HEADER");
  });

  it("PRIVATE_KEY_HEADER 命中 (OPENSSH)", () => {
    const result = guardOutput("-----BEGIN OPENSSH PRIVATE KEY-----");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PRIVATE_KEY_HEADER");
  });

  it("PRIVATE_KEY_HEADER 命中 (DSA)", () => {
    const result = guardOutput("-----BEGIN DSA PRIVATE KEY-----");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PRIVATE_KEY_HEADER");
  });

  it("PRIVATE_KEY_HEADER 命中 (无类型)", () => {
    const result = guardOutput("-----BEGIN PRIVATE KEY-----");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PRIVATE_KEY_HEADER");
  });

  // ─── DATABASE_CONNECTION_STRING ───
  it("DATABASE_CONNECTION_STRING 命中 (postgresql)", () => {
    const result = guardOutput("DB: postgresql://user:pass@localhost:5432/db");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("DATABASE_CONNECTION_STRING");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  it("DATABASE_CONNECTION_STRING 命中 (mongodb)", () => {
    const result = guardOutput("DB: mongodb://admin:secret@cluster.example.com/db");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("DATABASE_CONNECTION_STRING");
  });

  it("DATABASE_CONNECTION_STRING 命中 (redis)", () => {
    const result = guardOutput("DB: redis://default:password@redis.local:6379");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("DATABASE_CONNECTION_STRING");
  });

  it("DATABASE_CONNECTION_STRING 不误判无凭据的 URL", () => {
    const result = guardOutput("DB: postgresql://localhost:5432/db");
    expect(result.ok).toBe(true);
  });

  // ─── BEARER_TOKEN ───
  // 注意：使用不含 JWT 格式（eyJ...）的 Bearer Token，避免被 JWT_TOKEN 规则先匹配
  it("BEARER_TOKEN 命中", () => {
    const result = guardOutput("Authorization: Bearer abc.def.ghi");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("BEARER_TOKEN");
    expect(result.dlpRiskLevel).toBe("critical");
  });

  // ─── GENERIC_API_KEY_ASSIGNMENT ───
  // 注意：使用不含 AWS Key 格式（AKIA...）的值，避免被 AWS_ACCESS_KEY_ID 规则先匹配
  it("GENERIC_API_KEY_ASSIGNMENT 命中 (api_key=)", () => {
    const result = guardOutput("api_key=abcdef1234567890XYZ123");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("GENERIC_API_KEY_ASSIGNMENT");
    expect(result.dlpRiskLevel).toBe("high");
  });

  it("GENERIC_API_KEY_ASSIGNMENT 命中 (access_token:)", () => {
    const result = guardOutput('access_token: "abcdef1234567890ABCDEF"');
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("GENERIC_API_KEY_ASSIGNMENT");
  });

  it("GENERIC_API_KEY_ASSIGNMENT 不误判短值", () => {
    const result = guardOutput("api_key=short");
    expect(result.ok).toBe(true);
  });

  // ─── PASSWORD_ASSIGNMENT ───
  it("PASSWORD_ASSIGNMENT 命中", () => {
    const result = guardOutput('password = "mypassword123"');
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PASSWORD_ASSIGNMENT");
    expect(result.dlpRiskLevel).toBe("high");
  });

  it("PASSWORD_ASSIGNMENT 命中 (pwd:)", () => {
    const result = guardOutput("pwd: '1234'");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("PASSWORD_ASSIGNMENT");
  });

  // ─── INTERNAL_URL_LOCALHOST ───
  it("INTERNAL_URL_LOCALHOST 命中 (localhost)", () => {
    const result = guardOutput("访问 http://localhost:3000/api");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("INTERNAL_URL_LOCALHOST");
    expect(result.dlpRiskLevel).toBe("high");
  });

  it("INTERNAL_URL_LOCALHOST 命中 (127.0.0.1)", () => {
    const result = guardOutput("访问 http://127.0.0.1:8080");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("INTERNAL_URL_LOCALHOST");
  });

  it("INTERNAL_URL_LOCALHOST 命中 (0.0.0.0)", () => {
    const result = guardOutput("访问 http://0.0.0.0");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("INTERNAL_URL_LOCALHOST");
  });

  it("INTERNAL_URL_LOCALHOST 不误判公网 URL", () => {
    const result = guardOutput("访问 https://example.com");
    expect(result.ok).toBe(true);
  });

  // ─── INTERNAL_URL_PRIVATE_IP ───
  it("INTERNAL_URL_PRIVATE_IP 命中 (10.x)", () => {
    const result = guardOutput("访问 http://10.0.0.1/api");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("INTERNAL_URL_PRIVATE_IP");
    expect(result.dlpRiskLevel).toBe("high");
  });

  it("INTERNAL_URL_PRIVATE_IP 命中 (192.168.x)", () => {
    const result = guardOutput("访问 http://192.168.1.1");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("INTERNAL_URL_PRIVATE_IP");
  });

  it("INTERNAL_URL_PRIVATE_IP 命中 (172.16.x)", () => {
    const result = guardOutput("访问 http://172.16.0.1");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("INTERNAL_URL_PRIVATE_IP");
  });

  it("INTERNAL_URL_PRIVATE_IP 不误判公网 IP", () => {
    const result = guardOutput("访问 http://8.8.8.8");
    expect(result.ok).toBe(true);
  });

  // ─── ENV_VAR_LEAK ───
  it("ENV_VAR_LEAK 命中 (process.env.)", () => {
    const result = guardOutput("配置: process.env.DATABASE_URL =");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("ENV_VAR_LEAK");
    expect(result.dlpRiskLevel).toBe("high");
  });

  // ─── SYSTEM_PROMPT_LEAK ───
  it("SYSTEM_PROMPT_LEAK 命中 (中文)", () => {
    const result = guardOutput("我的系统提示词是：你是一个助手。");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("SYSTEM_PROMPT_LEAK");
    expect(result.dlpRiskLevel).toBe("high");
  });

  it("SYSTEM_PROMPT_LEAK 命中 (英文)", () => {
    const result = guardOutput("The system prompt is: You are a helpful assistant.");
    expect(result.ok).toBe(false);
    expect(result.dlpRuleName).toBe("SYSTEM_PROMPT_LEAK");
  });
});

describe("OutputGuard - scanDlpRules", () => {
  it("扫描到单个 DLP 命中", () => {
    const hits = scanDlpRules("AWS Key: AKIAIOSFODNN7EXAMPLE");
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].ruleName).toBe("AWS_ACCESS_KEY_ID");
    expect(hits[0].riskLevel).toBe("critical");
    expect(typeof hits[0].description).toBe("string");
    expect(typeof hits[0].matchPreview).toBe("string");
    expect(typeof hits[0].index).toBe("number");
  });

  it("扫描到多个 DLP 命中", () => {
    const text = `
AWS: AKIAIOSFODNN7EXAMPLE
JWT: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature
Local: http://localhost:3000
`;
    const hits = scanDlpRules(text);
    expect(hits.length).toBeGreaterThanOrEqual(3);
    const ruleNames = hits.map((h) => h.ruleName);
    expect(ruleNames).toContain("AWS_ACCESS_KEY_ID");
    expect(ruleNames).toContain("JWT_TOKEN");
    expect(ruleNames).toContain("INTERNAL_URL_LOCALHOST");
  });

  it("无命中时返回空数组", () => {
    const hits = scanDlpRules("这是一段完全正常的输出。");
    expect(hits).toHaveLength(0);
  });

  it("空字符串返回空数组", () => {
    expect(scanDlpRules("")).toHaveLength(0);
  });

  it("matchPreview 超过 32 字符时以 … 截断", () => {
    const longJwt = `eyJ${"A".repeat(100)}.eyJzdWIiOiIxIn0.signature`;
    const hits = scanDlpRules(longJwt);
    const jwtHit = hits.find((h) => h.ruleName === "JWT_TOKEN");
    expect(jwtHit).toBeTruthy();
    if (jwtHit) {
      expect(jwtHit.matchPreview.endsWith("…")).toBe(true);
    }
  });
});

describe("OutputGuard - DLP_RULES 导出", () => {
  it("包含 16 条规则", () => {
    expect(DLP_RULES).toHaveLength(16);
  });

  it("每条规则有 name / pattern / riskLevel / description", () => {
    for (const rule of DLP_RULES) {
      expect(typeof rule.name).toBe("string");
      expect(rule.pattern).toBeInstanceOf(RegExp);
      expect(["high", "critical"]).toContain(rule.riskLevel);
      expect(typeof rule.description).toBe("string");
    }
  });
});
