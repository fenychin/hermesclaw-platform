/**
 * P0 修复冒烟：B4 基线回迁后安装链路验证（fix(prod) 验证脚本，一次性）
 * 运行：DATABASE_URL=... tsx --tsconfig tsconfig.json scripts/smoke-install-p0fix.ts
 */
import { compilePackManifest } from "@orrix/agent-os/sdk"
import { installPack } from "@/lib/server/industry-pack-loader"
import { runIdempotentPackMutation } from "@/lib/server/pack-install-idempotency"
import { prisma } from "@/lib/prisma"

const WS = "ws-smoke-p0fix"

async function main() {
  // Skill 等资产表对 Workspace 有真实 FK，先建 scratch workspace
  await prisma.workspace.upsert({
    where: { id: WS },
    update: {},
    create: { id: WS, name: "smoke-p0fix-scratch" },
  })
  const manifest = compilePackManifest("foreign-trade")

  // 1. 无幂等头安装（曾 500: Unknown argument 'signedManifestHash'）
  const r1 = await runIdempotentPackMutation({
    workspaceId: WS,
    scope: "pack.install",
    key: null,
    request: { packId: "foreign-trade" },
    fn: () => installPack(manifest, WS, "smoke-reviewer"),
  })
  const inst = r1 as { installationId?: string; status?: string }
  console.log("1. install(no-key):", inst.installationId, "status=", inst.status)

  // 2. 带幂等键写入（曾 500: prisma.idempotencyKey undefined）
  const marker = { replay: "smoke-p0fix-marker" }
  await runIdempotentPackMutation({
    workspaceId: WS,
    scope: "pack.install",
    key: "smoke-p0fix-1",
    request: { packId: "foreign-trade" },
    fn: async () => marker,
  })
  // 3. 同 key 复放应返回缓存结果而非重执行
  let replayHitOriginal = false
  const r3 = await runIdempotentPackMutation({
    workspaceId: WS,
    scope: "pack.install",
    key: "smoke-p0fix-1",
    request: { packId: "foreign-trade" },
    fn: async () => {
      replayHitOriginal = true
      return { replay: "should-not-run" }
    },
  })
  console.log("2+3. idempotent write/replay:", JSON.stringify(r3), "| fn re-executed:", replayHitOriginal)

  const keys = await prisma.idempotencyKey.findMany({ where: { workspaceId: WS } })
  console.log("4. idempotency_keys rows:", keys.length, "| scopes:", keys.map(k => k.scope).join(","))

  const instRow = await prisma.industryPackInstallation.findFirst({
    where: { workspaceId: WS, packId: "foreign-trade" },
    select: { installationId: true, status: true, signedManifestHash: true, signature: true, signingKeyId: true },
  })
  console.log("5. installation row:", JSON.stringify(instRow))

  await prisma.$disconnect()
  const ok = inst.status === "installed" && keys.length >= 1 && !replayHitOriginal && instRow !== null
  console.log(ok ? "✅ SMOKE PASS" : "❌ SMOKE FAIL")
  process.exit(ok ? 0 : 1)
}

main().catch(e => {
  console.error("SMOKE ERROR:", (e as Error).message?.slice(0, 400))
  process.exit(1)
})
