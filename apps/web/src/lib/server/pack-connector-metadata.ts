/**
 * 行业包连接器元数据自愈（P0，2026-11-10）
 *
 * 问题（生产实测）：
 * - Connector.config 是「安装期快照」，由 mapping.yaml 编译写入。
 * - mapping.yaml 后来新增的 UX 元数据（envVars / applyUrl / authType / healthCheckUrl）
 *   只对新安装生效；已安装 workspace 的旧行永不刷新。
 * - 因此 WhatsApp 的一键化（UIRR #030：仅 Token 必填，号码/WABA 自动发现）在
 *   生产仍表现为「3 个必填字段 + 无标签」，配置成功率极低。
 *
 * 方案：
 * - 每次读取连接器列表时（5 分钟节流），按当前 mapping 重新编译已安装/已被引用的行业包，
 *   把这些行的「元数据键」合并回 config。
 * - 只覆盖白名单元数据键，其余字段（templateId、用户自定义键、运行时字段）原样保留；
 *   不触碰凭据（凭据在 ConnectorSetup 加密表）。
 * - 包目录缺失 / manifest 编译失败时静默跳过（不影响连接器页可用性）。
 */
import { compilePackManifest } from "@orrix/agent-os/sdk";
import type { IndustryPackManifest } from "@orrix/agent-os/event-contracts";
import { Prisma } from "@/generated/prisma-v3/client";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "./audit";
import { sanitizeConfigTemplate } from "./pack-config-sanitizer";

/** 允许从 mapping 回写的元数据键（白名单 = 审计面最小化） */
const CONNECTOR_METADATA_KEYS = [
  "provider",
  "registryType",
  "authType",
  "riskLevel",
  "automationLevel",
  "requiresApproval",
  "approvalReason",
  "healthCheckUrl",
  "endpointEnvVar",
  "envVars",
  "requiredEnvVars",
  "applyUrl",
  "docsUrl",
  "applyHint",
  "credentialKind",
  "dataAccess",
  "auditFields",
  "channel",
  "internal",
  "schema",
] as const;

const REFRESH_TTL_MS = 5 * 60 * 1000;
const refreshCache = new Map<string, number>();
/** 编译结果跨 workspace 复用（同一 pack 的 mapping 在 TTL 内不会变） */
const compiledManifestCache = new Map<
  string,
  { compiledAt: number; manifest: IndustryPackManifest }
>();

export interface PackConnectorRefreshDeps {
  listPackIds: (workspaceId: string) => Promise<string[]>;
  findConnector: (
    workspaceId: string,
    capabilityId: string,
  ) => Promise<{ id: string; config: unknown } | null>;
  updateConnector: (
    id: string,
    data: { config: Prisma.InputJsonValue; description?: string },
  ) => Promise<unknown>;
  compileManifest: (packId: string) => IndustryPackManifest;
  writeAudit: (entry: {
    workspaceId: string;
    connectorId: string;
    packId: string;
    packVersion: string;
    changedKeys: string[];
  }) => Promise<unknown>;
  now: () => number;
  log?: (message: string, meta?: unknown) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 只比较元数据键（固定顺序），避免 JSON 键序导致的无意义写入 */
function metadataSnapshot(config: Record<string, unknown>): string {
  return JSON.stringify(CONNECTOR_METADATA_KEYS.map((key) => [key, config[key] ?? null]));
}

function mergeMetadata(
  current: Record<string, unknown>,
  template: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized = sanitizeConfigTemplate(template);
  const source = isRecord(sanitized) ? sanitized : {};
  const next: Record<string, unknown> = { ...current };
  for (const key of CONNECTOR_METADATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      next[key] = source[key];
    }
  }
  return next;
}

const defaultDeps: PackConnectorRefreshDeps = {
  async listPackIds(workspaceId) {
    const [installations, connectorRows] = await Promise.all([
      prisma.industryPackInstallation.findMany({
        where: { workspaceId, status: "installed" },
        select: { packId: true },
      }),
      prisma.connector.findMany({
        where: { workspaceId, packId: { not: null } },
        select: { packId: true },
      }),
    ]);
    return Array.from(
      new Set([
        ...installations.map((row) => row.packId),
        ...connectorRows.map((row) => row.packId).filter((id): id is string => Boolean(id)),
      ]),
    );
  },
  findConnector(workspaceId, capabilityId) {
    return prisma.connector.findFirst({
      where: {
        workspaceId,
        OR: [
          { id: capabilityId },
          { id: `${workspaceId}:${capabilityId}` },
          { id: { endsWith: `:${capabilityId}` } },
        ],
      },
      select: { id: true, config: true },
    });
  },
  updateConnector(id, data) {
    return prisma.connector.update({ where: { id }, data });
  },
  compileManifest: (packId) => compilePackManifest(packId),
  async writeAudit({ workspaceId, connectorId, packId, packVersion, changedKeys }) {
    await writeAuditLog({
      actor: "system",
      action: "connector.metadata.refreshed",
      targetType: "Connector",
      targetId: connectorId,
      workspaceId,
      riskLevel: "low",
      detail: `行业包 ${packId}@${packVersion} 元数据已回写（变更字段：${changedKeys.join(", ")}）`,
      contextSnapshot: { packId, packVersion, changedKeys },
    });
  },
  now: () => Date.now(),
  log: (message, meta) => console.warn(message, meta ?? ""),
};

/**
 * 自愈入口：把当前 mapping 的元数据回写到本 workspace 的连接器行。
 * 节流 5 分钟；失败永不抛出（调用方是页面读取路径）。
 */
export async function refreshPackConnectorMetadata(
  workspaceId: string,
  deps: Partial<PackConnectorRefreshDeps> = {},
): Promise<{ packs: number; updated: number; skipped: number }> {
  const d = { ...defaultDeps, ...deps };
  const now = d.now();
  if (now - (refreshCache.get(workspaceId) ?? 0) < REFRESH_TTL_MS) {
    return { packs: 0, updated: 0, skipped: 0 };
  }

  let packIds: string[];
  try {
    packIds = await d.listPackIds(workspaceId);
  } catch (err) {
    d.log?.("[pack-connector-metadata] 读取行业包列表失败（跳过刷新）", err);
    return { packs: 0, updated: 0, skipped: 0 };
  }

  let updated = 0;
  let skipped = 0;
  for (const packId of packIds) {
    let manifest: IndustryPackManifest;
    try {
      const cached = compiledManifestCache.get(packId);
      if (cached && now - cached.compiledAt < REFRESH_TTL_MS) {
        manifest = cached.manifest;
      } else {
        manifest = d.compileManifest(packId);
        compiledManifestCache.set(packId, { compiledAt: now, manifest });
      }
    } catch (err) {
      // 生产未携带包目录 / manifest 损坏：不影响连接器页（只保留旧快照）
      d.log?.(`[pack-connector-metadata] 编译行业包 ${packId} 失败（跳过）`, err);
      continue;
    }

    for (const capability of manifest.capabilities) {
      if (capability.type !== "connector" || !capability.configTemplate) {
        continue;
      }
      try {
        const row = await d.findConnector(workspaceId, capability.id);
        if (!row) {
          skipped += 1;
          continue;
        }
        const current = isRecord(row.config) ? row.config : {};
        const next = mergeMetadata(current, capability.configTemplate);
        if (metadataSnapshot(current) === metadataSnapshot(next)) {
          skipped += 1;
          continue;
        }
        const changedKeys = CONNECTOR_METADATA_KEYS.filter(
          (key) =>
            JSON.stringify(current[key] ?? null) !==
            JSON.stringify(next[key] ?? null),
        );
        await d.updateConnector(row.id, {
          config: next as Prisma.InputJsonValue,
          description: capability.description,
        });
        await d
          .writeAudit({
            workspaceId,
            connectorId: row.id,
            packId,
            packVersion: manifest.packVersion,
            changedKeys,
          })
          .catch((err) => {
            // 审计失败不阻断元数据生效（下次 GET 会重新比对）
            d.log?.("[pack-connector-metadata] 写审计失败（不影响刷新）", err);
          });
        updated += 1;
        console.info(
          `[pack-connector-metadata] 已刷新连接器元数据 ${row.id}（pack=${packId}@${manifest.packVersion}）`,
        );
      } catch (err) {
        d.log?.(
          `[pack-connector-metadata] 刷新 ${packId}:${capability.id} 失败（跳过）`,
          err,
        );
      }
    }
  }

  refreshCache.set(workspaceId, now);
  return { packs: packIds.length, updated, skipped };
}

/** 测试辅助：清空节流与编译缓存 */
export function resetPackConnectorMetadataCacheForTests(): void {
  refreshCache.clear();
  compiledManifestCache.clear();
}
