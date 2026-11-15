import { describe, it, expect } from "vitest";
import { IM_CHANNELS, validateChannelCredentials } from "../channel-accounts";

/**
 * 回归测试：Slack 渠道接入（2026-11-10 用户验收反馈 / 2026-11-15 插件安装修复）
 *
 * 背景：
 *   - 2026-11-10：官方办公应用「Slack 官方办公应用」原先只读进程环境变量
 *     SLACK_BOT_TOKEN，设置页无入口 → 改为「设置 → IM 渠道 → Slack」录入。
 *   - 2026-11-15：官方办公应用（MCP 出站）只需 Bot Token；原 schema 强制
 *     Signing Secret 导致「只用插件、不做入站」的用户无法保存凭据、插件无法安装。
 *     Signing Secret 改为可选（缺失时 Events API 入站验签 fail-closed）。
 *
 * 契约（[长期红线]）：
 *   1. slack 必须存在于 IM_CHANNELS（设置页与 API 的 schema 同源）
 *   2. botToken 必填、非空字符串
 *   3. signingSecret 可选；若提供必须非空（空串归一化为未提供）
 */
describe("Slack 渠道凭据", () => {
  it("slack 在 IM_CHANNELS 中（设置页有入口）", () => {
    expect(IM_CHANNELS).toContain("slack");
  });

  it("botToken 必填；signingSecret 可选（入站验签缺失时 fail-closed）", () => {
    // 仅 Bot Token：合法（官方办公应用 MCP 出站场景）
    expect(validateChannelCredentials("slack", { botToken: "xoxb-1234567890" }).ok).toBe(true);
    // Bot Token + 空串 Signing Secret：归一化为未提供，仍然合法
    expect(
      validateChannelCredentials("slack", { botToken: "xoxb-1234567890", signingSecret: "" }).ok,
    ).toBe(true);
    // Bot Token + Signing Secret：合法（Events API 入站场景）
    expect(
      validateChannelCredentials("slack", {
        botToken: "xoxb-1234567890",
        signingSecret: "s3cr3t",
      }).ok,
    ).toBe(true);
    // botToken 缺失或为空：拒绝
    expect(validateChannelCredentials("slack", {}).ok).toBe(false);
    expect(validateChannelCredentials("slack", { botToken: "" }).ok).toBe(false);
    expect(validateChannelCredentials("slack", { signingSecret: "s3cr3t" }).ok).toBe(false);
  });
});
