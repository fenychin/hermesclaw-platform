import { describe, it, expect } from "vitest";
import { IM_CHANNELS, validateChannelCredentials } from "../channel-accounts";

/**
 * 回归测试：Slack 渠道接入（2026-11-10 用户验收反馈）
 *
 * 背景：官方办公应用「Slack 官方办公应用」原先只读进程环境变量 SLACK_BOT_TOKEN，
 *   设置页无入口 → 用户无法自助接入。现改为「设置 → IM 渠道 → Slack」录入 Bot Token，
 *   安装官方插件时从工作区加密凭据读取。
 *
 * 契约（[长期红线]）：
 *   1. slack 必须存在于 IM_CHANNELS（设置页与 API 的 schema 同源）
 *   2. slack 凭据 schema：botToken 必填、非空字符串
 *   3. 2026-11-11 Events API 接入后 signingSecret 必填（验签能力不可缺省）
 */
describe("Slack 渠道凭据", () => {
  it("slack 在 IM_CHANNELS 中（设置页有入口）", () => {
    expect(IM_CHANNELS).toContain("slack");
  });

  it("botToken + signingSecret 必填：合法凭据通过，缺任一拒绝", () => {
    expect(
      validateChannelCredentials("slack", {
        botToken: "xoxb-1234567890",
        signingSecret: "s3cr3t",
      }).ok,
    ).toBe(true);
    expect(validateChannelCredentials("slack", {}).ok).toBe(false);
    expect(validateChannelCredentials("slack", { botToken: "" }).ok).toBe(false);
    expect(validateChannelCredentials("slack", { botToken: "xoxb-1234567890" }).ok).toBe(false);
    expect(
      validateChannelCredentials("slack", { botToken: "xoxb-1234567890", signingSecret: "" }).ok,
    ).toBe(false);
  });
});
