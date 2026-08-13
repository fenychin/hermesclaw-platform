/**
 * E2E 浏览器端验证：实际点击眼睛/复制按钮，验证 TokenRow 行为
 *
 * - 登录 admin → 进入 "maimao" campaign 详情页
 * - 找到新 token (tok-test-...) 行 → 点眼睛 → 验证 URL inline 展示
 * - 找到老 token (474917653@qq.com) 行 → 点眼睛 → 验证友好 410 提示
 * - 点复制 → 验证 clipboard 内容（用 evaluate 读 navigator.clipboard）
 *
 * 运行：node apps/web/scripts/e2e-browser-verify.mjs
 */
import { chromium } from "../../../node_modules/.pnpm/node_modules/playwright-core/index.mjs";

const BASE = "http://localhost:3000";
const ADMIN = { email: "admin@hermesclaw.ai", password: "admin123456" };
// 47 进行中 campaign ID（截图里看到的 474917653@qq.com 所在）
const CAMPAIGN_47 = "cmri42nhz0029f8v0itoug01s";
// maimao campaign（包含新 token）
const CAMPAIGN_MAIMAO = "cmrgn8pph000ejsv0tqtx291y";

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  // 1) 登录
  await page.goto(`${BASE}/login`);
  await page.fill('input[type="email"], input[name="email"]', ADMIN.email);
  await page.fill('input[type="password"], input[name="password"]', ADMIN.password);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/(workspace|dashboard|invite-campaigns|home|$)/, { timeout: 10000 }).catch(() => {});

  // 2) 进入 maimao 详情页（包含新 token）
  await page.goto(`${BASE}/invite-campaigns/${CAMPAIGN_MAIMAO}`);
  await page.waitForSelector("text=/邀请凭证/", { timeout: 30000 });

  // 3) 找新 token 那一行（tok-test- 前缀）
  const newTokenRow = page.locator(`text=/^smoke-test-.*@example\\.com$/`);
  const newTokenExists = (await newTokenRow.count()) > 0;
  console.log(`[A] maimao new token row found: ${newTokenExists}`);

  if (newTokenExists) {
    // 点同一行的「眼睛」按钮
    const row = newTokenRow.first().locator("..");
    const eyeBtn = row.locator("button[title*='查看完整链接'], button[title*='收起链接']");
    await eyeBtn.first().click();
    await page.waitForTimeout(2000); // 等待 fetch

    // 验证 url code 块出现
    const urlCode = page.locator(`code[data-testid^="token-url-"]`);
    const urlCount = await urlCode.count();
    console.log(`[A-1] URL inline code blocks after click: ${urlCount}`);
    if (urlCount > 0) {
      const urlText = await urlCode.first().textContent();
      console.log(`[A-1] First URL: ${urlText?.slice(0, 100)}...`);
    }
  }

  // 4) 复制按钮测试 — 模拟：override navigator.clipboard 截获 writeText
  await page.evaluate(() => {
    window.__copiedText = null;
    if (!navigator.clipboard) {
      window.__clipboardAvailable = false;
    } else {
      window.__clipboardAvailable = true;
      const original = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async (text) => {
        window.__copiedText = text;
        return original(text).catch(() => {});
      };
    }
  });

  if (newTokenExists) {
    const row = newTokenRow.first().locator("..");
    const copyBtn = row.locator("button[title*='复制链接'], button[title*='已写入剪贴板']");
    await copyBtn.first().click();
    await page.waitForTimeout(2000);
    const copied = await page.evaluate(() => window.__copiedText);
    console.log(`[A-2] Clipboard writeText captured: ${copied?.slice(0, 80) || "NULL"}`);
  }

  // 5) 进入 47 详情页（老 token）
  await page.goto(`${BASE}/invite-campaigns/${CAMPAIGN_47}`);
  await page.waitForSelector("text=/邀请凭证/", { timeout: 30000 });

  // 找 474917653@qq.com 那一行
  const legacyRow = page.locator(`text=/^474917653@qq\\.com$/`);
  const legacyCount = await legacyRow.count();
  console.log(`[B] 47 campaign legacy token rows: ${legacyCount}`);
  if (legacyCount > 0) {
    const row = legacyRow.first().locator("..");
    const eyeBtn = row.locator("button[title*='查看完整链接'], button[title*='已失效']");
    const isDisabled = await eyeBtn.first().isDisabled();
    console.log(`[B-1] legacy row eye button disabled: ${isDisabled}`);

    // 实际点眼睛，看是否触发 410 友好提示
    if (!isDisabled) {
      await eyeBtn.first().click();
      await page.waitForTimeout(2500);
      const errorBox = page.locator("text=/创建时未启用链接加密存储/");
      const errorCount = await errorBox.count();
      console.log(`[B-2] legacy 410 friendly error shown: ${errorCount > 0}`);
      if (errorCount > 0) {
        const errorText = await errorBox.first().textContent();
        console.log(`[B-2] error text: ${errorText?.slice(0, 100)}`);
      }
      // 验证 url code 块没有出现
      const urlCodeLegacy = page.locator(`code[data-testid^="token-url-"]`);
      console.log(`[B-3] legacy URL code blocks (should be 0): ${await urlCodeLegacy.count()}`);
    }
  }

  await ctx.close();
  console.log("\n=== E2E browser verify done ===");
} catch (e) {
  console.error("ERR", e.message, e.stack);
  process.exitCode = 1;
} finally {
  await browser.close();
}
