/**
 * 行业包 config 模板脱敏回归（2026-11-10）
 *
 * 红线：envVars / requiredEnvVars 是「凭据表单元数据」，不是凭据值。
 * 原实现按键名（key）脱敏，把 WHATSAPP_ACCESS_TOKEN 写成 env:PLACEHOLDER，
 * 导致包连接器表单三个字段同名、保存校验失真。
 */
import { describe, it, expect } from "vitest";
import { sanitizeConfigTemplate } from "../pack-config-sanitizer";

describe("sanitizeConfigTemplate", () => {
  it("[长期红线] envVars 表单元数据整体直通（key/label/placeholder 不被脱敏）", () => {
    const cfg = {
      authType: "apikey",
      envVars: [
        {
          key: "WHATSAPP_ACCESS_TOKEN",
          label: "长期 Token",
          required: true,
          placeholder: "EAAG...",
        },
        {
          key: "WHATSAPP_PHONE_NUMBER_ID",
          label: "电话号码 ID",
          required: false,
        },
      ],
    };
    const result = sanitizeConfigTemplate(cfg) as typeof cfg;
    expect(result.envVars).toEqual(cfg.envVars);
    expect(result.envVars[0].key).toBe("WHATSAPP_ACCESS_TOKEN");
    expect(result.envVars.some((v) => v.key.includes("PLACEHOLDER"))).toBe(false);
  });

  it("[长期红线] requiredEnvVars 字符串数组不被脱敏", () => {
    const result = sanitizeConfigTemplate({
      requiredEnvVars: ["WHATSAPP_ACCESS_TOKEN"],
    }) as { requiredEnvVars: string[] };
    expect(result.requiredEnvVars).toEqual(["WHATSAPP_ACCESS_TOKEN"]);
  });

  it("真实密钥字面量仍按敏感键名脱敏", () => {
    const result = sanitizeConfigTemplate({
      apiKey: "sk-live-123",
      clientSecret: "top-secret",
      password: "p@ss",
      nested: { accessToken: "tok" },
      authType: "apikey",
    }) as Record<string, unknown>;
    expect(result.apiKey).toBe("env:PLACEHOLDER");
    expect(result.clientSecret).toBe("env:PLACEHOLDER");
    expect(result.password).toBe("env:PLACEHOLDER");
    expect((result.nested as Record<string, unknown>).accessToken).toBe(
      "env:PLACEHOLDER",
    );
    expect(result.authType).toBe("apikey");
  });

  it("端点为占位变量名时不误伤 endpointEnvVar", () => {
    const result = sanitizeConfigTemplate({
      endpointEnvVar: "WHATSAPP_BASE_URL",
      applyUrl: "https://business.facebook.com/latest/settings/system_users",
    }) as Record<string, unknown>;
    expect(result.endpointEnvVar).toBe("WHATSAPP_BASE_URL");
    expect(result.applyUrl).toContain("business.facebook.com");
  });
});
