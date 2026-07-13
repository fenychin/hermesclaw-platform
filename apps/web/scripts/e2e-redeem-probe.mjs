import { chromium } from "../../../node_modules/.pnpm/node_modules/playwright-core/index.mjs";

const BASE = "http://localhost:3000";
const ADMIN = { email: "admin@hermesclaw.ai", password: "admin123456" };
// 47 campaign 老 token (rawToken = sha256(input) 不可逆，用一个伪造但 >=20 字符的 token)
const FAKE_TOKEN = "x".repeat(25);

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  // 抓所有 console + network
  page.on("console", (msg) => console.log(`[browser ${msg.type()}]`, msg.text()));
  page.on("requestfailed", (req) =>
    console.log(`[req failed] ${req.method()} ${req.url()} :: ${req.failure()?.errorText}`),
  );
  page.on("response", async (res) => {
    if (res.url().includes("/api/governance/invite-tokens/redeem")) {
      console.log(`[redeem response] ${res.status()} ${res.url()}`);
      try {
        const body = await res.text();
        console.log(`[redeem body]`, body.slice(0, 500));
      } catch (_) {}
    }
  });

  // 1) 登录
  await page.goto(`${BASE}/login`);
  await page.fill('input[type="email"], input[name="email"]', ADMIN.email);
  await page.fill('input[type="password"], input[name="password"]', ADMIN.password);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/(workspace|dashboard|invite-campaigns|home|$)/, { timeout: 10000 }).catch(() => {});

  // 2) 访问 redeem 页面（带假 token，应触发 INVALID_INPUT / 400）
  console.log("\n--- 访问 /invite/redeem?token=xxxxx ---");
  await page.goto(`${BASE}/invite/redeem?token=${FAKE_TOKEN}`);
  await page.waitForTimeout(8000);

  // 3) 检查页面状态
  const stillLoading = await page.locator("text=正在兑换邀约").count();
  const hasError = await page.locator("text=/(错误|失败|无效|无效或已过期|验证)/").count();
  const pageBody = await page.content();
  const hasErrorJson = pageBody.includes("INVALID_INPUT") || pageBody.includes("EMAIL_NOT_VERIFIED");
  console.log(`\n[after 8s] stillLoading=${stillLoading}, hasErrorText=${hasError}, hasErrorJson=${hasErrorJson}`);

  // 截图
  await page.screenshot({ path: "redeem-state.png" });
  console.log("Screenshot saved to redeem-state.png");

  await ctx.close();
} catch (e) {
  console.error("ERR", e.message, e.stack);
} finally {
  await browser.close();
}
