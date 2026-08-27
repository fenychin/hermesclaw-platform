/**
 * 支付网关（微信 / 支付宝）——「网关缝 + 模拟通道」
 *
 * 设计目标：真实打通「微信 / 支付宝」支付流程（下单 → 扫码 → 轮询 → 确认入账），
 * 同时为后续接入真实 SDK 预留无缝替换点。
 *
 * 分层说明：
 * 1. PaymentGateway 接口：定义与第三方收银台的交互缝（createPrepay / shouldAutoPay）。
 *    接入微信支付 SDK、支付宝 SDK 时，只需新增对应实现并替换 getGateway 返回值。
 * 2. simulatedGateway：开发 / 测试默认实现，返回伪二维码内容；查询时按
 *    PAYMENT_SIMULATE_DELAY_MS 延迟自动置为已支付，从而端到端跑通全流程。
 * 3. 订单与前端代码不感知具体实现：前端拿 orderNo + qrContent 渲染二维码，
 *    轮询状态，确认后由 route 调用 fulfilPaymentOrder 完成入账。
 *
 * 订单表 PaymentOrder（见 prisma/schema.prisma）持久化每一笔收银台订单。
 */
import { prisma } from "@/lib/prisma"
import { BILLING_PERIOD_DAYS, PLAN_LABELS, PLAN_MONTHLY_CREDITS, PLAN_PRICES, TOPUP_PACKS } from "@/lib/server/model-usage"

export type PaymentChannel = "wechat" | "alipay"

export const CHANNEL_LABELS: Record<PaymentChannel, string> = {
  wechat: "微信支付",
  alipay: "支付宝",
}

/** 模拟通道自动置为已支付的延迟（毫秒），默认 4s，便于端到端验证 */
const SIMULATED_PAID_AFTER_MS =
  process.env.PAYMENT_SIMULATE_DELAY_MS !== undefined && process.env.PAYMENT_SIMULATE_DELAY_MS !== ""
    ? Number(process.env.PAYMENT_SIMULATE_DELAY_MS)
    : 4_000

/** 收银台订单状态 */
export type PaymentOrderStatus =
  | "pending"
  | "paid"
  | "failed"
  | "closed"
  | "refunded"

export interface PaymentOrderRecord {
  id: string
  orderNo: string
  userId: string
  workspaceId: string
  type: string
  targetId: string
  amount: number
  currency: string
  channel: string | null
  status: string
  qrCodeUrl: string | null
  transactionId: string | null
  paidAt: Date | null
  expiresAt: Date | null
  createdAt: Date
}

/** 预支付入参（前端下单时的最小字段） */
export interface GatewayPrepayInput {
  orderNo: string
  amount: number
  subject: string
  channel: PaymentChannel
}

/** 预支付返回（二维码内容 + 可选第三方流水号） */
export interface GatewayPrepayResult {
  qrContent: string
  transactionId?: string
}

/**
 * 支付网关接口 —— 真实 SDK 集成点。
 * 未来接入：WechatGateway（微信支付 V3 Native 下单 → code_url）、
 *           AlipayGateway（支付宝当面付 precreate → qr_code）。
 */
export interface PaymentGateway {
  /** 下单：生成收银台二维码内容（code_url / qr_code） */
  createPrepay(input: GatewayPrepayInput): Promise<GatewayPrepayResult> | GatewayPrepayResult
  /** 查询是否需要把 pending 订单置为 paid（模拟通道用；真实通道走回调/主动查询） */
  shouldAutoPay(order: PaymentOrderRecord): boolean
}

/**
 * 模拟通道实现：
 * - createPrepay 返回伪协议二维码串，前端用 qrcode-generator 渲染；
 * - shouldAutoPay 在订单创建超过延迟阈值后返回 true，路由据此置为 paid。
 */
class SimulatedGateway implements PaymentGateway {
  createPrepay(input: GatewayPrepayInput): GatewayPrepayResult {
    const scheme = input.channel === "wechat" ? "weixin://wxpay/bizpayurl" : "alipay://qrpay"
    const qrContent = `${scheme}?out_trade_no=${encodeURIComponent(input.orderNo)}&amount=${input.amount}&subject=${encodeURIComponent(input.subject)}`
    return {
      qrContent,
      transactionId: `SIM-${Date.now()}-${input.orderNo.slice(-8)}`,
    }
  }

  shouldAutoPay(order: PaymentOrderRecord): boolean {
    if (order.status !== "pending") return false
    const elapsed = Date.now() - order.createdAt.getTime()
    return elapsed >= SIMULATED_PAID_AFTER_MS
  }
}

/** 当前生效的网关（默认模拟；后续按 env 切换真实 SDK） */
function getGateway(_channel: PaymentChannel): PaymentGateway {
  return new SimulatedGateway()
}

/** 生成业务订单号：日期 + 随机后缀 */
export function generateOrderNo(): string {
  const d = new Date()
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase()
  return `HC${ymd}${rand}`
}

/** 计算订单金额与商品名（套餐 type=subscription / 加量包 type=topup） */
export function resolveOrderProduct(
  type: "subscription" | "topup",
  targetId: string,
): { amount: number; subject: string; credits: number; validityDays: number } {
  if (type === "subscription") {
    const plan = PLAN_PRICES[targetId]
    if (!plan) throw new Error(`未知套餐: ${targetId}`)
    const monthlyCredits = PLAN_MONTHLY_CREDITS[targetId] ?? 0
    return {
      amount: plan.cny,
      subject: `${PLAN_LABELS[targetId]} ${plan.billingMode}`.trim(),
      credits: monthlyCredits,
      validityDays: BILLING_PERIOD_DAYS,
    }
  }
  const pack = TOPUP_PACKS.find((p) => p.id === targetId)
  if (!pack) throw new Error(`未知加量包: ${targetId}`)
  return {
    amount: pack.priceCny,
    subject: `${pack.label}（+${pack.credits.toLocaleString("zh-CN")} 积分）`,
    credits: pack.credits,
    validityDays: pack.validityDays,
  }
}

export interface CreatePaymentOrderInput {
  type: "subscription" | "topup"
  targetId: string
  channel: PaymentChannel
  userId: string
  workspaceId: string
}

export interface CreatePaymentOrderResult {
  orderNo: string
  amount: number
  channel: PaymentChannel
  qrContent: string
  expiresAt: string
}

/**
 * 创建收银台订单：
 * 1. 落库 PaymentOrder（pending）；
 * 2. 调用网关预支付拿到二维码内容；
 * 3. 回填 qrCodeUrl 并返回。
 */
export async function createPaymentOrder(input: CreatePaymentOrderInput): Promise<CreatePaymentOrderResult> {
  const { type, targetId, channel, userId, workspaceId } = input
  const product = resolveOrderProduct(type, targetId)

  const orderNo = generateOrderNo()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 30 * 60 * 1000) // 30 分钟支付有效期

  const order = await prisma.paymentOrder.create({
    data: {
      orderNo,
      userId,
      workspaceId,
      type,
      targetId,
      amount: product.amount,
      currency: "cny",
      channel,
      status: "pending",
      expiresAt,
    },
  })

  const gateway = getGateway(channel)
  const prepay = await gateway.createPrepay({
    orderNo,
    amount: product.amount,
    subject: product.subject,
    channel,
  })

  await prisma.paymentOrder.update({
    where: { id: order.id },
    data: {
      qrCodeUrl: prepay.qrContent,
      ...(prepay.transactionId ? { transactionId: prepay.transactionId } : {}),
    },
  })

  return {
    orderNo,
    amount: product.amount,
    channel,
    qrContent: prepay.qrContent,
    expiresAt: expiresAt.toISOString(),
  }
}

/** 查询订单状态（pending → 模拟通道自动转 paid） */
export async function getPaymentOrderStatus(
  orderNo: string,
): Promise<{ order: PaymentOrderRecord; autoPaid: boolean }> {
  const order = await prisma.paymentOrder.findUnique({ where: { orderNo } })
  if (!order) throw new Error(`订单不存在: ${orderNo}`)

  let autoPaid = false
  if (order.channel) {
    const gateway = getGateway(order.channel as PaymentChannel)
    if (gateway.shouldAutoPay(order as unknown as PaymentOrderRecord)) {
      await prisma.paymentOrder.update({
        where: { id: order.id },
        data: { status: "paid", paidAt: new Date() },
      })
      autoPaid = true
    }
  }

  const updated = await prisma.paymentOrder.findUnique({ where: { id: order.id } })
  if (!updated) throw new Error(`订单不存在: ${orderNo}`)
  return { order: updated as unknown as PaymentOrderRecord, autoPaid }
}

/**
 * 支付确认后入账（事务）：
 * - subscription：旧 active 订阅置 canceled，新订阅 active + Invoice(paid) + CreditLedger(subscription)
 * - topup：Invoice(paid) + CreditLedger(purchase)
 * 与 /api/billing/subscription、/api/billing/purchase 同源，保证"本期额度 / 总可用积分"口径一致。
 */
export async function fulfilPaymentOrder(orderNo: string) {
  const order = await prisma.paymentOrder.findUnique({ where: { orderNo } })
  if (!order) throw new Error(`订单不存在: ${orderNo}`)
  if (order.status !== "paid") throw new Error("订单未支付")
  if (order.channel !== "wechat" && order.channel !== "alipay") throw new Error("支付渠道无效")

  const now = new Date()
  const product = resolveOrderProduct(order.type as "subscription" | "topup", order.targetId)
  const periodEnd = new Date(now.getTime() + product.validityDays * 86_400_000)

  return prisma.$transaction(async (tx) => {
    if (order.type === "subscription") {
      // 旧订阅全部置为 canceled（工作区内仅保留一条 active）
      await tx.subscription.updateMany({
        where: { workspaceId: order.workspaceId, status: "active" },
        data: { status: "canceled", canceledAt: now },
      })

      const sub = await tx.subscription.create({
        data: {
          userId: order.userId,
          workspaceId: order.workspaceId,
          planId: order.targetId,
          status: "active",
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
      })

      const invoice = await tx.invoice.create({
        data: {
          userId: order.userId,
          workspaceId: order.workspaceId,
          subscriptionId: sub.id,
          amount: product.amount,
          currency: order.currency,
          status: "paid",
          invoiceDate: now,
          paidAt: now,
          planName: product.subject,
        },
      })

      await tx.creditLedger.create({
        data: {
          userId: order.userId,
          workspaceId: order.workspaceId,
          amount: product.credits,
          type: "subscription",
          description: `订阅入账：${PLAN_LABELS[order.targetId]}（${product.credits} 积分/期）`,
          referenceId: invoice.id,
        },
      })

      return { id: invoice.id, subscriptionId: sub.id, planId: order.targetId, credits: product.credits }
    }

    const invoice = await tx.invoice.create({
      data: {
        userId: order.userId,
        workspaceId: order.workspaceId,
        amount: product.amount,
        currency: order.currency,
        status: "paid",
        invoiceDate: now,
        paidAt: now,
        planName: product.subject,
      },
    })

    await tx.creditLedger.create({
      data: {
        userId: order.userId,
        workspaceId: order.workspaceId,
        amount: product.credits,
        type: "purchase",
        description: `购买${product.subject}：+${product.credits.toLocaleString("zh-CN")} 积分（有效期 ${product.validityDays} 天）`,
        referenceId: invoice.id,
      },
    })

    return { id: invoice.id, subscriptionId: null, planId: order.targetId, credits: product.credits }
  })
}
