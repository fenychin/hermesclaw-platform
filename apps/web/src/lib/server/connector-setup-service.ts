import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { createApprovalCheckpoint, HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS } from "@/lib/server/approval";
import { getConnectorConfig, type ConnectorConfig } from "@/lib/server/connector-registry";
import { encryptCredential } from "@/lib/server/crypto";
import { isCustomApiConnector } from "@/lib/server/connectors/custom-api-connector";
import { verifyWhatsAppCredentials } from "@/lib/server/connectors/whatsapp-connector";
import { ensureWorkspacePolicySnapshot, PolicySnapshotMissingError } from "@/lib/server/policy-snapshot-service";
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

/** 可注入依赖（单测替换外部 I/O） */
export interface ConnectorSetupDeps {
  verifyWhatsAppCredentials?: typeof verifyWhatsAppCredentials;
}

/** WhatsApp 连接器 ID 判定（行业包 scoped id 形如 `${workspaceId}:conn-whatsapp`） */
function isWhatsAppConnectorId(connectorId: string): boolean {
  return connectorId === "conn-whatsapp" || connectorId.endsWith(":conn-whatsapp");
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
  if (config) {
    // 2026-10-05：模板连接器（real-connectors seed / templateId 创建）的 config 写入
    // 结构化 envVars（{key,label,required}）而非行业包的 requiredEnvVars 字符串数组。
    // 此前 setup 校验只认后者 → 模板连接器（Gmail/Outlook/Zoho 等）可凭空凭据
    // 通过校验并假激活。此处与前端 connector-form-metadata.ts 的统一逻辑对齐：
    // requiredEnvVars 缺省时按结构化 envVars 的 required 项派生。
    if (
      (!config.requiredEnvVars || config.requiredEnvVars.length === 0) &&
      config.formEnvVars &&
      config.formEnvVars.length > 0
    ) {
      config.requiredEnvVars = config.formEnvVars
        .filter((v) => v.required)
        .map((v) => v.key);
    }
    return config;
  }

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
        "User-Agent": "ORRIX-HealthCheck/1.0",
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

export async function setupConnector(
  input: ConnectorSetupInput,
  deps: ConnectorSetupDeps = {},
): Promise<ConnectorSetupResult> {
  const { connectorId, workspaceId, role, body } = input;
  const actor = (await actorFromSession()) as string;
  const config = await resolveConnectorConfig(connectorId, workspaceId);
  // 优先按 registryType 判定（自定义/改名实例也命中），ID 作为兜底
  const isWhatsApp =
    config.registryType === "whatsapp" || isWhatsAppConnectorId(connectorId);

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

  // 2026-10-31 自审（#032）：自定义 API 族连接器的 base URL 决定「平台向哪里发数据」
  //（SSRF 面 MEMBER 不可自配），凭据保存要求 ADMIN——对话内调用仍对 MEMBER 开放。
  if (!isAdmin && isCustomApiConnector(connectorId)) {
    await writeAuditLog({
      actor,
      action: "CONNECTOR_SETUP_DENIED",
      targetType: "connector",
      targetId: connectorId,
      detail: `非管理员用户尝试配置自定义 API 连接器（端点可配，SSRF 防线） ${connectorId}`,
      riskLevel: "high" as AuditRiskLevel,
      workspaceId,
    });
    throw new ConnectorSetupValidationError(
      "自定义 API 连接器的端点/鉴权配置只有管理员可以操作（对话内调用不受影响）",
      403,
    );
  }

  if (!body.confirmRiskAcknowledged) {
    throw new ConnectorSetupValidationError("必须确认已了解连接器数据访问范围与风险", 400);
  }

  const missingVars = (config.requiredEnvVars ?? []).filter((key: string) => {
    if (body.credentials[key]?.trim()) return false;
    // 2026-11-10：WhatsApp 执行器优先读 ConnectorSetup、其次 process.env。
    // 服务端已注入同名环境变量时允许零输入激活（凭据页展示「已检测到服务器凭据」）。
    // 仅对 whatsapp 放开，避免模板连接器因同名服务端 env 被空凭据假激活。
    return !(isWhatsApp && process.env[key]?.trim());
  });
  if (missingVars.length > 0) {
    throw new ConnectorSetupValidationError(`缺少必需凭证字段：${missingVars.join(", ")}`, 400);
  }

  // P1-6 修复：从共享服务获取真实 policy snapshot version
  // 2026-08-27：改用 ensureWorkspacePolicySnapshot —— workspace 缺失 active 快照时
  // 自动引导创建默认快照，避免用户填完真实凭据后卡死在 fail-closed（见事故记录）
  let policySnapshotVersion: string;
  try {
    policySnapshotVersion = await ensureWorkspacePolicySnapshot(workspaceId);
  } catch (err) {
    if (err instanceof PolicySnapshotMissingError) {
      throw new ConnectorSetupValidationError(`无 active policy snapshot，无法配置连接器: ${err.message}`, 400);
    }
    throw new ConnectorSetupValidationError(`策略快照读取失败: ${err instanceof Error ? err.message : String(err)}`, 500);
  }

  // P1-4 修复：L3/L4 connector setup 在审批前不做任何外部 I/O（健康检测等），
  // 但需要将加密凭据冻结写入 ConnectorSetup (status=pending_approval)，
  // 这样审批通过后 executeApprovedConnectorSetup 可以恢复原始 intent 并执行。
  if (config.requiresApproval) {
    // 检查是否已有 pending 审批（幂等）
    const existingPending = await prisma.approvalCheckpoint.findFirst({
      where: {
        taskId: `connector-setup-${connectorId}`,
        workspaceId,
        decision: "pending",
      },
      orderBy: { requestedAt: "desc" },
    });

    if (existingPending) {
      // 已有 pending 审批，返回 202
      return {
        success: true,
        connectorId,
        status: "pending_approval",
        requiresApproval: true,
        message: `连接器配置已有待审批请求 (checkpointId: ${existingPending.checkpointId})，请等待审批完成`,
      };
    }

    // P1-4: 冻结 intent — 将加密凭据写入 pending_approval 状态的 ConnectorSetup
    const encryptedCredentials: Record<string, string> = {};
    for (const [key, value] of Object.entries(body.credentials)) {
      encryptedCredentials[key] = await encryptCredential(value);
    }

    await prisma.connectorSetup.upsert({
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
        status: "pending_approval",
        configuredBy: actor,
        riskLevel: config.riskLevel,
      },
      update: {
        encryptedCredentials: JSON.stringify(encryptedCredentials),
        status: "pending_approval",
        updatedAt: new Date(),
      },
    });

    // 创建 pending ApprovalCheckpoint
    try {
      const checkpoint = await createApprovalCheckpoint({
        taskId: `connector-setup-${connectorId}`,
        workspaceId,
        triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
        riskLevel: "high",
        automationLevel: "L3",
        actionSummary: `高风险连接器 ${connectorId} 配置待审批（配置人: ${actor}）`,
        inputSnapshot: {
          connectorId,
          authType: config.authType,
          configuredEnvVars: Object.keys(body.credentials),
          configuredBy: actor,
        },
        policySnapshotVersion,
        expiresAt: new Date(Date.now() + HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS),
        creator: actor,
      });

      await writeAuditLog({
        actor,
        action: "CONNECTOR_SETUP_PENDING_APPROVAL",
        targetType: "connector",
        targetId: connectorId,
        detail: `高风险连接器 ${connectorId} 配置请求已创建，凭据已加密冻结，等待审批 (checkpointId: ${checkpoint.checkpointId})。审批前不执行外部 I/O`,
        riskLevel: "high" as AuditRiskLevel,
        workspaceId,
        contextSnapshot: {
          connectorId,
          checkpointId: checkpoint.checkpointId,
          authType: config.authType,
          configuredEnvVars: Object.keys(body.credentials),
          requiresApproval: true,
          policySnapshotVersion,
        },
      });

      return {
        success: true,
        connectorId,
        status: "pending_approval",
        requiresApproval: true,
        message: `连接器配置请求已提交，等待审批 (checkpointId: ${checkpoint.checkpointId})`,
      };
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
      throw new ConnectorSetupValidationError(
        `审批检查点创建失败: ${e instanceof Error ? e.message : String(e)}`,
        500,
      );
    }
  }

  // L1/L2 低风险路径：可直接执行
  //
  // 2026-11-10（WhatsApp 一键化补全）：保存前用「用户刚粘贴的 Token」真实调用
  // Graph API 校验，并把自动发现的电话号 ID / WABA ID 一并落库。
  // 此前 healthCheckUrl=null + 直接标 connected → 错 Token 也显示「已激活」（假成功）。
  // 注意：WhatsApp 无 healthCheckUrl，验证是唯一连通性证据，故不受 testBeforeSave
  // 开关影响 —— 否则用户取消勾选即可写入假 connected。
  let verifiedIdentity: string | null = null;
  if (isWhatsApp) {
    const submittedToken =
      body.credentials.WHATSAPP_ACCESS_TOKEN?.trim() ||
      process.env.WHATSAPP_ACCESS_TOKEN?.trim() ||
      "";
    if (!submittedToken) {
      throw new ConnectorSetupValidationError(
        "请填写 WhatsApp Business Token（唯一必填项；没有应用时先按上方指引创建）",
        400,
      );
    }
    const verify = deps.verifyWhatsAppCredentials ?? verifyWhatsAppCredentials;
    try {
      const account = await verify(
        submittedToken,
        body.credentials.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
          process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ||
          null,
      );
      // 自动发现结果落库（非密字段）：执行时无需再次发现，号码/账户可追溯
      body.credentials.WHATSAPP_PHONE_NUMBER_ID = account.phoneNumberId;
      if (account.wabaId) {
        body.credentials.WHATSAPP_BUSINESS_ACCOUNT_ID = account.wabaId;
      }
      // 只持久化用户实际提交的 Token；来自服务端 env 的 Token 不回写 DB（避免副本扩散）
      if (!body.credentials.WHATSAPP_ACCESS_TOKEN?.trim()) {
        delete body.credentials.WHATSAPP_ACCESS_TOKEN;
      }
      verifiedIdentity =
        [account.verifiedName, account.displayPhoneNumber].filter(Boolean).join(" ") ||
        account.phoneNumberId;
    } catch (err) {
      throw new ConnectorSetupValidationError(
        `WhatsApp 验证失败：${err instanceof Error ? err.message : String(err)}`,
        424,
      );
    }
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
      status: "active",
      configuredBy: actor,
      riskLevel: config.riskLevel,
    },
    update: {
      encryptedCredentials: JSON.stringify(encryptedCredentials),
      status: "active",
      updatedAt: new Date(),
    },
  });

  // 2026-08-27 修复：setup 成功后同步更新 Connector.status → connected，
  // 否则前端列表仍显示"待配置"（ConnectorSetup 与 Connector 状态脱节）
  await prisma.connector
    .updateMany({
      where: { id: connectorId, workspaceId },
      data: { status: "connected" },
    })
    .catch((err) => {
      console.error("[connector-setup] 同步 Connector.status 失败（不影响凭据保存）", err);
    });

  await writeAuditLog({
    actor,
    action: "CONNECTOR_SETUP_COMPLETED",
    targetType: "connector",
    targetId: connectorId,
    detail: verifiedIdentity
      ? `连接器 ${connectorId} 配置完成并激活（WhatsApp 已验证：${verifiedIdentity}）`
      : `连接器 ${connectorId} 配置完成并激活`,
    riskLevel: (config.riskLevel === "high" ? "high" : "low") as AuditRiskLevel,
    workspaceId,
    contextSnapshot: {
      connectorId,
      authType: config.authType,
      configuredEnvVars: Object.keys(body.credentials),
      policySnapshotVersion,
      ...(verifiedIdentity ? { verifiedIdentity } : {}),
    },
  });

  return {
    success: true,
    connectorId,
    status: connectorSetup.status,
    requiresApproval: false,
    message: verifiedIdentity
      ? `WhatsApp 已验证并激活：${verifiedIdentity}`
      : "连接器已激活",
  };
}
