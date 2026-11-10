/**
 * 连接器凭据表单元数据解析（resolveFormEnvVars）单元测试
 *
 * 背景（修复行业包连接器「缺少必需凭证字段」死胡同）：
 * - real-connectors 在 config JSON 中写入结构化 envVars（{key,label,required,placeholder}）
 * - 行业包连接器（mapping.yaml）写入的是 requiredEnvVars 字符串数组，服务端 setup 校验
 *   依赖它，但前端只读取 envVars —— 导致前端误判为「开放接口」，点「直接连接」后被
 *   服务端 400 拒绝，且无任何指引，用户卡在半道上。
 * - resolveFormEnvVars 把两者统一为前端表单可渲染的结构化元数据。
 *
 * 测试覆盖：
 * - 结构化 envVars 存在时原样返回（real-connectors 场景）
 * - envVars 缺失时回填 requiredEnvVars → 结构化对象（行业包场景）
 * - conn-email-blast 具体样例：SENDGRID_API_KEY / FROM_EMAIL / FROM_NAME
 * - 边界：两者均缺 / requiredEnvVars 非数组 / cfg 为 null / undefined
 */
import { describe, it, expect } from "vitest";
import { resolveFormEnvVars } from "../connector-form-metadata";

describe("resolveFormEnvVars — 结构化 envVars 优先", () => {
  it("存在结构化 envVars 时原样返回（real-connectors 场景）", () => {
    const cfg = {
      envVars: [
        { key: "SENDGRID_API_KEY", label: "SendGrid API Key", required: true, placeholder: "SG.xxx" },
        { key: "SENDGRID_FROM_EMAIL", label: "发件人邮箱", required: true },
      ],
      requiredEnvVars: ["SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL", "SENDGRID_FROM_NAME"],
    };
    const result = resolveFormEnvVars(cfg);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      key: "SENDGRID_API_KEY",
      label: "SendGrid API Key",
      required: true,
      placeholder: "SG.xxx",
    });
    // requiredEnvVars 中多余的键（FROM_NAME）不应被追加
    expect(result.some((v) => v.key === "SENDGRID_FROM_NAME")).toBe(false);
  });

  it("结构化 envVars 存在但为空数组时，不返回空数组而是回填 requiredEnvVars", () => {
    const cfg = {
      envVars: [],
      requiredEnvVars: ["CUSTOMS_API_KEY"],
    };
    const result = resolveFormEnvVars(cfg);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      key: "CUSTOMS_API_KEY",
      label: "CUSTOMS_API_KEY",
      required: true,
      placeholder: "填写 CUSTOMS_API_KEY",
    });
  });
});

describe("resolveFormEnvVars — requiredEnvVars 回填（行业包场景）", () => {
  it("conn-email-blast：3 个 SendGrid 必需键全部回填为结构化对象", () => {
    const cfg = {
      requiredEnvVars: ["SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL", "SENDGRID_FROM_NAME"],
    };
    const result = resolveFormEnvVars(cfg);
    expect(result).toHaveLength(3);
    expect(result.map((v) => v.key)).toEqual([
      "SENDGRID_API_KEY",
      "SENDGRID_FROM_EMAIL",
      "SENDGRID_FROM_NAME",
    ]);
    for (const v of result) {
      expect(v.required).toBe(true);
      expect(v.label).toBe(v.key);
      expect(v.placeholder).toBe(`填写 ${v.key}`);
    }
  });

  it("[长期红线] conn-whatsapp：仅 Token 必填，号码/WABA 为可选项（UIRR #030 一键化契约）", () => {
    const cfg = {
      envVars: [
        { key: "WHATSAPP_ACCESS_TOKEN", label: "长期 Token", required: true, placeholder: "EAAG..." },
        { key: "WHATSAPP_PHONE_NUMBER_ID", label: "电话号码 ID（可留空）", required: false },
        { key: "WHATSAPP_BUSINESS_ACCOUNT_ID", label: "WABA ID（可留空）", required: false },
      ],
      requiredEnvVars: ["WHATSAPP_ACCESS_TOKEN"],
    };
    const result = resolveFormEnvVars(cfg);
    expect(result.map((v) => v.key)).toEqual([
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_BUSINESS_ACCOUNT_ID",
    ]);
    expect(result.filter((v) => v.required).map((v) => v.key)).toEqual([
      "WHATSAPP_ACCESS_TOKEN",
    ]);
  });
});

describe("resolveFormEnvVars — 边界与防御", () => {
  it("cfg 为 null 时返回空数组", () => {
    expect(resolveFormEnvVars(null)).toEqual([]);
  });

  it("cfg 为 undefined 时返回空数组", () => {
    expect(resolveFormEnvVars(undefined)).toEqual([]);
  });

  it("cfg 无 envVars 也无 requiredEnvVars 时返回空数组", () => {
    expect(resolveFormEnvVars({})).toEqual([]);
  });

  it("requiredEnvVars 不是数组（如 null / 字符串）时返回空数组而非报错", () => {
    expect(resolveFormEnvVars({ requiredEnvVars: null })).toEqual([]);
    expect(resolveFormEnvVars({ requiredEnvVars: "SENDGRID_API_KEY" })).toEqual([]);
  });

  it("requiredEnvVars 为空数组时返回空数组", () => {
    expect(resolveFormEnvVars({ requiredEnvVars: [] })).toEqual([]);
  });
});
