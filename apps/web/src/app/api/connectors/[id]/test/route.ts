/**
 * POST /api/connectors/[id]/test — 测试连接器连通性（真实化 §5.8 P2）
 *
 * §5.8 P2 修复（2026-07-13）：5 项检查从模拟升级为真实验证：
 *   - 凭证有效性 → 检查 requiredEnvVars 是否在 process.env 中
 *   - 网络可达性 → 复用 [id]/health 端点的真实 HTTP ping（5s 超时）
 *   - 模板完整性 → 检查 connector.permissions（schema 维度）
 *   - 回执正确性 → 最近 1 次 ActionReceipt 的 receiptHash 重新核验（§5.4 P2）
 *   - 权限校验 → scope 包含 write/send 时是否需要 L3+ 审批
 *
 * 高风险类型（email、api）需 body.confirm=true
 * 写 AuditLog（action=connector.test）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import { getConnectorConfig } from "@/lib/server/connector-registry";
import { verifyReceiptHash } from "@/lib/server/receipt-store";

/** 高风险分类：需二次确认 */
const HIGH_RISK_CATEGORIES = ["email", "api"];

interface CheckResult {
  label: string;
  key: string;
  status: "pass" | "fail";
  detail?: string;
}

export const POST = withRBAC(async (req: Request, ctx) => {
  const workspaceId = ctx.workspaceId;

  // 解析路径参数（与其他 [id] 路由同模式）
  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  const id = segments[segments.indexOf("connectors") + 1];
  if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

  const body = await req.json().catch(() => ({}));
  const { confirm = false, input } = body as {
    confirm?: boolean;
    input?: Record<string, unknown>;
  };

  // 查找连接器
  const connector = await prisma.connector.findUnique({
    where: { id, workspaceId },
  });
  if (!connector) return ApiResponse.apiError("连接器不存在", 404);

  // 高风险分类二次确认
  const isHighRisk = HIGH_RISK_CATEGORIES.includes(connector.category);
  if (isHighRisk && !confirm) {
    return Response.json(
      {
        success: false,
        error: `"${connector.name}" 为高风险连接器（${connector.category}），测试可能触发真实网络请求。请二次确认后重试。`,
        requiresConfirmation: true,
        data: { connectorId: id, category: connector.category },
      },
      { status: 409 }
    );
  }

  // 写审计日志（pending）
  const auditEntry = await createAuditEntry({
    actor: ctx.userId || "system",
    action: "connector.test",
    targetType: "Connector",
    targetId: id,
    riskLevel: isHighRisk ? "high" : "medium",
    workspaceId,
    automationLevel: isHighRisk ? "L3" : "L2",
    triggeredBy: "user",
    contextSnapshot: { input, category: connector.category },
    detail: `测试连接器 ${connector.name}`,
  });

  const start = Date.now();
  const checks: CheckResult[] = [];
  let overallSuccess = true;

  // ── 1. 凭证有效性：从 registry 配置读取 requiredEnvVars ──
  try {
    const config = await getConnectorConfig(id, workspaceId);
    const requiredEnvVars = (config?.requiredEnvVars ?? []) as string[];
    const missing = requiredEnvVars.filter((k) => !process.env[k]);
    if (!config) {
      checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: "连接器注册表中无配置" });
      overallSuccess = false;
    } else if (missing.length > 0) {
      checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: `缺少环境变量：${missing.join(", ")}` });
      overallSuccess = false;
    } else {
      checks.push({ label: "凭证有效性", key: "credential", status: "pass", detail: requiredEnvVars.length === 0 ? "无需凭证" : `${requiredEnvVars.length} 项凭证已配置` });
    }
  } catch (e) {
    checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: e instanceof Error ? e.message : "凭证检查失败" });
    overallSuccess = false;
  }

  // ── 2. 网络可达性：复用 health 路由的真实 HTTP ping（5s 超时）──
  try {
    const config = await getConnectorConfig(id, workspaceId);
    const rawUrl = config?.healthCheckUrl;
    if (!rawUrl) {
      checks.push({ label: "网络可达性", key: "network", status: "fail", detail: "未配置 healthCheckUrl，无法执行 ping" });
      overallSuccess = false;
    } else {
      const resolvedUrl = rawUrl.replace(/\$\{(\w+)\}/g, (_, key) => process.env[key] ?? "");
      if (!resolvedUrl) {
        checks.push({ label: "网络可达性", key: "network", status: "fail", detail: "healthCheckUrl 含未解析的占位符" });
        overallSuccess = false;
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const res = await fetch(resolvedUrl, {
            method: "GET",
            signal: controller.signal,
            headers: { "User-Agent": "ORRIX-SelfCheck/1.0", Accept: "application/json" },
          });
          clearTimeout(timer);
          if (res.status >= 200 && res.status < 300) {
            checks.push({ label: "网络可达性", key: "network", status: "pass", detail: `HTTP ${res.status}` });
          } else if (res.status >= 400 && res.status < 500) {
            checks.push({ label: "网络可达性", key: "network", status: "fail", detail: `认证/端点错误 HTTP ${res.status}` });
            overallSuccess = false;
          } else {
            checks.push({ label: "网络可达性", key: "network", status: "fail", detail: `服务器错误 HTTP ${res.status}` });
            overallSuccess = false;
          }
        } catch (err: unknown) {
          clearTimeout(timer);
          const errObj =
            typeof err === "object" && err !== null
              ? (err as { name?: unknown; message?: unknown })
              : undefined;
          checks.push({
            label: "网络可达性",
            key: "network",
            status: "fail",
            detail:
              errObj?.name === "AbortError"
                ? "连接超时（>5s）"
                : `网络错误：${errObj?.message == null ? "未知" : String(errObj.message)}`,
          });
          overallSuccess = false;
        }
      }
    }
  } catch (e) {
    checks.push({ label: "网络可达性", key: "network", status: "fail", detail: e instanceof Error ? e.message : "网络检查失败" });
    overallSuccess = false;
  }

  // ── 3. 模板完整性：从 connector.permissions 解析 ──
  try {
    let perms: string[] = [];
    if (typeof connector.permissions === "string") {
      try { perms = JSON.parse(connector.permissions); } catch { perms = []; }
    } else if (Array.isArray(connector.permissions)) {
      perms = connector.permissions as string[];
    }
    if (perms.length === 0) {
      checks.push({ label: "模板完整性", key: "template", status: "fail", detail: "连接器未声明任何权限模板" });
      overallSuccess = false;
    } else {
      checks.push({ label: "模板完整性", key: "template", status: "pass", detail: `${perms.length} 项权限已声明` });
    }
  } catch {
    checks.push({ label: "模板完整性", key: "template", status: "fail", detail: "permissions 字段解析失败" });
    overallSuccess = false;
  }

  // ── 4. 回执正确性：取最近 1 条 ActionReceipt 走 §5.4 核验 ──
  try {
    const latest = await prisma.actionReceipt.findFirst({
      where: { connectorId: id, workspaceId },
      orderBy: { executedAt: "desc" },
      select: { receiptId: true, taskId: true, workflowRunId: true, connectorId: true, outcome: true, executedAt: true, response: true, errorCode: true, receiptHash: true },
    });
    if (!latest) {
      checks.push({ label: "回执正确性", key: "receipt", status: "pass", detail: "尚无执行历史（首次连接器，无需回执）" });
    } else {
      // Prisma response 为 JsonValue，显式归一化为 Record<string, unknown> | null
      const v = verifyReceiptHash({
        receiptId: latest.receiptId,
        taskId: latest.taskId,
        workflowRunId: latest.workflowRunId,
        connectorId: latest.connectorId,
        outcome: latest.outcome,
        executedAt: latest.executedAt,
        response: latest.response as Record<string, unknown> | null,
        errorCode: latest.errorCode,
        receiptHash: latest.receiptHash,
      });
      if (v.valid) {
        checks.push({ label: "回执正确性", key: "receipt", status: "pass", detail: `最近 receipt ${latest.receiptId.slice(0, 8)} 哈希一致` });
      } else {
        checks.push({ label: "回执正确性", key: "receipt", status: "fail", detail: v.reason });
        overallSuccess = false;
      }
    }
  } catch (e) {
    checks.push({ label: "回执正确性", key: "receipt", status: "fail", detail: e instanceof Error ? e.message : "回执核验失败" });
    overallSuccess = false;
  }

  // ── 5. 权限校验：写操作类 connector 的 scope 是否需要 L3+ 审批 ──
  try {
    let perms: string[] = [];
    if (typeof connector.permissions === "string") {
      try { perms = JSON.parse(connector.permissions); } catch { perms = []; }
    }
    const writeScope = perms.some((p) => ["write", "send", "create", "modify", "delete"].includes(p.toLowerCase()));
    if (writeScope) {
      const requiredLevel = connector.requiredAutomationLevel || "L3";
      if (requiredLevel === "L3" || requiredLevel === "L4") {
        // 检查是否存在 active 租约（ConnectorLease.status=active）
        const activeLease = await prisma.connectorLease.findFirst({
          where: { workspaceId, connectorId: id, status: "active", expiresAt: { gt: new Date() } },
          select: { leaseId: true, scope: true },
        });
        if (activeLease) {
          checks.push({ label: "权限校验", key: "permission", status: "pass", detail: `${requiredLevel} 权限可通过租约 ${activeLease.leaseId.slice(0, 12)}… 兑现` });
        } else {
          checks.push({ label: "权限校验", key: "permission", status: "fail", detail: `需要 ${requiredLevel} 审批但当前无活跃租约，请先申请租约或审批` });
          overallSuccess = false;
        }
      } else {
        checks.push({ label: "权限校验", key: "permission", status: "pass", detail: `写操作权限 ${requiredLevel} 可直接调用` });
      }
    } else {
      checks.push({ label: "权限校验", key: "permission", status: "pass", detail: "仅读操作，无需审批" });
    }
  } catch (e) {
    checks.push({ label: "权限校验", key: "permission", status: "fail", detail: e instanceof Error ? e.message : "权限校验失败" });
    overallSuccess = false;
  }

  const latencyMs = Date.now() - start;

  // 更新审计日志
  await updateAuditEntry({
    auditId: auditEntry.auditId,
    status: overallSuccess ? "success" : "failed",
    detail: overallSuccess
      ? `测试 ${connector.name} 通过，5 项检查全部 pass，延迟 ${latencyMs}ms`
      : `测试 ${connector.name} 失败：${checks.filter((c) => c.status === "fail").map((c) => c.label).join("、")}`,
    contextSnapshot: {
      success: overallSuccess,
      latencyMs,
      checks,
    },
  });

  return ApiResponse.ok({
    success: overallSuccess,
    latencyMs,
    checks,
    timestamp: new Date().toISOString(),
    connectorName: connector.name,
  });
}, "ADMIN");
