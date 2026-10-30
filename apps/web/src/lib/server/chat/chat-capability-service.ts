/**
 * Chat 能力调用服务（技能 / 插件 / 连接器）
 *
 * 三域归属：
 *   - 技能/插件：Hermes（Skill 表是能力真相源；SKILL.md 是执行说明）
 *   - 连接器：OpenClaw Execution Runtime（租约 + 审批门禁 + 预执行审计 + ActionReceipt）
 *
 * 解决的问题（2026-10-30）：
 *   对话中勾选/提及技能、插件、连接器时，旧实现只在 system prompt 注入
 *   「名称 + 描述」或裸 ID，没有把「怎么调用」写进 prompt，模型无法真正执行。
 *   本服务为 chat-route-service 提供三件事：
 *     1. buildChatCapabilityCatalog —— 生成能力目录（kernel 据此注入调用协议）
 *     2. loadChatSkill —— load_skill 工具执行面（按 id 读取完整 SKILL.md）
 *     3. invokeChatConnector —— invoke_connector 工具执行面（租约/审批/审计/回执）
 *
 * 治理约定：
 *   - workspace 隔离：一切都以 (workspaceId, id) 查询，跨租户直接 not_found
 *   - L4 绝对禁止自动执行；L3 先创建 ApprovalCheckpoint，用户批准后二次调用才执行
 *   - 连接器执行必须持有 ConnectorLease（acquireLease 落库），执行器内部再做回校验
 *   - 技能加载是只读动作，不写高风险审计（避免审计噪声），仅结构化日志
 */
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { acquireLease } from "@/lib/server/connectors";
import { resolveAutomationLevel } from "@/lib/server/connector-automation";
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import { createApprovalCheckpoint } from "@/lib/server/approval";
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts";
import type { ChatCapabilityCatalog, ChatConnectorAction } from "@orrix/agent-os/kernel";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import type { Prisma } from "@/generated/prisma-v3/client";
import {
  WORKSPACE_ROLES,
  isAdmin,
  hasMinRole,
  type WorkspaceRole,
} from "@/lib/workspace-roles";

/** 能力目录中技能条目上限（与 kernel 侧注入上限对齐，避免超大 workspace 撑爆 prompt） */
const MAX_CATALOG_SKILLS = 40;
/** 能力目录中连接器条目上限 */
const MAX_CATALOG_CONNECTORS = 20;
/** load_skill 返回内容上限（48KB，防御异常 SKILL.md 撑爆上下文） */
const MAX_SKILL_CONTENT_CHARS = 48 * 1024;
/** invoke_connector 返回结果上限（工具结果直接进入 LLM 上下文） */
const MAX_TOOL_RESULT_CHARS = 24 * 1024;
/** 斜杠命令技能解析上限（单轮最多自动加载 5 个技能） */
const MAX_SLASH_SKILLS = 5;
/** L3 连接器审批时效（与 AGENTS §3.5 高危 24h 对齐） */
const CONNECTOR_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
/** 连接器租约 TTL（分钟） */
const CONNECTOR_LEASE_TTL_MINUTES = 5;
/** 连接器调用策略快照版本（写入 ConnectorLease.policySnapshotVersion） */
const CHAT_CONNECTOR_POLICY_VERSION = "chat-capability-v1";
/** 批量邮件阈值（与 email-connector 的高危批量门禁一致：>10 必须持有 acp- 审批租约） */
const BULK_EMAIL_THRESHOLD = 10;

// ============================================================
// 斜杠命令 → 技能解析
// ============================================================

/**
 * 从用户消息中提取斜杠命令技能名。
 *
 * 仅做「候选提取」（纯函数、零 DB），真实技能名由调用方回查 Skill 表确认：
 *   - 支持 `/ft-inquiry-grading`、`／ft-inquiry-grading`（中文全角斜杠）
 *   - 排除 URL/路径场景（`https://...`、`/api/...`）交由 DB 回查自然过滤
 *   - 去重、转小写、最多 5 个
 */
export function extractSlashSkillNames(text: string): string[] {
  if (!text) return [];
  const re = /(?:^|[\s，。；;、：:,])[/／]([a-z0-9][a-z0-9-]{0,63})(?=$|[\s，。；;、：:,])/gi;
  const names: string[] = [];
  for (const match of text.matchAll(re)) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    if (!names.includes(name)) names.push(name);
    if (names.length >= MAX_SLASH_SKILLS) break;
  }
  return names;
}

export interface ResolvedSlashSkill {
  id: string;
  name: string;
  description: string;
  skillMdContent: string | null;
}

/**
 * 技能名归一化（用于斜杠命令匹配）。
 *
 * 现实数据中同一技能存在多种写法：
 *   - 目录/命令名：`ft-inquiry-grading`（用户输入 /ft-inquiry-grading）
 *   - frontmatter name / DB Skill.name：`inquiry-grading`
 *   - Skill.id 尾段：`skill-ft-inquiry-grading`
 * 这里统一去掉 `ft-` / `skill-` 前缀并小写，作为匹配键。
 */
function canonicalSkillName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/^skill-/, "")
    .replace(/^ft-/, "");
}

/**
 * 斜杠命令 → 工作空间 active 技能记录（workspace 隔离）。
 *
 * 命中即视为「本轮显式调用该技能」，调用方应把 SKILL.md 注入 system prompt。
 *
 * 2026-10-30 修复：旧实现按 `Skill.name` 精确匹配，但 DB 中 name 是 frontmatter
 * 里的 `inquiry-grading`，用户输入的是 `/ft-inquiry-grading`，永远匹配不到。
 * 现改为「名称 / 去前缀名称 / id 尾段 / 去 skill- 前缀 id」多别名回查。
 */
export async function resolveSlashSkills(
  workspaceId: string,
  text: string,
): Promise<ResolvedSlashSkill[]> {
  const names = extractSlashSkillNames(text);
  if (names.length === 0) return [];
  try {
    // 第一步只取轻量字段建立别名索引（避免每轮对话把全部 SKILL.md 读进内存）；
    // 命中后再按 id 精确回查完整内容（≤5 条）。
    const skills = await prisma.skill.findMany({
      where: { workspaceId, status: "active" },
      select: { id: true, name: true, description: true },
      take: 200,
    });

    const index = new Map<string, { id: string; name: string; description: string }>();
    const register = (alias: string, skill: { id: string; name: string; description: string }) => {
      const key = alias.toLowerCase();
      if (key && !index.has(key)) index.set(key, skill);
    };
    for (const skill of skills) {
      register(skill.name, skill);
      register(canonicalSkillName(skill.name), skill);
      const idTail = skill.id.toLowerCase().split(":").pop() ?? skill.id.toLowerCase();
      register(idTail, skill);
      register(idTail.replace(/^skill-/, ""), skill);
      register(canonicalSkillName(idTail), skill);
    }

    const hits: Array<{ id: string; name: string; description: string }> = [];
    for (const name of names) {
      const hit =
        index.get(name) ??
        index.get(canonicalSkillName(name)) ??
        index.get(`skill-${name}`) ??
        index.get(`skill-ft-${canonicalSkillName(name)}`);
      if (hit && !hits.some((s) => s.id === hit.id)) hits.push(hit);
      if (hits.length >= MAX_SLASH_SKILLS) break;
    }
    if (hits.length === 0) return [];

    const fullSkills = await prisma.skill.findMany({
      where: { workspaceId, status: "active", id: { in: hits.map((h) => h.id) } },
      select: { id: true, name: true, description: true, skillMdContent: true },
    });
    const resolved = hits
      .map((h) => fullSkills.find((s) => s.id === h.id))
      .filter((s): s is ResolvedSlashSkill => Boolean(s));

    if (resolved.length > 0) {
      logger.info("chat.capability.slash_skills_resolved", {
        workspaceId,
        requested: names,
        resolved: resolved.map((s) => s.name),
      });
    }
    return resolved;
  } catch (err) {
    logger.warn("[chat-capability] 斜杠命令技能解析失败（静默降级）", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

// ============================================================
// 能力目录
// ============================================================

/** 从 Connector.config 解析 registryType（模板创建的连接器写入 config.registryType） */
function readRegistryType(config: unknown): string | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const value = (config as Record<string, unknown>).registryType;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * 推断连接器种类（registryType 优先，旧数据按名称/分类启发式）。
 *
 * 注意：这里只决定「对话内可执行通道」，不影响连接器本身的注册/治理。
 */
function inferConnectorKind(params: {
  registryType: string | null;
  name: string;
  category: string;
}): "http" | "email" | "github" | null {
  const rt = params.registryType?.toLowerCase() ?? "";
  if (rt === "http") return "http";
  if (rt === "email" || rt === "gmail" || rt === "outlook" || rt === "sendgrid" || rt === "zoho-mail") {
    return "email";
  }
  if (rt === "github") return "github";

  const haystack = `${params.name} ${params.category}`.toLowerCase();
  if (haystack.includes("github")) return "github";
  if (haystack.includes("smtp") || haystack.includes("邮件") || haystack.includes("email")) return "email";
  if (haystack.includes("webhook") || haystack.includes("http")) return "http";
  return null;
}

/** 按连接器种类生成对话内可执行动作清单（空数组 = 暂无执行通道） */
export function buildConnectorActions(kind: "http" | "email" | "github" | null): ChatConnectorAction[] {
  switch (kind) {
    case "http":
      return [
        {
          name: "http.request",
          description:
            "向指定 URL 发起 HTTP 请求。params: { url, method?, headers?, body? }（服务端 SSRF 防护，禁止内网地址）",
        },
      ];
    case "email":
      return [
        {
          name: "email.send",
          description:
            "通过 SMTP 发送邮件。params: { to, subject, bodyHtml, cc?, bodyText?, from? }（单次收件人上限 50，超 10 人需审批）",
        },
      ];
    case "github":
      return [
        {
          name: "github.fetch",
          description:
            "读取 GitHub 仓库文件内容。params: { repoUrl } 或 { owner, repo, branch?, path? }",
        },
      ];
    default:
      return [];
  }
}

/**
 * SMTP 发信配置解析结果。
 *
 * passRef 只保存 `env:KEY` 引用或明文（不落库明文密码由调用方保证）。
 */
interface SmtpMaterial {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  passRef: string;
}

/**
 * 解析邮件连接器的可发信配置。
 *
 * 两种来源：
 *   1. 显式 config.host + config.auth.user/pass（历史连接器 / 已物化配置）
 *   2. 模板连接器的 config.envVars 声明（EMAIL_SMTP_HOST / EMAIL_USER / EMAIL_PASS 等）
 *      此时从 process.env 读取实际值，pass 以 `env:KEY` 形式引用，不落库明文。
 *
 * 返回 null 表示凭据未就绪 —— 能力目录不会宣称 email.send，避免必然失败的调用。
 */
function resolveSmtpMaterial(config: unknown): SmtpMaterial | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  const c = config as Record<string, unknown>;
  const auth = (c.auth ?? {}) as Record<string, unknown>;
  const host = typeof c.host === "string" ? c.host.trim() : "";
  const user = typeof auth.user === "string" ? auth.user.trim() : "";
  const rawPass = typeof auth.pass === "string" ? auth.pass : "";
  const resolvedPass = rawPass.startsWith("env:") ? process.env[rawPass.slice(4)] ?? "" : rawPass;
  if (host && user && resolvedPass) {
    return {
      host,
      port: typeof c.port === "number" ? c.port : 465,
      secure: c.secure !== false,
      user,
      passRef: rawPass,
    };
  }

  // 模板连接器：从 config.envVars 描述符 + process.env 推导
  const envVars = Array.isArray(c.envVars) ? (c.envVars as Array<{ key?: unknown }>) : [];
  const keys = new Set(
    envVars
      .map((v) => (typeof v?.key === "string" ? v.key : ""))
      .filter((k): k is string => k.length > 0),
  );
  const hostKey = ["EMAIL_SMTP_HOST", "SMTP_HOST"].find((k) => keys.has(k));
  const userKey = ["EMAIL_USER", "EMAIL_SMTP_USER", "SMTP_USER"].find((k) => keys.has(k));
  const passKey = ["EMAIL_PASS", "EMAIL_SMTP_PASS", "SMTP_PASSWORD"].find((k) => keys.has(k));
  if (!hostKey || !userKey || !passKey) return null;

  const envHost = process.env[hostKey] ?? "";
  const envUser = process.env[userKey] ?? "";
  const envPass = process.env[passKey] ?? "";
  if (!envHost || !envUser || !envPass) return null;

  const portKey = ["EMAIL_SMTP_PORT", "SMTP_PORT"].find((k) => keys.has(k));
  const tlsKey = ["EMAIL_SMTP_TLS", "SMTP_TLS"].find((k) => keys.has(k));
  const port = portKey ? Number(process.env[portKey] ?? 465) : 465;
  const secure = tlsKey ? process.env[tlsKey] === "true" : port === 465;
  return {
    host: envHost,
    port: Number.isFinite(port) && port > 0 ? port : 465,
    secure,
    user: envUser,
    passRef: `env:${passKey}`,
  };
}

/** 判断邮件连接器是否具备可执行的 SMTP 配置 */
function hasSmtpConfig(config: unknown): boolean {
  return resolveSmtpMaterial(config) !== null;
}

/** 连接器在对话内实际可执行的动作（结合凭据就绪状态） */
function resolveExecutableActions(
  kind: "http" | "email" | "github" | null,
  config: unknown,
): ChatConnectorAction[] {
  if (!kind) return [];
  if (kind === "email" && !hasSmtpConfig(config)) return [];
  return buildConnectorActions(kind);
}

/** 归一化角色（非法/缺失一律按 VIEWER 保守处理） */
function normalizeRole(role: string | undefined): WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(role ?? "")
    ? (role as WorkspaceRole)
    : "VIEWER";
}

/**
 * 连接器调用的 RBAC 门禁（与既有执行路由对齐）：
 *   - HTTP 外发（/api/connectors/[id]/execute）要求 ADMIN
 *   - 邮件发送（/api/connectors/email/send）要求 MEMBER
 *   - GitHub 读取按 MEMBER 保守处理（对话链路不降低既有写操作门禁）
 *
 * 能力目录与工具执行共用本函数，确保「prompt 里宣称能做」与「实际允许做」一致。
 */
export function canInvokeConnector(
  role: string | undefined,
  kind: "http" | "email" | "github" | null,
): boolean {
  if (!kind) return false;
  const normalized = normalizeRole(role);
  if (kind === "http") return isAdmin(normalized);
  return hasMinRole(normalized, "MEMBER");
}

/**
 * 构建能力目录（供 kernel 注入调用协议 + 能力工具）。
 *
 * - 技能：全部 active Skill（插件 = source=EXTERNAL），mountedSkillIds 标记已内联 SKILL.md
 * - 连接器：仅 status="connected"（与 + 菜单展示口径一致），附带可执行动作
 */
export async function buildChatCapabilityCatalog(params: {
  workspaceId: string;
  mountedSkillIds?: string[];
  selectedConnectorIds?: string[];
  /** 当前用户角色（决定连接器动作是否可见/可调用） */
  role?: string;
}): Promise<ChatCapabilityCatalog> {
  const mounted = new Set(params.mountedSkillIds ?? []);
  const selectedConnectors = new Set(params.selectedConnectorIds ?? []);
  try {
    const [skills, connectors] = await Promise.all([
      prisma.skill.findMany({
        where: { workspaceId: params.workspaceId, status: "active" },
        select: { id: true, name: true, description: true, source: true },
        take: MAX_CATALOG_SKILLS * 3,
      }),
      prisma.connector.findMany({
        where: { workspaceId: params.workspaceId, status: "connected" },
        select: {
          id: true,
          name: true,
          description: true,
          category: true,
          source: true,
          requiredAutomationLevel: true,
          config: true,
        },
        take: MAX_CATALOG_CONNECTORS,
        orderBy: { updatedAt: "desc" },
      }),
    ]);

    const sourceWeight: Record<string, number> = { EXTERNAL: 0, BUILTIN: 1, CUSTOM: 2 };
    const sortedSkills = [...skills].sort((a, b) => {
      const mountedDelta = Number(mounted.has(b.id)) - Number(mounted.has(a.id));
      if (mountedDelta !== 0) return mountedDelta;
      const sourceDelta = (sourceWeight[a.source] ?? 9) - (sourceWeight[b.source] ?? 9);
      if (sourceDelta !== 0) return sourceDelta;
      return a.name.localeCompare(b.name);
    });

    const sortedConnectors = [...connectors].sort(
      (a, b) =>
        Number(selectedConnectors.has(b.id)) - Number(selectedConnectors.has(a.id)),
    );

    return {
      skills: sortedSkills.slice(0, MAX_CATALOG_SKILLS).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        source: s.source,
        mounted: mounted.has(s.id),
      })),
      connectors: sortedConnectors.map((c) => {
        const kind = inferConnectorKind({
          registryType: readRegistryType(c.config),
          name: c.name,
          category: c.category,
        });
        return {
          id: c.id,
          name: c.name,
          description: c.description,
          category: c.category,
          automationLevel: resolveAutomationLevel(
            c.requiredAutomationLevel,
            c.category,
            c.source,
          ),
          actions: canInvokeConnector(params.role, kind)
            ? resolveExecutableActions(kind, c.config)
            : [],
          selected: selectedConnectors.has(c.id),
        };
      }),
    };
  } catch (err) {
    logger.warn("[chat-capability] 能力目录构建失败（按无能力工具继续）", {
      workspaceId: params.workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { skills: [], connectors: [] };
  }
}

// ============================================================
// load_skill 工具执行面
// ============================================================

function truncateToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n\n[结果过长已截断，共 ${text.length} 字符]`;
}

/** 技能全文截断（上限 48KB，独立于连接器工具结果上限） */
function truncateSkillContent(text: string): string {
  if (text.length <= MAX_SKILL_CONTENT_CHARS) return text;
  return `${text.slice(0, MAX_SKILL_CONTENT_CHARS)}\n\n[SKILL.md 内容过长已截断，共 ${text.length} 字符]`;
}

/**
 * 按 id 加载技能/插件完整 SKILL.md（load_skill 工具）。
 *
 * 返回 JSON 字符串（永不抛错），kernel 会把它作为 role="tool" 消息追加。
 */
export async function loadChatSkill(params: {
  workspaceId: string;
  skillId: string;
}): Promise<string> {
  const skillId = params.skillId?.trim();
  if (!skillId) {
    return JSON.stringify({
      ok: false,
      errorCode: "MISSING_SKILL_ID",
      message: "缺少 skillId，必须使用能力目录中列出的 id",
    });
  }
  try {
    const skill = await prisma.skill.findFirst({
      where: { id: skillId, workspaceId: params.workspaceId, status: "active" },
      select: { id: true, name: true, description: true, source: true, skillMdContent: true },
    });
    if (!skill) {
      return JSON.stringify({
        ok: false,
        errorCode: "SKILL_NOT_FOUND",
        message: `技能不存在或未激活: ${skillId}（只能使用能力目录中的 id）`,
      });
    }
    const content = (skill.skillMdContent ?? "").trim();
    logger.info("chat.capability.skill_loaded", {
      workspaceId: params.workspaceId,
      skillId: skill.id,
      skillName: skill.name,
      contentLength: content.length,
    });
    if (!content) {
      return JSON.stringify({
        ok: true,
        skillId: skill.id,
        name: skill.name,
        source: skill.source,
        content: `（该技能没有 SKILL.md，能力简述：${skill.description}）`,
      });
    }
    return JSON.stringify({
      ok: true,
      skillId: skill.id,
      name: skill.name,
      source: skill.source,
      content: truncateSkillContent(content),
    });
  } catch (err) {
    logger.warn("[chat-capability] load_skill 失败", {
      workspaceId: params.workspaceId,
      skillId,
      error: err instanceof Error ? err.message : String(err),
    });
    return JSON.stringify({
      ok: false,
      errorCode: "SKILL_LOAD_FAILED",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

// ============================================================
// invoke_connector 工具执行面
// ============================================================

export interface InvokeChatConnectorInput {
  workspaceId: string;
  connectorId: string;
  action: string;
  params: Record<string, unknown>;
  taskId: string;
  workflowRunId: string;
  traceId: string;
  actor?: string;
  /** 当前用户角色（RBAC 门禁；缺失按 VIEWER 保守处理） */
  role?: string;
}

type RiskLevel = "low" | "medium" | "high";

function riskLevelFromAutomation(level: string): RiskLevel {
  if (level === "L3" || level === "L4") return "high";
  if (level === "L2") return "medium";
  return "low";
}

function errorResult(errorCode: string, message: string): string {
  return JSON.stringify({ ok: false, errorCode, message });
}

/** 校验（或创建）L3 连接器审批检查点 */
async function ensureConnectorApproval(params: {
  input: InvokeChatConnectorInput;
  connectorName: string;
  automationLevel: string;
}): Promise<
  | { kind: "approved"; checkpointId: string }
  | { kind: "pending"; checkpointId: string }
  | { kind: "rejected"; message: string }
> {
  const requestedId =
    typeof params.input.params.approvalCheckpointId === "string"
      ? params.input.params.approvalCheckpointId
      : undefined;

  if (requestedId) {
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId: requestedId },
    });
    if (
      !checkpoint ||
      checkpoint.workspaceId !== params.input.workspaceId ||
      (checkpoint.decision !== "approved" && checkpoint.decision !== "auto-approved") ||
      checkpoint.expiresAt.getTime() < Date.now()
    ) {
      return {
        kind: "rejected",
        message: `审批检查点无效、未通过或已过期: ${requestedId}`,
      };
    }
    return { kind: "approved", checkpointId: requestedId };
  }

  const checkpoint = await createApprovalCheckpoint({
    workspaceId: params.input.workspaceId,
    taskId: params.input.taskId,
    workflowRunId: params.input.workflowRunId,
    triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
    riskLevel: "high",
    automationLevel: "L3",
    actionSummary: `连接器调用: ${params.connectorName} → ${params.input.action}`,
    inputSnapshot: {
      connectorId: params.input.connectorId,
      connectorName: params.connectorName,
      action: params.input.action,
      automationLevel: params.automationLevel,
      traceId: params.input.traceId,
    },
    policySnapshotVersion: CHAT_CONNECTOR_POLICY_VERSION,
    expiresAt: new Date(Date.now() + CONNECTOR_APPROVAL_TTL_MS),
    creator: params.input.actor ?? "system",
  });

  if (checkpoint.decision === "approved" || checkpoint.decision === "auto-approved") {
    return { kind: "approved", checkpointId: checkpoint.checkpointId };
  }
  if (checkpoint.decision === "rejected" || checkpoint.decision === "expired") {
    return {
      kind: "rejected",
      message: `审批检查点状态为 ${checkpoint.decision}，无法执行: ${checkpoint.checkpointId}`,
    };
  }
  return { kind: "pending", checkpointId: checkpoint.checkpointId };
}

function normalizeRecipients(value: unknown): Array<{ address: string; name?: string }> {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,;，；\s]+/) : [];
  return list
    .map((item) => {
      if (typeof item === "string") return { address: item.trim() };
      if (item && typeof item === "object" && typeof (item as { address?: unknown }).address === "string") {
        const address = ((item as { address: string }).address ?? "").trim();
        const name = (item as { name?: unknown }).name;
        return typeof name === "string" ? { address, name } : { address };
      }
      return { address: "" };
    })
    .filter((r) => r.address.length > 0);
}

/** 解析邮件发件人（params.from > connector.config.fromAddress > SMTP 账号 > 环境变量） */
function resolveEmailFromAddress(
  params: Record<string, unknown>,
  config: unknown,
): string {
  const c = (config && typeof config === "object" && !Array.isArray(config)
    ? config
    : {}) as Record<string, unknown>;
  const auth = (c.auth ?? {}) as Record<string, unknown>;
  const envVars = Array.isArray(c.envVars) ? (c.envVars as Array<{ key?: unknown }>) : [];
  const envKeys = new Set(
    envVars
      .map((v) => (typeof v?.key === "string" ? v.key : ""))
      .filter((k): k is string => k.length > 0),
  );
  const envUserKey = ["EMAIL_USER", "EMAIL_SMTP_USER", "SMTP_USER"].find((k) =>
    envKeys.has(k),
  );
  const envUser = envUserKey ? process.env[envUserKey] : undefined;
  return (
    (typeof params.from === "string" && params.from.trim()) ||
    (typeof c.fromAddress === "string" && c.fromAddress.trim()) ||
    (typeof auth.user === "string" && auth.user.trim()) ||
    envUser ||
    process.env.SMTP_USER ||
    ""
  );
}

/**
 * 动作参数校验（在执行前完成，避免无效调用创建租约/审批/审计）。
 * 返回 null 表示通过，返回字符串表示用户可读的错误原因。
 */
function validateConnectorActionParams(
  kind: "http" | "email" | "github",
  params: Record<string, unknown>,
  config: unknown,
): string | null {
  if (kind === "http") {
    return typeof params.url === "string" && params.url.trim().length > 0
      ? null
      : "http.request 缺少 params.url（目标 URL 必须是公网 http/https 地址）";
  }
  if (kind === "email") {
    if (normalizeRecipients(params.to).length === 0) {
      return "email.send 缺少有效收件人 params.to";
    }
    if (typeof params.subject !== "string" || params.subject.trim().length === 0) {
      return "email.send 缺少 params.subject";
    }
    if (
      typeof params.bodyHtml !== "string" &&
      typeof params.body !== "string"
    ) {
      return "email.send 缺少 params.bodyHtml";
    }
    if (!resolveEmailFromAddress(params, config)) {
      return "email.send 缺少发件人：请在 params.from 指定，或先为连接器配置 SMTP 账号";
    }
    return null;
  }
  // github
  const repoUrl = typeof params.repoUrl === "string" ? params.repoUrl.trim() : "";
  const owner = typeof params.owner === "string" ? params.owner.trim() : "";
  const repo = typeof params.repo === "string" ? params.repo.trim() : "";
  if (!repoUrl && (!owner || !repo)) {
    return "github.fetch 需要 params.repoUrl（https://github.com/owner/repo/...）或 params.owner + params.repo";
  }
  return null;
}

/**
 * 调用连接器执行动作（invoke_connector 工具）。
 *
 * 治理链路：策略/审批门禁 → ConnectorLease（DB 落库）→ 预执行审计
 *          → 执行器（含 ActionReceipt）→ 审计结果更新。
 *
 * 返回 JSON 字符串（永不抛错），kernel 会把它作为 role="tool" 消息追加。
 */
export async function invokeChatConnector(
  input: InvokeChatConnectorInput,
): Promise<string> {
  const connectorId = input.connectorId?.trim();
  const action = input.action?.trim();
  if (!connectorId || !action) {
    return errorResult("MISSING_PARAM", "缺少 connectorId 或 action");
  }

  const connector = await prisma.connector.findFirst({
    where: { id: connectorId, workspaceId: input.workspaceId },
    select: {
      id: true,
      name: true,
      category: true,
      source: true,
      status: true,
      requiredAutomationLevel: true,
      config: true,
    },
  });
  if (!connector) {
    return errorResult("CONNECTOR_NOT_FOUND", `连接器不存在: ${connectorId}（只能使用能力目录中的 id）`);
  }
  if (connector.status !== "connected") {
    return errorResult(
      "CONNECTOR_NOT_CONNECTED",
      `连接器「${connector.name}」当前状态为 ${connector.status}，请先在连接器页完成授权/连接`,
    );
  }

  const kind = inferConnectorKind({
    registryType: readRegistryType(connector.config),
    name: connector.name,
    category: connector.category,
  });
  const supportedActions = resolveExecutableActions(kind, connector.config);
  const supportedActionNames = supportedActions.map((a) => a.name);
  if (!kind || !supportedActionNames.includes(action)) {
    return errorResult(
      "CONNECTOR_ACTION_UNSUPPORTED",
      kind === "email" && supportedActionNames.length === 0
        ? `连接器「${connector.name}」尚未配置 SMTP 发信参数（host/user/pass），请先在连接器页完成邮件通道配置`
        : kind
          ? `连接器「${connector.name}」不支持动作 ${action}；可用动作: ${supportedActionNames.join(", ") || "（暂无）"}`
          : `连接器「${connector.name}」暂未开放对话内执行通道（缺少执行器），请管理员在连接器页完成配置或改用 MCP 接入`,
    );
  }
  // 参数校验前置：无效参数不创建租约/审批/审计（避免脏 pending 审计）
  const paramsError = validateConnectorActionParams(kind, input.params, connector.config);
  if (paramsError) {
    return errorResult("MISSING_PARAM", paramsError);
  }
  // RBAC 门禁（与既有执行路由对齐，防止对话链路成为越权旁路）。
  // 顺序在「通道/动作校验」之后：无执行通道的连接器对任何角色都报
  // CONNECTOR_ACTION_UNSUPPORTED，避免给 ADMIN 误导性的权限报错。
  if (!canInvokeConnector(input.role, kind)) {
    return errorResult(
      "RBAC_DENIED",
      kind === "http"
        ? `连接器「${connector.name}」为 HTTP 外发通道，需要 ADMIN 及以上权限`
        : `调用连接器「${connector.name}」需要 MEMBER 及以上权限`,
    );
  }

  const automationLevel = resolveAutomationLevel(
    connector.requiredAutomationLevel,
    connector.category,
    connector.source,
  );
  if (automationLevel === "L4") {
    return errorResult(
      "L4_FORBIDDEN",
      `连接器「${connector.name}」为 L4 极高危动作，禁止在对话中自动执行，请前往源业务系统人工发起`,
    );
  }

  const actor = input.actor ?? "system";

  // 批量邮件（>10 收件人）按高危动作处理：必须持有已获批的 ApprovalCheckpoint，
  // 并以 acp- 前缀租约 token 传入 sendEmail（AGENTS §3.3.1 批量高危门禁）。
  const recipientCount = kind === "email" ? normalizeRecipients(input.params.to).length : 0;
  const needsBatchApproval = kind === "email" && recipientCount > BULK_EMAIL_THRESHOLD;
  const approvalLevel = needsBatchApproval && automationLevel !== "L3" ? "L3" : automationLevel;
  const requiresApproval = approvalLevel === "L3";
  let approvedCheckpointId: string | undefined;
  const riskLevel: RiskLevel = needsBatchApproval
    ? "high"
    : riskLevelFromAutomation(automationLevel);

  // ── L3：先审批（创建或校验 ApprovalCheckpoint） ──────────────────
  if (requiresApproval) {
    const approval = await ensureConnectorApproval({
      input,
      connectorName: connector.name,
      automationLevel: approvalLevel,
    });
    if (approval.kind === "rejected") {
      return errorResult("APPROVAL_INVALID", approval.message);
    }
    if (approval.kind === "pending") {
      return JSON.stringify({
        ok: true,
        status: "pending_approval",
        connectorId,
        action,
        checkpointId: approval.checkpointId,
        message: `该动作需要人工审批（L3${needsBatchApproval ? "，批量收件人超过 10 人" : ""}）。已创建审批检查点 ${approval.checkpointId}，请告知用户前往审批中心批准后重试；重试时在 params 中携带 approvalCheckpointId。`,
      });
    }
    approvedCheckpointId = approval.checkpointId;
  }

  // ── ConnectorLease（DB 落库，执行器会做回校验） ──────────────────
  let lease: ConnectorLease;
  try {
    lease = (await acquireLease({
      workspaceId: input.workspaceId,
      connectorId,
      taskId: input.taskId,
      runtimeId: "openclaw-runtime",
      scope: [kind === "email" ? "send" : kind === "github" ? "read" : "write"],
      maxRiskLevel: riskLevel,
      ttlMinutes: CONNECTOR_LEASE_TTL_MINUTES,
      traceId: input.traceId,
      policySnapshotVersion: CHAT_CONNECTOR_POLICY_VERSION,
    })) as unknown as ConnectorLease;
  } catch (err) {
    return errorResult(
      "LEASE_ACQUIRE_FAILED",
      `连接器租约获取失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ── 预执行审计（AGENTS §3.5；执行器内部还会写更细的 connector.execute） ──
  const audit = await createAuditEntry({
    actor,
    action: "connector.execute",
    targetType: "Connector",
    targetId: connectorId,
    detail: `[对话能力工具] ${connector.name} → ${action}`,
    riskLevel,
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    contextSnapshot: {
      leaseId: lease.leaseId,
      action,
      source: "chat.invoke_connector",
      taskId: input.taskId,
    },
  });

  const idempotencyKey = `idem-chat-${connectorId}-${randomUUID()}`;
  const startedAt = Date.now();

  try {
    let result: string;
    let receiptId: string | undefined;

    if (kind === "http") {
      const url = typeof input.params.url === "string" ? input.params.url.trim() : "";
      if (!url) throw new Error("http.request 缺少 params.url");
      const method =
        typeof input.params.method === "string" &&
        ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(input.params.method.toUpperCase())
          ? (input.params.method.toUpperCase() as "GET" | "POST" | "PUT" | "PATCH" | "DELETE")
          : "POST";
      const headers =
        input.params.headers && typeof input.params.headers === "object" && !Array.isArray(input.params.headers)
          ? Object.fromEntries(
              Object.entries(input.params.headers as Record<string, unknown>)
                .filter(([, v]) => typeof v === "string")
                .map(([k, v]) => [k, v as string]),
            )
          : undefined;
      const { executeHttpConnector } = await import("@/lib/server/connectors/http-connector");
      const receipt = await executeHttpConnector(
        lease,
        {
          category: "http",
          connectorId,
          url,
          method,
          headers,
          body: input.params.body ?? {},
        },
        input.workflowRunId,
        idempotencyKey,
      );
      receiptId = receipt.receiptId;
      result = truncateToolResult(JSON.stringify(receipt.response ?? receipt));
    } else if (kind === "email") {
      const to = normalizeRecipients(input.params.to);
      const subject = typeof input.params.subject === "string" ? input.params.subject.trim() : "";
      const bodyHtml =
        typeof input.params.bodyHtml === "string"
          ? input.params.bodyHtml
          : typeof input.params.body === "string"
            ? input.params.body
            : "";
      const fromAddress = resolveEmailFromAddress(input.params, connector.config);
      if (to.length === 0 || !subject || !bodyHtml || !fromAddress) {
        throw new Error("email.send 参数不完整（to/subject/bodyHtml/from）");
      }
      // 模板连接器（Email SMTP）只在 config.envVars 声明凭据，而 sendEmail 读取
      // config.host/auth。首次调用时把环境变量派生的 SMTP 配置物化进 config
      // （pass 只存 `env:KEY` 引用，不落库明文），使发信执行器可以真正建立连接。
      const smtp = resolveSmtpMaterial(connector.config);
      if (!smtp) {
        throw new Error("邮件连接器 SMTP 凭据未就绪，请先在连接器页完成邮件通道配置");
      }
      const configObj = (connector.config ?? {}) as Record<string, unknown>;
      const authObj = (configObj.auth ?? {}) as Record<string, unknown>;
      const needsMaterialize =
        typeof configObj.host !== "string" ||
        configObj.host.length === 0 ||
        typeof authObj.user !== "string" ||
        authObj.user.length === 0;
      if (needsMaterialize) {
        await prisma.connector.updateMany({
          where: { id: connectorId, workspaceId: input.workspaceId },
          data: {
            config: {
              ...configObj,
              host: smtp.host,
              port: smtp.port,
              secure: smtp.secure,
              auth: { user: smtp.user, pass: smtp.passRef },
            } as Prisma.InputJsonValue,
          },
        });
      }
      const { sendEmail } = await import("@/lib/server/connectors/email-connector");
      const sendResult = await sendEmail({
        connectorId,
        workspaceId: input.workspaceId,
        from: { address: fromAddress },
        to,
        cc: normalizeRecipients(input.params.cc),
        subject,
        bodyHtml,
        bodyText: typeof input.params.bodyText === "string" ? input.params.bodyText : undefined,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
        agentId: actor,
        // 批量邮件（>10）必须携带 acp- 审批检查点 token；普通单发不传（避免
        // email-connector 把 lease_ 前缀误判为非法 token）
        leaseToken: needsBatchApproval ? approvedCheckpointId : undefined,
      });
      if (sendResult.status !== "sent") {
        throw new Error(
          `${sendResult.errorCode ?? "EMAIL_SEND_FAILED"}: ${sendResult.errorMessage ?? "邮件发送失败"}`,
        );
      }
      receiptId = sendResult.sendId;
      result = JSON.stringify({
        sendId: sendResult.sendId,
        messageId: sendResult.messageId,
        recipientCount: to.length,
        latencyMs: sendResult.latencyMs,
      });
    } else {
      // github
      const { parseGitHubUrl, fetchGitHubRepoContents } = await import(
        "@/lib/server/connectors/github-connector"
      );
      const repoUrl = typeof input.params.repoUrl === "string" ? input.params.repoUrl.trim() : "";
      const parsed = repoUrl ? parseGitHubUrl(repoUrl) : null;
      const owner =
        parsed?.owner ??
        (typeof input.params.owner === "string" ? input.params.owner : "");
      const repo =
        parsed?.repo ?? (typeof input.params.repo === "string" ? input.params.repo : "");
      if (!owner || !repo) {
        throw new Error(
          "github.fetch 需要 params.repoUrl（https://github.com/owner/repo/...）或 params.owner + params.repo",
        );
      }
      const data = await fetchGitHubRepoContents({
        connectorId,
        workspaceId: input.workspaceId,
        repoOwner: owner,
        repoName: repo,
        branch:
          parsed?.branch ??
          (typeof input.params.branch === "string" ? input.params.branch : undefined),
        path:
          parsed?.path ??
          (typeof input.params.path === "string" ? input.params.path : undefined),
        lease,
        idempotencyKey,
        workflowRunId: input.workflowRunId,
      });
      result = truncateToolResult(
        typeof data === "string" ? data : JSON.stringify(data),
      );
    }

    await updateAuditEntry({ auditId: audit.auditId, status: "success" });
    logger.info("chat.capability.connector_invoked", {
      workspaceId: input.workspaceId,
      connectorId,
      action,
      kind,
      receiptId,
      durationMs: Date.now() - startedAt,
    });
    return JSON.stringify({
      ok: true,
      status: "executed",
      connectorId,
      action,
      receiptId,
      result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateAuditEntry({
      auditId: audit.auditId,
      status: "failed",
      detail: `[对话能力工具] ${connector.name} → ${action} 失败: ${message.slice(0, 300)}`,
    }).catch(() => {});
    logger.warn("chat.capability.connector_failed", {
      workspaceId: input.workspaceId,
      connectorId,
      action,
      kind,
      error: message,
      durationMs: Date.now() - startedAt,
    });
    return errorResult("CONNECTOR_EXECUTION_FAILED", message);
  }
}
