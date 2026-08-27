-- CreateTable: 支付订单（微信 / 支付宝 收银台）
-- 升级权限 / 购买加量包时创建，支付成功后转入账（Invoice + CreditLedger + Subscription）
-- 当前采用「网关缝 + 模拟通道」，后续接入 SDK 时仅替换 gateway.pay() 实现即可
CREATE TABLE "PaymentOrder" (
    "id" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'cny',
    "channel" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "qrCodeUrl" TEXT,
    "transactionId" TEXT,
    "paidAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentOrder_orderNo_key" ON "PaymentOrder"("orderNo");

-- CreateIndex
CREATE INDEX "PaymentOrder_userId_createdAt_idx" ON "PaymentOrder"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentOrder_workspaceId_status_idx" ON "PaymentOrder"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "PaymentOrder_orderNo_idx" ON "PaymentOrder"("orderNo");
