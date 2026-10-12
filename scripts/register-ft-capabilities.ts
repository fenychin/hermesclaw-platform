/**
 * foreign-trade 首批 Capability 注册脚本（N1-4）
 *
 * 用法（在仓库根目录）：
 *   # dry-run（默认）：只打印校验结果，不写库、不连接 DB
 *   apps/web/node_modules/.bin/tsx --tsconfig apps/web/tsconfig.json scripts/register-ft-capabilities.ts
 *   # apply：加载 apps/web/.env 后经 N1-2 registry-service 写入（禁止绕过 service 直写 Prisma）
 *   apps/web/node_modules/.bin/tsx --tsconfig apps/web/tsconfig.json scripts/register-ft-capabilities.ts --apply
 *
 * 幂等：registerContract / registerImplementation 内部按幂等键查重，重复 apply 不产生重复记录。
 * 旧表 reconciliation：G2 裁决 COEXIST_READONLY —— 本脚本只注册新表，旧表数据不动。
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parse as parseYaml } from "yaml"
import { config as loadEnv } from "dotenv"
import {
  validateCapabilityContract,
  validateCapabilityImplementation,
  type CapabilityContractV1,
  type CapabilityImplementationV1,
} from "@orrix/agent-os/event-contracts"
import { SYSTEM_WORKSPACE_ID } from "../apps/web/src/lib/server/system-workspace"

const APPLY = process.argv.includes("--apply")

interface CapabilityDefinition {
  contract: CapabilityContractV1
  implementation: CapabilityImplementationV1
}

async function main() {
  const manifestPath = resolve(__dirname, "../industry-packs/foreign-trade/capabilities/manifest.yaml")
  const manifest = parseYaml(readFileSync(manifestPath, "utf-8")) as {
    capabilities: CapabilityDefinition[]
  }

  console.log(`\n📋 foreign-trade 首批 Capability 注册（${APPLY ? "APPLY" : "DRY-RUN"}）`)
  console.log(`   共 ${manifest.capabilities.length} 个能力\n`)

  // apply：加载 apps/web/.env（DATABASE_URL）后动态 import service 层
  let registerContract: any
  let registerImplementation: any
  let RegistryServiceError: any
  let prisma: any
  if (APPLY) {
    loadEnv({ path: resolve(__dirname, "../apps/web/.env") })
    ;({ registerContract, registerImplementation, RegistryServiceError } = await import(
      "../apps/web/src/lib/server/capability-registry/registry-service"
    ))
    ;({ prisma } = await import("../apps/web/src/lib/prisma"))
  }

  const summary: Array<Record<string, string>> = []

  for (const cap of manifest.capabilities) {
    const cid = cap.contract.capabilityId
    const iid = cap.implementation.implementationId

    const contractValidation = validateCapabilityContract(cap.contract)
    const implValidation = validateCapabilityImplementation(cap.implementation)
    const contractOk = contractValidation.ok ? "✅" : `❌ ${JSON.stringify(contractValidation.errors)}`
    const implOk = implValidation.ok ? "✅" : `❌ ${JSON.stringify(implValidation.errors)}`

    if (!contractValidation.ok || !implValidation.ok) {
      console.log(`  ❌ ${cid}\n     contract: ${contractOk}\n     implementation: ${implOk}\n`)
      summary.push({ capabilityId: cid, implementationId: iid, lifecycle: "draft", contract: contractOk, implementation: implOk, audit: "—" })
      continue
    }

    if (!APPLY) {
      console.log(`  ✓ ${cid}\n     contract: ${contractOk}\n     implementation: ${implOk}\n     → ${iid} (lifecycle=draft)`)
      summary.push({ capabilityId: cid, implementationId: iid, lifecycle: "draft", contract: contractOk, implementation: implOk, audit: "—（dry-run 不写库）" })
      continue
    }

    const CTX = {
      // 能力注册表为平台级资产：default 共享工作区已退役，落系统工作区
      workspaceId: SYSTEM_WORKSPACE_ID,
      actorId: "n1-register-script",
      role: "OWNER",
      policySnapshotVersion: "n1-register",
    }

    try {
      const contractResult = await registerContract(CTX, cap.contract)
      const implResult = await registerImplementation(CTX, cap.implementation)
      const audit = await prisma.orrixCapabilityAuditEvent.findFirst({
        where: { capabilityId: cid },
        orderBy: { createdAt: "desc" },
      })
      console.log(`  ✓ ${cid}\n     contract: ${contractResult.contractId}\n     implementation: ${implResult.implementationId}\n     audit: ${audit?.id ?? "?"}`)
      summary.push({ capabilityId: cid, implementationId: iid, lifecycle: "draft", contract: "✅", implementation: "✅", audit: audit?.id ?? "?" })
    } catch (e) {
      const msg = e instanceof RegistryServiceError ? `${e.code}: ${e.message}` : String(e)
      console.log(`  ❌ ${cid} → ${msg}`)
      summary.push({ capabilityId: cid, implementationId: iid, lifecycle: "draft", contract: "—", implementation: "—", audit: "—" })
    }
  }

  console.log("\n=== 注册摘要 ===")
  console.table(summary)

  if (APPLY) {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error("❌ 注册脚本异常：", e)
  process.exit(1)
})
