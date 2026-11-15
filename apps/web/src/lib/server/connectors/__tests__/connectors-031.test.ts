/**
 * UIRR #031 五连接器执行器单测（Gmail / Outlook / Slack / Notion / SendGrid）
 *
 * 锁定行为：
 *   - Gmail：profile 解析 / 401 刷新链（合并持久化）/ send MIME base64url 形态
 *   - Outlook：profile 解析 / send 202 成功（Graph 无 body）
 *   - Slack：#频道名自动解析 + chat.postMessage 形态 + ok:false 业务错误映射
 *   - Notion：search 结果标题宽容解析
 *   - SendGrid：verify scopes / send 202 + from 回退（env → 已验证发件人）
 */
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与 zoho-oauth-override.test.ts 同款 prisma 局部替换范式
const prisma = (await import("@/lib/prisma")).prisma as any;

const ISOLATED_ENVS: Array<[string, string]> = [
  ["SECRETS_ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef-32!"],
  ["GOOGLE_OAUTH_CLIENT_ID", ""],
  ["GOOGLE_OAUTH_CLIENT_SECRET", ""],
  ["MS_AUTH_CLIENT_ID", ""],
  ["MS_AUTH_CLIENT_SECRET", ""],
  ["SENDGRID_API_KEY", ""],
  ["SENDGRID_FROM_EMAIL", ""],
  ["SENDGRID_BASE_URL", ""],
  ["WHATSAPP_ACCESS_TOKEN", ""],
];

beforeAll(() => {
  for (const [k, v] of ISOLATED_ENVS) vi.stubEnv(k, v);
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const [k, v] of ISOLATED_ENVS) vi.stubEnv(k, v);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function patchPrisma() {
  const originals = {
    findUnique: prisma.connectorSetup.findUnique,
    updateMany: prisma.connectorSetup.updateMany,
    receiptCreate: prisma.actionReceipt.create,
  };
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const receiptCreate = vi.fn(async () => ({}));
  prisma.connectorSetup.updateMany = updateMany;
  prisma.actionReceipt.create = receiptCreate;
  return {
    updateMany,
    receiptCreate,
    restore() {
      prisma.connectorSetup.findUnique = originals.findUnique;
      prisma.connectorSetup.updateMany = originals.updateMany;
      prisma.actionReceipt.create = originals.receiptCreate;
    },
  };
}

async function makeCreds(extra: Record<string, string> = {}) {
  return JSON.stringify({ accessToken: await encryptCredential("at-old"), ...extra });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

// ============================================================
// Gmail
// ============================================================

describe("gmail-connector", () => {
  it("[长期红线] profile 解析（emailAddress）+ 成功回执", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({ emailAddress: "me@gmail.com", messagesTotal: 120, historyId: "h1" }),
        ),
      );
      const { getGmailProfile } = await import("../gmail-connector");
      const result = await getGmailProfile({ workspaceId: "ws1", connectorId: "conn1" });
      expect(result.emailAddress).toBe("me@gmail.com");
      expect(patched.receiptCreate.mock.calls[0][0].data.outcome).toBe("success");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 401 → Google refresh → 合并持久化 → 重试成功", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({
          refreshToken: await encryptCredential("rt-g"),
          GOOGLE_OAUTH_CLIENT_ID: await encryptCredential("g-client"),
          GOOGLE_OAUTH_CLIENT_SECRET: await encryptCredential("g-secret"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/users/me/profile")) {
          const auth = String(new Headers(init?.headers).get("Authorization"));
          if (auth.includes("at-old")) return new Response("expired", { status: 401 });
          return jsonResponse({ emailAddress: "me@gmail.com" });
        }
        if (url === "https://oauth2.googleapis.com/token") {
          const body = String(init?.body);
          expect(body).toContain("grant_type=refresh_token");
          expect(body).toContain(`client_id=${encodeURIComponent("g-client")}`);
          return jsonResponse({ access_token: "at-new-g", refresh_token: "rt-g-2" });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { getGmailProfile } = await import("../gmail-connector");
      await getGmailProfile({ workspaceId: "ws1", connectorId: "conn1" });
      const written = JSON.parse(
        patched.updateMany.mock.calls[0][0].data.encryptedCredentials as string,
      ) as Record<string, string>;
      expect(await decryptCredential(written.accessToken)).toBe("at-new-g");
      expect(written.GOOGLE_OAUTH_CLIENT_ID).toBeTruthy();
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] send MIME base64url 形态（From/To/Subject/HTML）+ 隐私口径", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds(),
      });
      const fetchMock = vi.fn(async (url: string) => {
        if (url.includes("/users/me/profile")) return jsonResponse({ emailAddress: "me@gmail.com" });
        if (url.includes("/users/me/messages/send")) return jsonResponse({ id: "msg-1" });
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { sendGmailMessage } = await import("../gmail-connector");
      const result = await sendGmailMessage({
        workspaceId: "ws1",
        connectorId: "conn1",
        to: [{ address: "buyer@x.com" }],
        subject: "报价",
        bodyHtml: "<p>hello</p>",
      });
      expect(result.fromAddress).toBe("me@gmail.com");
      expect(result.messageId).toBe("msg-1");
      const sentBody = JSON.parse(
        String((fetchMock.mock.calls[1]![1] as RequestInit).body),
      ) as { raw: string };
      const mime = Buffer.from(sentBody.raw, "base64url").toString("utf-8");
      expect(mime).toContain("From: me@gmail.com");
      expect(mime).toContain("To: buyer@x.com");
      expect(mime).toContain("Subject: 报价");
      expect(mime).toContain("<p>hello</p>");
      const receiptStr = JSON.stringify(patched.receiptCreate.mock.calls.at(-1)![0].data.response);
      expect(receiptStr).not.toContain("hello");
      expect(receiptStr).not.toContain("buyer@x.com");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] MIME 头注入净化（CRLF 收件人/主题 → 剥除，Bcc 注入不可能）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      const sanitizing = vi.fn(async (url: string) => {
        if (url.includes("/users/me/profile")) return jsonResponse({ emailAddress: "me@gmail.com" });
        if (url.includes("/users/me/messages/send")) return jsonResponse({ id: "msg-2" });
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", sanitizing);
      const { sendGmailMessage } = await import("../gmail-connector");
      await sendGmailMessage({
        workspaceId: "ws1",
        connectorId: "conn1",
        to: [{ address: "buyer@x.com\r\nBcc: victim@y.com" }],
        subject: "报价\r\nBcc: victim@y.com",
        bodyHtml: "<p>x</p>",
      });
      const raw2 = JSON.parse(
        String((sanitizing.mock.calls.at(-1)![1] as RequestInit).body),
      ) as { raw: string };
      const mime2 = Buffer.from(raw2.raw, "base64url").toString("utf-8");
      // CRLF 已剥除为空格：注入头不可能成立
      expect(mime2).not.toContain("\r\nBcc:");
      expect(mime2).not.toContain("\nBcc:");
      expect(mime2).toContain("Subject: 报价 Bcc: victim@y.com");
    } finally {
      patched.restore();
    }
  });
});

// ============================================================
// Outlook
// ============================================================

describe("outlook-connector", () => {
  it("[长期红线] profile 解析（mail/userPrincipalName 回退）+ send 202 成功", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      const fetchMock = vi.fn(async (url: string) => {
        if (url.includes("/me?$select=")) {
          return jsonResponse({ displayName: "张三", userPrincipalName: "me@corp.com" });
        }
        if (url.includes("/me/sendMail")) return new Response(null, { status: 202 });
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { getOutlookProfile, sendOutlookMessage } = await import("../outlook-connector");
      const profile = await getOutlookProfile({ workspaceId: "ws1", connectorId: "conn1" });
      expect(profile.email).toBe("me@corp.com");
      const send = await sendOutlookMessage({
        workspaceId: "ws1",
        connectorId: "conn1",
        to: [{ address: "buyer@x.com" }],
        subject: "s",
        bodyHtml: "<p>b</p>",
      });
      expect(send.receiptId).toMatch(/^rcpt-outlook-/);
      const payload = JSON.parse(
        String((fetchMock.mock.calls[1]![1] as RequestInit).body),
      ) as { message: { toRecipients: Array<{ emailAddress: { address: string } }>; body: { contentType: string } } };
      expect(payload.message.toRecipients[0].emailAddress.address).toBe("buyer@x.com");
      expect(payload.message.body.contentType).toBe("HTML");
    } finally {
      patched.restore();
    }
  });
});

// ============================================================
// Slack
// ============================================================

describe("slack-connector", () => {
  it("[长期红线] verify（auth.test + conversations.list）+ send #频道名自动解析", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          accessToken: await encryptCredential("xoxb-token"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        expect(String(new Headers(init?.headers).get("Authorization"))).toBe("Bearer xoxb-token");
        if (url.includes("/auth.test")) return jsonResponse({ ok: true, team: "Orrix", user: "bot" });
        if (url.includes("/conversations.list")) {
          return jsonResponse({ ok: true, channels: [{ id: "C0GENERAL", name: "general" }] });
        }
        if (url.includes("/chat.postMessage")) {
          const body = JSON.parse(String(init?.body)) as { channel: string; text: string };
          expect(body.channel).toBe("C0GENERAL");
          expect(body.text).toBe("hi");
          return jsonResponse({ ok: true, ts: "1700000000.000100" });
        }
        return jsonResponse({ ok: false, error: "channel_not_found" });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { verifySlackConnection, sendSlackMessage } = await import("../slack-connector");
      const v = await verifySlackConnection({ workspaceId: "ws1", connectorId: "conn1" });
      expect(v.team).toBe("Orrix");
      expect(v.channels[0]!.name).toBe("general");
      const s = await sendSlackMessage({
        workspaceId: "ws1",
        connectorId: "conn1",
        channel: "#general",
        text: "hi",
      });
      expect(s.channel).toBe("C0GENERAL");
      expect(s.messageId).toBe("1700000000.000100");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] ok:false 业务错误 → 可读映射（channel_not_found）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          accessToken: await encryptCredential("xoxb-token"),
        }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse({ ok: false, error: "channel_not_found" })),
      );
      const { sendSlackMessage } = await import("../slack-connector");
      await expect(
        sendSlackMessage({ workspaceId: "ws1", connectorId: "conn1", channel: "C000", text: "x" }),
      ).rejects.toThrow(/频道不存在/);
      expect(patched.receiptCreate.mock.calls[0][0].data.outcome).toBe("failure");
    } finally {
      patched.restore();
    }
  });
});

// ============================================================
// Notion
// ============================================================

describe("notion-connector", () => {
  it("[长期红线] search 标题宽容解析（properties.title / Notion-Version 头）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          accessToken: await encryptCredential("ntoken"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "https://api.notion.com/v1/search") {
          const headers = new Headers(init?.headers);
          expect(headers.get("Notion-Version")).toBe("2022-06-28");
          return jsonResponse({
            results: [
              {
                id: "page-1",
                object: "page",
                properties: { Name: { type: "title", title: [{ plain_text: "报价单" }] } },
              },
              { id: "page-2", object: "database" },
            ],
          });
        }
        return jsonResponse({ code: "not_found" }, 404);
      });
      vi.stubGlobal("fetch", fetchMock);
      const { searchNotion } = await import("../notion-connector");
      const result = await searchNotion({
        workspaceId: "ws1",
        connectorId: "conn1",
        query: "报价",
      });
      expect(result.resultCount).toBe(2);
      expect(result.pages[0]!.title).toBe("报价单");
    } finally {
      patched.restore();
    }
  });
});

// ============================================================
// SendGrid
// ============================================================

describe("sendgrid-connector", () => {
  it("[长期红线] verify scopes + send 202（from 回退 SENDGRID_FROM_EMAIL）", async () => {
    const patched = patchPrisma();
    vi.stubEnv("SENDGRID_FROM_EMAIL", "sender@corp.com");
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          SENDGRID_API_KEY: await encryptCredential("SG.key"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        expect(String(new Headers(init?.headers).get("Authorization"))).toBe("Bearer SG.key");
        if (url.includes("/v3/scopes")) return jsonResponse({ scopes: ["mail.send"] });
        if (url.includes("/v3/mail/send")) return new Response(null, { status: 202 });
        return jsonResponse({ errors: [{ message: "nf" }] }, 404);
      });
      vi.stubGlobal("fetch", fetchMock);
      const { verifySendGridConnection, sendSendGridMessage } = await import("../sendgrid-connector");
      const v = await verifySendGridConnection({ workspaceId: "ws1", connectorId: "conn1" });
      expect(v.scopes).toEqual(["mail.send"]);
      const s = await sendSendGridMessage({
        workspaceId: "ws1",
        connectorId: "conn1",
        to: [{ address: "buyer@x.com" }],
        subject: "s",
        bodyHtml: "<p>b</p>",
      });
      expect(s.fromAddress).toBe("sender@corp.com");
      const sendCall = fetchMock.mock.calls.find(([u]) => String(u).includes("/v3/mail/send"))!;
      const payload = JSON.parse(String((sendCall[1] as RequestInit).body)) as {
        from: { email: string };
        content: Array<{ type: string }>;
      };
      expect(payload.from.email).toBe("sender@corp.com");
      expect(payload.content[0]!.type).toBe("text/html");
    } finally {
      patched.restore();
    }
  });

  it("缺 API Key → 可读错误（SG. 前缀指引）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => null;
      const { verifySendGridConnection } = await import("../sendgrid-connector");
      await expect(
        verifySendGridConnection({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/SG\. 开头/);
    } finally {
      patched.restore();
    }
  });
});
