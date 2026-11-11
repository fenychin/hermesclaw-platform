import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchExternal: vi.fn(),
}));

vi.mock("@/lib/server/outbound-proxy", () => ({
  fetchExternal: mocks.fetchExternal,
}));

import {
  prepareDiscordCredentials,
  setDiscordInteractionsEndpoint,
  DiscordProvisionError,
  ORRIX_DISCORD_COMMANDS,
} from "../discord-provision";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function request(): Request {
  return new Request("https://os.acadai.cn/api/im/channels", {
    method: "POST",
    headers: {
      host: "os.acadai.cn",
      "x-forwarded-proto": "https",
    },
  });
}

describe("prepareDiscordCredentials", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("[长期红线] 1 个 Bot Token → 自动获取公钥/App ID + 注册 ORRIX 命令", async () => {
    mocks.fetchExternal
      .mockResolvedValueOnce(json({ id: "app-1", verify_key: "pk-1" }))
      .mockResolvedValueOnce(json([{ id: "cmd-1" }]));

    const result = await prepareDiscordCredentials(
      { botToken: " bot-token " },
      request(),
      "ws-1",
    );

    expect(result.botToken).toBe("bot-token");
    expect(result.publicKey).toBe("pk-1");
    expect(result.applicationId).toBe("app-1");
    expect(result.endpointSet).toBe(false);
    expect(result.commandCount).toBe(ORRIX_DISCORD_COMMANDS.length);
    expect(result.endpointUrl).toBe(
      "https://os.acadai.cn/api/openclaw/channels/webhook/discord?workspaceId=ws-1",
    );

    const calls = mocks.fetchExternal.mock.calls.map((c) => String(c[0]));
    expect(calls[0]).toContain("/applications/@me");
    expect(calls[1]).toContain("/applications/app-1/commands");
    expect(calls).toHaveLength(2);
  });

  it("[长期红线] Token 无效 → 快速失败不落库", async () => {
    mocks.fetchExternal.mockResolvedValueOnce(json({ message: "401: Unauthorized" }, 401));

    const pending = prepareDiscordCredentials({ botToken: "bad" }, request());
    await expect(pending).rejects.toBeInstanceOf(DiscordProvisionError);
    await expect(pending).rejects.toMatchObject({
      name: "DiscordProvisionError",
      reason: expect.stringContaining("401"),
    });
  });

  it("[长期红线] 命令注册失败（缺 applications.commands）→ 快速失败并给下一步", async () => {
    mocks.fetchExternal
      .mockResolvedValueOnce(json({ id: "app-1", verify_key: "pk-1" }))
      .mockResolvedValueOnce(new Response("Missing Access", { status: 403 }));

    await expect(
      prepareDiscordCredentials({ botToken: "tok" }, request()),
    ).rejects.toMatchObject({
      message: expect.stringContaining("斜杠命令注册失败"),
      nextStep: expect.stringContaining("applications.commands"),
    });
  });

  it("[长期红线] 落库后写 endpoint：成功返回 true", async () => {
    mocks.fetchExternal.mockResolvedValueOnce(
      json({ id: "app-1", interactions_endpoint_url: "https://os.acadai.cn/x" }),
    );

    await expect(
      setDiscordInteractionsEndpoint(
        "tok",
        "https://os.acadai.cn/api/openclaw/channels/webhook/discord?workspaceId=ws-1",
      ),
    ).resolves.toBe(true);
    const call = mocks.fetchExternal.mock.calls[0];
    expect(String(call[0])).toContain("/applications/@me");
    expect((call[1] as RequestInit).method).toBe("PATCH");
  });

  it("endpoint 自动写入失败不阻断保存（返回 false，UI 给手填地址）", async () => {
    mocks.fetchExternal.mockResolvedValueOnce(new Response("Method Not Allowed", { status: 405 }));

    await expect(
      setDiscordInteractionsEndpoint("tok", "https://os.acadai.cn/x"),
    ).resolves.toBe(false);
  });
});
