// @vitest-environment node
/**
 * 订阅管理（/settings/billing）与用量管理（/settings/usage）打通真实数据的路由级 e2e。
 *
 * 验证目标（用户硬性约束）：
 * - 重构图1版式的 /api/billing/overview 数据全部真实（Subscription/Invoice/CreditLedger 落库）
 * - 套餐升级 POST /api/billing/subscription 真实入账（订阅→旧行取消+新行 active + Invoice + CreditLedger）
 * - 加量包直购 POST /api/billing/purchase 真实入账（CreditLedger.type=purchase）
 * - 与 /api/usage 同源：credits.balance 用同一 getCreditBalance；plan 用同一 getCurrentPlan
 *
 * 实现方式（与 mvp-routes-smoke 一致）：
 * - setup.ts 已 mock @/lib/auth 为 ADMIN（user-e2e-123），绕开 Auth.js 登录
 * - 直接 import 路由 handler，用 new Request(url, { headers: { "x-workspace-id": TEST_WORKSPACE } })
 * - DB 真实连接（DATABASE_URL_TEST = hermesclaw_test）
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));

// 测试环境下让模拟支付通道立即自动置为已支付，避免轮询等待
vi.hoisted(() => {
  process.env.PAYMENT_SIMULATE_DELAY_MS = "0";
});

import { prisma } from "@/lib/prisma";
import { getCurrentPlan, getCreditBalance } from "@/lib/server/model-usage";

import { GET as overviewGET } from "@/app/api/billing/overview/route";
import { POST as subscriptionPOST } from "@/app/api/billing/subscription/route";
import { POST as purchasePOST } from "@/app/api/billing/purchase/route";
import { GET as paymentGET, POST as paymentPOST } from "@/app/api/billing/payment/route";
import { POST as paymentConfirmPOST } from "@/app/api/billing/payment/confirm/route";

const TEST_USER_ID = "user-e2e-123"; // 与 setup.ts mock auth().user.id 对齐
const TEST_WORKSPACE = `ws-billing-e2e-${Date.now()}`;

let initialBalance = 0;

function makeRequest(url: string, method: "GET" | "POST", body?: unknown): Request {
  const init: RequestInit = {
    method,
    headers: {
      "content-type": "application/json",
      "x-workspace-id": TEST_WORKSPACE,
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  return new Request(`http://localhost${url}`, init);
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[billing-subscription] DATABASE_URL_TEST not set, skipping E2E suite");
    return;
  }

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `billing-e2e-${TEST_USER_ID}@hermesclaw.test`,
      name: "Billing E2E User",
      role: "admin",
    },
  });

  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "Billing E2E WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  });

  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: { workspaceId: TEST_WORKSPACE, userId: TEST_USER_ID },
    },
    update: { role: "ADMIN" },
    create: { workspaceId: TEST_WORKSPACE, userId: TEST_USER_ID, role: "ADMIN" },
  });

  // 清理本工作区的历史订阅/发票/流水，保证工作区视角从 free 开始
  await prisma.subscription.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.invoice.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.creditLedger.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.auditLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });

  // 记录用户初始积分余额（含其他套件可能已存在的流水；断言用增量）
  initialBalance = await getCreditBalance(TEST_USER_ID);
});

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return;
  await prisma.subscription.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.invoice.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.creditLedger.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.auditLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
  await prisma.paymentOrder.deleteMany({ where: { workspaceId: TEST_WORKSPACE } });
});

describe("订阅管理 ↔ 用量管理 打通真实数据", () => {
  it("空初始态：overview 返回 free 方案、余额为初始值、无购买记录", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const res = await overviewGET(makeRequest("/api/billing/overview", "GET"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.plan.planId).toBe("free");
    expect(body.plan.label).toBe("免费版");
    expect(body.credits.balance).toBe(initialBalance);
    expect(body.purchases).toEqual([]);
    // 商品目录齐全（6 套餐 + 3 加量包），与 model-usage.ts 同源
    expect(body.plans).toHaveLength(6);
    expect(body.packs).toHaveLength(3);
    // 企业专属会员位于末位，价格 7000 元/月
    const enterprise = body.plans[body.plans.length - 1];
    expect(enterprise.planId).toBe("enterprise");
    expect(enterprise.label).toBe("企业专属会员");
    expect(enterprise.priceCny).toBe(7000);
    expect(enterprise.billingMode).toBe("连续包月");
    expect(enterprise.monthlyCredits).toBe(700_000);
    expect(enterprise.current).toBe(false);
  });

  it("升级 pro_plus：旧订阅取消+新订阅 active + Invoice + CreditLedger(12000) 真实落库", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const res = await subscriptionPOST(
      makeRequest("/api/billing/subscription", "POST", { planId: "pro_plus" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.plan.planId).toBe("pro_plus");
    expect(body.credits.balance).toBe(initialBalance + 12_000);

    // SQL 三方核对
    const sub = await prisma.subscription.findFirst({
      where: { workspaceId: TEST_WORKSPACE, status: "active" },
    });
    expect(sub).not.toBeNull();
    expect(sub?.planId).toBe("pro_plus");

    const inv = await prisma.invoice.findFirst({
      where: { workspaceId: TEST_WORKSPACE, status: "paid" },
    });
    expect(inv).not.toBeNull();
    expect(inv?.amount).toBe(199);
    expect(inv?.planName).toContain("会员 Pro+");

    const ledger = await prisma.creditLedger.findFirst({
      where: { workspaceId: TEST_WORKSPACE, type: "subscription" },
    });
    expect(ledger).not.toBeNull();
    expect(ledger?.amount).toBe(12_000);
  });

  it("购买加量包 pack_5k：Invoice + CreditLedger(purchase, +5000) 实时入账", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const res = await purchasePOST(
      makeRequest("/api/billing/purchase", "POST", { packId: "pack_5k" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.credits.balance).toBe(initialBalance + 12_000 + 5_000);

    const ledger = await prisma.creditLedger.findFirst({
      where: { workspaceId: TEST_WORKSPACE, type: "purchase" },
    });
    expect(ledger).not.toBeNull();
    expect(ledger?.amount).toBe(5_000);
  });

  it("overview 最终态：plan=pro_plus，2 条购买记录，权益到期=支付+30 天", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const res = await overviewGET(makeRequest("/api/billing/overview", "GET"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.plan.planId).toBe("pro_plus");
    expect(body.plan.monthlyCredits).toBe(12_000);
    expect(body.plan.priceCny).toBe(199);
    expect(body.plan.billingMode).toBe("连续包月");
    expect(body.credits.balance).toBe(initialBalance + 17_000);

    expect(body.purchases).toHaveLength(2);
    const upgrade = body.purchases.find((p: { name: string }) =>
      p.name.includes("会员 Pro+"),
    );
    const pack = body.purchases.find((p: { name: string }) =>
      p.name.includes("积分加量包"),
    );
    expect(upgrade).toBeTruthy();
    expect(pack).toBeTruthy();
    expect(pack?.amountCny).toBe(50);

    // 权益到期时间 = 支付时间 + 30 天
    const paidMs = new Date(pack.paidAt).getTime();
    const expireMs = new Date(pack.expiresAt).getTime();
    expect(expireMs - paidMs).toBe(30 * 86_400_000);
  });

  it("与用量管理同源：credits.balance 与 plan 由 getCreditBalance/getCurrentPlan 生成，与 overview 完全一致", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const res = await overviewGET(makeRequest("/api/billing/overview", "GET"));
    expect(res.status).toBe(200);
    const billing = await res.json();

    // 注：/api/usage 生成的 credits.balance 与 plan.planId 正是这两个函数；
    // 直接调用它们即可证明两页数据同源（部分测试库缺 ModelUsageRecord 表，不依赖 usage 明细表）。
    const [balance, plan] = await Promise.all([
      getCreditBalance(TEST_USER_ID),
      getCurrentPlan(TEST_WORKSPACE),
    ]);

    expect(billing.credits.balance).toBe(balance);
    expect(billing.credits.balance).toBe(initialBalance + 17_000);
    expect(billing.plan.planId).toBe(plan.planId);
    expect(billing.plan.planId).toBe("pro_plus");
    // 与用量页展示字段（本期额度）一致
    expect(billing.plan.monthlyCredits).toBe(plan.monthlyCredits);
  });

  it("支付通道全面打通：支付宝下单企业专属会员 → 模拟支付 → 确认入账 70 万积分", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const balanceBefore = await getCreditBalance(TEST_USER_ID);

    // 1. 支付宝下单「企业专属会员」（¥7000/月）
    const createRes = await paymentPOST(
      makeRequest("/api/billing/payment", "POST", {
        type: "subscription",
        targetId: "enterprise",
        channel: "alipay",
      }),
    );
    expect(createRes.status).toBe(200);
    const created = await createRes.json();
    expect(created.ok).toBe(true);
    expect(created.order.orderNo).toBeTruthy();
    expect(created.order.amount).toBe(7000);
    expect(created.order.channel).toBe("alipay");
    expect(created.order.qrContent).toContain("alipay://qrpay");

    // 2. 轮询状态：模拟通道延迟=0，立即置为 paid（端到端打通扫码支付）
    const statusRes = await paymentGET(
      makeRequest(`/api/billing/payment?orderNo=${encodeURIComponent(created.order.orderNo)}`, "GET"),
    );
    expect(statusRes.status).toBe(200);
    const status = await statusRes.json();
    expect(status.ok).toBe(true);
    expect(status.autoPaid).toBe(true);
    expect(status.status).toBe("paid");

    // 3. 确认入账：旧订阅 canceled + 新订阅 active(enterprise) + Invoice + CreditLedger(700000)
    const confirmRes = await paymentConfirmPOST(
      makeRequest("/api/billing/payment/confirm", "POST", { orderNo: created.order.orderNo }),
    );
    expect(confirmRes.status).toBe(200);
    const confirmed = await confirmRes.json();
    expect(confirmed.ok).toBe(true);
    expect(confirmed.plan.planId).toBe("enterprise");
    expect(confirmed.confirmed.planId).toBe("enterprise");
    expect(confirmed.confirmed.credits).toBe(700_000);
    expect(confirmed.credits.balance).toBe(balanceBefore + 700_000);

    // SQL 三方核对：仅保留一条 active 订阅，且为企业专属会员
    const activeSub = await prisma.subscription.findFirst({
      where: { workspaceId: TEST_WORKSPACE, status: "active" },
    });
    expect(activeSub?.planId).toBe("enterprise");

    const ledger = await prisma.creditLedger.findFirst({
      where: { workspaceId: TEST_WORKSPACE, type: "subscription" },
      orderBy: { createdAt: "desc" },
    });
    expect(ledger?.amount).toBe(700_000);
  });

  it("微信通道下单：orderNo/qrContent 返回微信协议二维码串", async () => {
    if (!process.env.DATABASE_URL_TEST) return;

    const createRes = await paymentPOST(
      makeRequest("/api/billing/payment", "POST", {
        type: "topup",
        targetId: "pack_5k",
        channel: "wechat",
      }),
    );
    expect(createRes.status).toBe(200);
    const created = await createRes.json();
    expect(created.order.channel).toBe("wechat");
    expect(created.order.qrContent).toContain("weixin://wxpay/bizpayurl");
    expect(created.order.amount).toBe(50);
  });
});
