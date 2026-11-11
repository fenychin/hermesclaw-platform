/**
 * POST /api/connectors/[id]/test — 测试连接器连通性（真实化 §5.8 P2）
 *
 * §5.8 P2 修复（2026-07-13）：5 项检查从模拟升级为真实验证。
 * 2026-10-06 语义修复（Zoho CRM / Zoho Mail 配置自检必败问题）：
 *   - 凭证有效性 → 行业包连接器查 requiredEnvVars（process.env 语义，不变）；
 *     模板连接器（real-connectors seed / templateId 创建）requiredEnvVars 恒为空，
 *     此前假报「无需凭证」——现按 formEnvVars 派生必填键，真实校验
 *     ConnectorSetup 加密凭据（OAuth 一键授权验 accessToken，手动填凭据验必填键）。
 *   - 网络可达性 → 未配置 healthCheckUrl（如 SMTP 等不适用 HTTP ping 的连接器）
 *     或端点占位符依赖的环境变量缺失时判 skip（与 health 路由 unconfigured 语义
 *     对齐），不再计为失败；配置了探针端点则维持真实 HTTP ping（5s 超时）。
 *   - 权限校验 → L3/L4 写连接器此前要求自检时持有 active ConnectorLease，
 *     但租约是执行期短期对象，配置态永远没有（自检必败）。现改为校验
 *     ConnectorSetup 配置态（active / pending_approval 均合法）；执行期的
 *     租约/审批门禁（guardrail checkAutomationGate + execute 路由）不受影响。
 *   - overallSuccess = 无 fail 项（skip 不计失败）。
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
  status: "pass" | "fail" | "skip";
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

  const config = await getConnectorConfig(id, workspaceId);

  // ── 1. 凭证有效性 ──
  // 行业包连接器：requiredEnvVars → process.env；模板连接器：formEnvVars →
  // ConnectorSetup 加密凭据（setup 路由与 connector-form-metadata 的同款派生逻辑）
  try {
    if (!config) {
      checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: "连接器注册表中无配置" });
      overallSuccess = false;
    } else {
      const requiredEnvVars = config.requiredEnvVars ?? [];
      if (requiredEnvVars.length > 0) {
        // 2026-11-10：凭据真相源统一 —— 连接器页「保存并连接」写入的是
        // ConnectorSetup（加密），而旧实现只看 process.env，导致用户在页面填完
        // 凭据后点「验证连接」仍报「缺少环境变量」。现两者都算已配置。
        const setup = await prisma.connectorSetup.findUnique({
          where: { workspaceId_connectorId: { workspaceId, connectorId: connector.id } },
          select: { status: true, encryptedCredentials: true },
        });
        const configuredKeys = new Set<string>(
          (() => {
            try {
              return Object.keys(JSON.parse(setup?.encryptedCredentials ?? "{}")) as string[];
            } catch {
              return [];
            }
          })(),
        );
        if (setup?.status === "pending_approval") {
          checks.push({ label: "凭证有效性", key: "credential", status: "skip", detail: "凭据已加密提交，等待审批" });
        } else if (setup?.status === "failed") {
          checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: "上次配置执行失败，请重新配置凭据" });
          overallSuccess = false;
        } else {
          const missing = requiredEnvVars.filter(
            (k) => !process.env[k]?.trim() && !configuredKeys.has(k),
          );
          if (missing.length > 0) {
            checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: `尚未配置凭据：${missing.join(", ")}` });
            overallSuccess = false;
          } else {
            checks.push({ label: "凭证有效性", key: "credential", status: "pass", detail: `${requiredEnvVars.length} 项凭据已配置（环境变量或加密存储）` });
          }
        }
      } else {
        // 模板连接器：按结构化 formEnvVars 的 required 项校验 ConnectorSetup
        const requiredKeys = (config.formEnvVars ?? [])
          .filter((v) => v.required)
          .map((v) => v.key);
        if (requiredKeys.length === 0 && config.authType !== "oauth2") {
          checks.push({ label: "凭证有效性", key: "credential", status: "pass", detail: "无需凭证" });
        } else {
          const setup = await prisma.connectorSetup.findUnique({
            where: { workspaceId_connectorId: { workspaceId, connectorId: connector.id } },
            select: { status: true, encryptedCredentials: true },
          });
          const configuredKeys = new Set<string>(
            (() => {
              try {
                return Object.keys(JSON.parse(setup?.encryptedCredentials ?? "{}")) as string[];
              } catch {
                return [];
              }
            })(),
          );
          if (setup?.status === "pending_approval") {
            checks.push({ label: "凭证有效性", key: "credential", status: "skip", detail: "凭据已加密提交，等待审批" });
          } else if (setup?.status === "failed") {
            checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: "上次配置执行失败，请重新配置凭据" });
            overallSuccess = false;
          } else if (config.authType === "oauth2" && configuredKeys.has("accessToken")) {
            checks.push({ label: "凭证有效性", key: "credential", status: "pass", detail: "OAuth 令牌已配置（加密存储）" });
          } else {
            const missingKeys = requiredKeys.filter((k) => !configuredKeys.has(k));
            if (!setup || missingKeys.length > 0) {
              checks.push({
                label: "凭证有效性",
                key: "credential",
                status: "fail",
                detail: setup
                  ? `尚未配置凭据：${missingKeys.join(", ")}`
                  : requiredKeys.length > 0
                    ? `尚未配置凭据（需 ${requiredKeys.join(", ")}）或完成 OAuth 授权`
                    : "尚未完成 OAuth 授权",
              });
              overallSuccess = false;
            } else {
              checks.push({ label: "凭证有效性", key: "credential", status: "pass", detail: `${requiredKeys.length} 项凭据已配置（加密存储）` });
            }
          }
        }
      }
    }
  } catch (e) {
    checks.push({ label: "凭证有效性", key: "credential", status: "fail", detail: e instanceof Error ? e.message : "凭证检查失败" });
    overallSuccess = false;
  }

  // ── 2. 网络可达性：healthCheckUrl 真实 HTTP ping（5s 超时）──
  try {
    const rawUrl = config?.healthCheckUrl ?? null;
    if (!rawUrl) {
      // 与 health 路由 unconfigured 语义对齐：不适用 HTTP ping 的连接器跳过而非失败
      checks.push({ label: "网络可达性", key: "network", status: "skip", detail: "未配置健康检查端点（该连接器不适用 HTTP ping），已跳过" });
    } else {
      const unresolved: string[] = [];
      const resolvedUrl = rawUrl.replace(/\$\{(\w+)\}/g, (_, key: string) => {
        const v = process.env[key];
        if (v == null || v === "") unresolved.push(key);
        return v ?? "";
      });
      if (unresolved.length > 0 || !resolvedUrl) {
        checks.push({
          label: "网络可达性",
          key: "network",
          status: "skip",
          detail: unresolved.length > 0 ? `健康检查端点依赖未配置的环境变量（${unresolved.join(", ")}），已跳过` : "健康检查端点无效，已跳过",
        });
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

  // ── 5. 权限校验：写操作类 connector 的执行授权路径 ──
  // L3/L4 写连接器：有 active 租约 → 可直接执行；无租约时校验配置态
  // （ConnectorSetup active / pending_approval），租约门禁留在执行期强制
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
          // 无活跃租约（配置态常态）：校验凭据配置态，租约在执行期申请
          const setup = await prisma.connectorSetup.findUnique({
            where: { workspaceId_connectorId: { workspaceId, connectorId: connector.id } },
            select: { status: true },
          });
          if (setup?.status === "active") {
            checks.push({ label: "权限校验", key: "permission", status: "pass", detail: `${requiredLevel} 写操作执行时经审批/租约放行（当前无活跃租约，属正常配置态）` });
          } else if (setup?.status === "pending_approval") {
            checks.push({ label: "权限校验", key: "permission", status: "pass", detail: `凭据待审批，审批通过后即可执行 ${requiredLevel} 写操作` });
          } else if (setup?.status === "failed") {
            checks.push({ label: "权限校验", key: "permission", status: "fail", detail: "配置执行失败，请重新配置后再试" });
            overallSuccess = false;
          } else {
            checks.push({ label: "权限校验", key: "permission", status: "fail", detail: `尚未配置凭据，无法执行 ${requiredLevel} 写操作` });
            overallSuccess = false;
          }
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
      ? `测试 ${connector.name} 通过（${checks.filter((c) => c.status === "pass").length} 项通过 / ${checks.filter((c) => c.status === "skip").length} 项跳过），延迟 ${latencyMs}ms`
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
