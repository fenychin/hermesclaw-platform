/**
 * 验证飞书 webhook 验签逻辑（走 DB 真实凭据）
 *
 * 目的：用户在设置页「IM 渠道」已接入飞书（ImChannelAccount 加密落库），
 * 本脚本解密 DB 中的 verificationToken（不出现在输出），对真实 webhook 端点
 * 发起正/负向请求，验证验签确实命中 DB 凭据而非回退测试头。
 *
 * 用例：
 *   a. url_verification + 正确 token → 200 + challenge 原样回显（正向验签）
 *   b. url_verification + 错误 token → 401（验签拒绝）
 *   c. 普通消息事件 缺 x-lark 头 → 401（普通事件验签）
 *   d. 普通消息事件 带 x-lark 头 → 200 + routed（验签通过 + 解析入队）
 *
 * 运行（在 apps/web 下）：
 *   npx tsx scripts/verify-feishu-ingress.ts
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PrismaClient } from "../src/generated/prisma-v3/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";

// ────────────────────────── 环境加载（.env + .env.local，后者优先） ──────────────────────────
function loadEnvFile(p: string) {
  if (!fs.existsSync(p)) return;
  for (const raw of fs.readFileSync(p, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m) {
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!process.env[m[1]]) process.env[m[1]] = v;
    }
  }
}
loadEnvFile(path.resolve(process.cwd(), ".env"));
loadEnvFile(path.resolve(process.cwd(), ".env.local"));

const prisma = new PrismaClient({
  adapter: new PrismaPg(
    new Pool({ connectionString: String(process.env.DATABASE_URL ?? ""), max: 2 }).on("error", () => {}),
  ),
  log: ["error"],
});
const BASE = process.env.VERIFY_BASE ?? "http://localhost:3000";

/** AES-256-GCM 解密（与 apps/web/src/lib/server/crypto.ts 一致） */
function decrypt(enc: string): string {
  const key = Buffer.from(String(process.env.SECRETS_ENCRYPTION_KEY), "utf-8").subarray(0, 32);
  const [ivHex, authHex, data] = enc.split(".");
  const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  d.setAuthTag(Buffer.from(authHex, "hex"));
  let out = d.update(data, "hex", "utf8");
  out += d.final("utf8");
  return out;
}

let pass = 0;
let fail = 0;
function assert(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` —— ${detail}` : ""}`);
  ok ? pass++ : fail++;
}

async function post(body: unknown, extraHeaders: Record<string, string> = {}) {
  const res = await fetch(`${BASE}/api/openclaw/channels/webhook/feishu`, {
    method: "POST",
    headers: { "content-type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch { /* 非 JSON */ }
  return { status: res.status, json: json as Record<string, any> | null };
}

async function main() {
  console.log(`目标: ${BASE}/api/openclaw/channels/webhook/feishu`);
  const accounts = await prisma.imChannelAccount.findMany({ where: { channel: "feishu" } });
  if (accounts.length === 0) {
    console.log("❌ DB 中无飞书渠道账号，无法走真实凭据");
    process.exitCode = 1;
    return;
  }
  const account = accounts.find((a) => a.enabled) ?? accounts[0];
  const creds = JSON.parse(decrypt(account.encryptedCredentials)) as Record<string, string>;
  const verifyToken: string = creds.verificationToken ?? "";
  console.log(`使用 DB 账号: id=${account.id.slice(0, 8)}… enabled=${account.enabled}（token 不打印）\n`);
  if (!verifyToken) {
    console.log("❌ 解出的 verificationToken 为空");
    process.exitCode = 1;
    return;
  }

  // a. 正确 token
  const challenge = `verify_ch_${Date.now()}`;
  const a = await post({ type: "url_verification", challenge, token: verifyToken });
  assert("正确 verificationToken → 200 + challenge 回显", a.status === 200 && a.json?.challenge === challenge,
    `status=${a.status} challenge=${a.json?.challenge ?? "无"}`);

  // b. 错误 token
  const b = await post({ type: "url_verification", challenge, token: "wrong-token" });
  assert("错误 verificationToken → 401", b.status === 401, `status=${b.status}`);

  // c. 普通事件缺 x-lark 头
  const event = {
    schema: "2.0",
    header: { event_type: "im.message.receive_v1", app_id: creds.appId ?? "cli_verify" },
    event: {
      sender: { sender_id: { open_id: `ou_verify_${Date.now() % 1e6}` } },
      message: {
        chat_id: `oc_verify_${Date.now() % 1e6}`,
        message_id: `om_verify_nohead_${Date.now()}`,
        message_type: "text",
        content: JSON.stringify({ text: "/help" }),
      },
    },
  };
  const c = await post(event);
  assert("普通事件 缺 x-lark 头 → 401", c.status === 401, `status=${c.status}`);

  // d. 普通事件带头（验签通过 → 解析入队）
  const withHead = await post(event, {
    "x-lark-request-timestamp": String(Math.floor(Date.now() / 1000)),
    "x-lark-request-nonce": `n${Date.now() % 1e6}`,
  });
  const routed = withHead.json?.data?.routed;
  assert("普通事件 带头 → 200 + 解析", withHead.status === 200 && !!withHead.json?.data?.inboundId,
    `status=${withHead.status} routed=${routed ?? "无"} inboundId=${withHead.json?.data?.inboundId ?? "无"}`);

  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error("❌ 脚本异常:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());