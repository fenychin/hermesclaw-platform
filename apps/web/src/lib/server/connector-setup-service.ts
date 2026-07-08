import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } from "@/lib/server/approval";
import { getConnectorConfig, type ConnectorConfig } from "@/lib/server/connector-registry";
import { encryptCredential } from "@/lib/server/crypto";
import type { AuditRiskLevel } from "@/types";

export const ConnectorSetupSchema = z.object({
  credentials: z.record(z.string(), z.string()),
  endpoint: z.string().url().optional(),
  testBeforeSave: z.boolean().default(true),
  confirmRiskAcknowledged: z.boolean(),
});

export interface ConnectorSetupInput {
  connectorId: string;
  workspaceId: string;
  role: string;
  body: z.infer<typeof ConnectorSetupSchema>;
}

export interface ConnectorSetupResult {
  success: true;
  connectorId: string;
  status: string;
  requiresApproval: boolean;
  message: string;
}

export class ConnectorSetupValidationError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ConnectorSetupValidationError";
  }
}

async function resolveConnectorConfig(
  connectorId: string,
  workspaceId: string,
): Promise<ConnectorConfig> {
  const config = await getConnectorConfig(connectorId, workspaceId);
  if (config) return config;

  const row = await prisma.connector.findFirst({
    where: {
      OR: [
        { id: connectorId },
        { id: `${workspaceId}:${connectorId}` },
      ],
    },
    select: {
      id: true,
      name: true,
      description: true,
      category: true,
      requiredAutomationLevel: true,
    },
  });
  if (!row) {
    throw new ConnectorSetupValidationError("Connector not found", 404);
  }

  const lvl = row.requiredAutomationLevel ?? "L1";
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    provider: "unknown",
    authType: "none",
    riskLevel: lvl === "L3" || lvl === "L4" ? "high" : lvl === "L2" ? "medium" : "low",
    automationLevel: lvl,
    requiresApproval: lvl === "L3" || lvl === "L4",
    healthCheckUrl: null,
    requiredEnvVars: [],
  };
}

async function performHealthCheck(config: ConnectorConfig, credentials: Record<string, string>) {
  const resolvedUrl = config.healthCheckUrl
    ? config.healthCheckUrl.replace(/\$\{(\w+)\}/g, (_, key) => credentials[key] ?? process.env[key] ?? "")
    : null;

  if (!resolvedUrl) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(resolvedUrl, {
      method: "GET",
      signal: controller.signal,
      headers: {
        "User-Agent": "HermesClaw-HealthCheck/1.0",
        Accept: "application/json",
      },
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`端点 HTTP 状态码: ${response.status}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ConnectorSetupValidationError(`保存前健康检测失败: ${message}`, 424);
  } finally {
    clearTimeout(timeout);
  }
}

export async function setupConnector(input: ConnectorSetupInput): Promise<ConnectorSetupResult> {
  const { connectorId, workspaceId, role, body } = input;
  const actor = (await actorFromSession()) as string;
  const config = await resolveConnectorConfig(connectorId, workspaceId);

  const isAdmin = role === "ADMIN" || role === "OWNER";
  if (config.riskLevel === "high" && !isAdmin) {
    await writeAuditLog({
      actor,
      action: "CONNECTOR_SETUP_DENIED",
      targetType: "connector",
      targetId: connectorId,
      detail: `非管理员用户尝试配置高风险连接器 ${connectorId}`,
      riskLevel: "high" as AuditRiskLevel,
      workspaceId,
    });
    throw new ConnectorSetupValidationError("高风险连接器（ERP/L3）只有管理员可以配置", 403);
  }

  if (!body.confirmRiskAcknowledged) {
    throw new ConnectorSetupValidationError("必须确认已了解连接器数据访问范围与风险", 400);
  }

  const missingVars = (config.requiredEnvVars ?? []).filter((key: string) => !body.credentials[key]);
  if (missingVars.length > 0) {
    throw new ConnectorSetupValidationError(`缺少必需凭证字段：${missingVars.join(", ")}`, 400);
  }

  if (body.testBeforeSave && config.healthCheckUrl) {
    await performHealthCheck(config, body.credentials);
  }

  const encryptedCredentials: Record<string, string> = {};
  for (const [key, value] of Object.entries(body.credentials)) {
    encryptedCredentials[key] = await encryptCredential(value);
  }

  const connectorSetup = await prisma.connectorSetup.upsert({
    where: {
      workspaceId_connectorId: {
        workspaceId,
        connectorId,
      },
    },
    create: {
      workspaceId,
      connectorId,
      encryptedCredentials: JSON.stringify(encryptedCredentials),
      status: config.requiresApproval ? "pending_approval" : "active",
      configuredBy: actor,
      riskLevel: config.riskLevel,
    },
    update: {
      encryptedCredentials: JSON.stringify(encryptedCredentials),
      status: config.requiresApproval ? "pending_approval" : "active",
      updatedAt: new Date(),
    },
  });

  await writeAuditLog({
    actor,
    action: config.riskLevel === "high" ? "CONNECTOR_SETUP_HIGH_RISK" : "CONNECTOR_SETUP_COMPLETED",
    targetType: "connector",
    targetId: connectorId,
    detail: config.requiresApproval
      ? `高风险连接器 ${connectorId} 配置完成，进入待审批状态，等待第二个 ADMIN 审批激活`
      : `连接器 ${connectorId} 配置完成并激活`,
    riskLevel: (config.riskLevel === "high" ? "high" : "low") as AuditRiskLevel,
    workspaceId,
    contextSnapshot: {
      connectorId,
      authType: config.authType,
      configuredEnvVars: Object.keys(body.credentials),
      requiresApproval: config.requiresApproval,
    },
  });

  if (config.requiresApproval) {
    try {
      await createApprovalCheckpoint({
        taskId: `connector-setup-${connectorId}`,
        workspaceId,
        triggerReason: "risk.level.high",
        riskLevel: "high",
        automationLevel: "L3",
        actionSummary: `高风险连接器 ${connectorId} 配置待审批（配置人: ${actor}）`,
        inputSnapshot: {
          connectorId,
          authType: config.authType,
          configuredEnvVars: Object.keys(body.credentials),
          configuredBy: actor,
        },
        policySnapshotVersion: "v1.0.0",
        expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
        creator: actor,
      });
    } catch (e) {
      await writeAuditLog({
        actor,
        action: "connector.approval_checkpoint_create_failed",
        targetType: "connector",
        targetId: connectorId,
        detail: `ApprovalCheckpoint 创建失败: ${e instanceof Error ? e.message : String(e)}`,
        riskLevel: "high" as AuditRiskLevel,
        workspaceId,
      });
    }
  }

  return {
    success: true,
    connectorId,
    status: connectorSetup.status,
    requiresApproval: config.requiresApproval ?? false,
    message: config.requiresApproval
      ? "连接器配置已保存，等待管理员审批激活"
      : "连接器已激活",
  };
}
