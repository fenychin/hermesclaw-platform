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
import { createAuditEntry, updateAuditEntry, writeAuditLog } from "@/lib/server/audit";
import { createApprovalCheckpoint } from "@/lib/server/approval";
import { ApprovalTriggerReason, AuditAction } from "@orrix/agent-os/event-contracts";
import { CUSTOM_API_KINDS } from "@/lib/server/connectors/custom-api-connector";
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
 *   - 2026-11-01：放开中文字符（\u4e00-\u9fff），支持 `/多语种翻译` 等中文技能名
 *     直接命中（此前 ASCII-only 导致中文名技能的斜杠命令永远无法解析）
 *   - 排除 URL/路径场景（`https://...`、`/api/...`）交由 DB 回查自然过滤
 *   - 去重、转小写、最多 5 个
 */
export function extractSlashSkillNames(text: string): string[] {
  if (!text) return [];
  const re =
    /(?:^|[\s，。；;、：:,])[/／]([\w\u4e00-\u9fff][\w\u4e00-\u9fff-]{0,63})(?=$|[\s，。；;、：:,])/gi;
  const names: string[] = [];
  for (const match of text.matchAll(re)) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    if (!names.includes(name)) names.push(name);
    if (names.length >= MAX_SLASH_SKILLS) break;
  }
  return names;
}

/**
 * 从用户消息中提取「引号提及」的技能名（2026-11-01 新增）。
 *
 * 背景：用户常以「使用「询盘深度分析」技能分析…」的方式点名技能（非斜杠命令）。
 * 此前该写法只把技能名当作普通文本传给模型，SKILL.md 全文从未进入 prompt ——
 * 蜂群/直答路径均无法获得技能执行规范。
 * 现将 CJK 直角引号「」内的候选名并入斜杠解析回查，回查命中才挂载（引号内
 * 普通短语不命中任何技能名，零误挂载风险），单轮上限与斜杠命令共享。
 */
export function extractQuotedSkillNames(text: string): string[] {
  if (!text) return [];
  const re = /「([^「」\n]{1,30})」/g;
  const names: string[] = [];
  for (const match of text.matchAll(re)) {
    const name = match[1]?.trim();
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
 * 这里统一去掉 `skill-` / `ft-` / `dev-` 前缀并小写，作为匹配键。
 * （dev- 前缀：本地 dev 市场安装的插件技能名 dev-<pluginId>，2026-11-01）
 */
function canonicalSkillName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/^skill-/, "")
    .replace(/^ft-/, "")
    .replace(/^dev-/, "")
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
  // 斜杠命令 + 「引号提及」两类候选合并回查（去重，共享单轮上限）
  const names = [
    ...new Set([...extractSlashSkillNames(text), ...extractQuotedSkillNames(text)]),
  ];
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
 * 2026-10-30：`zoho-mail` 独立为专属 kind（OAuth2 REST 执行器）——它此前被
 * 借道 email/SMTP 口径，但 OAuth2 型连接器没有 SMTP 三元组，导致能力目录
 * 恒报「无执行通道」（UIRR #028）。
 */
/** 对话内可执行的连接器种类（UIRR #028~#032 逐个接入；空动作种类不入此表） */
export type ChatConnectorKind =
  | "http"
  | "email"
  | "github"
  | "zoho-mail"
  | "zoho-crm"
  | "hubspot"
  | "whatsapp"
  | "alibaba-rfq"
  | "gmail"
  | "outlook"
  | "sendgrid"
  | "slack"
  | "notion"
  | "logistics"
  | "customs-data"
  | "customs-analytics"
  | "price-engine"
  | "doc-ai"
  | "crm-gateway"
  | "email-gateway";

export function inferConnectorKind(params: {
  registryType: string | null;
  name: string;
  category: string;
}): ChatConnectorKind | null {
  const rt = params.registryType?.toLowerCase() ?? "";
  if (rt === "http") return "http";
  if (rt === "zoho-mail") return "zoho-mail";
  if (rt === "zoho-crm") return "zoho-crm";
  if (rt === "hubspot") return "hubspot";
  // 2026-10-31（UIRR #031）：gmail/outlook/sendgrid 为 OAuth/ApiKey REST 型，
  // 独立专属 kind（不再借道 email/SMTP 口径——它们没有 SMTP 三元组）
  if (rt === "gmail") return "gmail";
  if (rt === "outlook") return "outlook";
  if (rt === "sendgrid") return "sendgrid";
  if (rt === "slack") return "slack";
  if (rt === "notion") return "notion";
  if (rt === "email") return "email";
  if (rt === "github") return "github";

  const haystack = `${params.name} ${params.category}`.toLowerCase();
  if (haystack.includes("github")) return "github";
  if (haystack.includes("zoho crm")) return "zoho-crm";
  if (haystack.includes("zoho mail") || haystack.includes("zoho邮箱")) return "zoho-mail";
  // 行业包连接器（registryType 为空，按名称识别；UIRR #030/#031/#032）
  if (haystack.includes("whatsapp")) return "whatsapp";
  if (haystack.includes("rfq") || haystack.includes("alibaba")) return "alibaba-rfq";
  if (haystack.includes("gmail")) return "gmail";
  if (haystack.includes("outlook") || haystack.includes("microsoft graph")) return "outlook";
  if (haystack.includes("sendgrid") || haystack.includes("群发")) return "sendgrid";
  if (haystack.includes("slack")) return "slack";
  if (haystack.includes("notion")) return "notion";
  // 自定义 API 族（#032 通用执行器）——须在通用「邮件」启发式之前命中
  if (haystack.includes("物流运费") || haystack.includes("flexport")) return "logistics";
  if (haystack.includes("关税")) return "customs-data";
  if (haystack.includes("海关数据分析")) return "customs-analytics";
  if (haystack.includes("报价计算")) return "price-engine";
  if (haystack.includes("合同解析")) return "doc-ai";
  if (haystack.includes("客户关系管理")) return "crm-gateway";
  if (haystack.includes("邮件连接器")) return "email-gateway";
  if (haystack.includes("smtp") || haystack.includes("邮件") || haystack.includes("email")) return "email";
  if (haystack.includes("webhook") || haystack.includes("http")) return "http";
  return null;
}

/** 按连接器种类生成对话内可执行动作清单（空数组 = 暂无执行通道） */
export function buildConnectorActions(kind: ChatConnectorKind | null): ChatConnectorAction[] {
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
    case "zoho-mail":
      return [
        {
          name: "zoho-mail.accounts",
          description:
            "列出已授权的 Zoho 邮箱账户（只读，用于验证连接与获取 accountId）。params: {}",
        },
        {
          name: "zoho-mail.send",
          description:
            "通过 Zoho Mail API 发送 HTML 邮件。params: { to, subject, bodyHtml, cc?, from?, accountId? }（from 缺省用 Zoho 主账户；L3 需审批）",
        },
      ];
    case "zoho-crm":
      return [
        {
          name: "zoho-crm.modules",
          description:
            "列出 Zoho CRM 可用模块（只读，用于验证授权与连通，如 Accounts/Contacts/Deals）。params: {}",
        },
      ];
    case "hubspot":
      return [
        {
          name: "hubspot.contacts",
          description:
            "拉取 HubSpot 联系人摘要（只读，用于验证授权与连通）。params: {}",
        },
      ];
    case "whatsapp":
      return [
        {
          name: "whatsapp.verify",
          description:
            "验证 WhatsApp Business 连接（只读，返回电话号码/认证名/质量评级；电话号码 ID 自动发现）。params: {}",
        },
        {
          name: "whatsapp.send",
          description:
            "发送 WhatsApp 文本消息。params: { to, message }（to 为 E.164 数字不带 +；L2 门禁随连接器声明）",
        },
      ];
    case "alibaba-rfq":
      return [
        {
          name: "alibaba-rfq.call",
          description:
            "调用 Alibaba 国际站开放平台 API（自动签名）。params: { api, apiParams?, version? }（api 名以控制台已订阅为准，如 alibaba.intl.rfq.* 系列）",
        },
      ];
    case "gmail":
      return [
        {
          name: "gmail.profile",
          description:
            "查看 Gmail 授权邮箱档案（只读，用于验证授权与连通）。params: {}",
        },
        {
          name: "gmail.send",
          description:
            "通过 Gmail API 发送 HTML 邮件。params: { to, subject, bodyHtml, cc?, from? }（from 缺省用授权邮箱；L3 需审批）",
        },
      ];
    case "outlook":
      return [
        {
          name: "outlook.profile",
          description:
            "查看 Outlook 授权邮箱档案（只读，用于验证授权与连通）。params: {}",
        },
        {
          name: "outlook.send",
          description:
            "通过 Microsoft Graph 发送 HTML 邮件。params: { to, subject, bodyHtml, cc? }（L3 需审批）",
        },
      ];
    case "sendgrid":
      return [
        {
          name: "sendgrid.verify",
          description:
            "验证 SendGrid API Key 与已验证发件人（只读）。params: {}",
        },
        {
          name: "sendgrid.send",
          description:
            "通过 SendGrid v3 API 发送 HTML 邮件。params: { to, subject, bodyHtml, from? }（from 缺省用已验证发件人）",
        },
      ];
    case "slack":
      return [
        {
          name: "slack.verify",
          description:
            "验证 Slack 工作区连接（只读，返回团队/用户/可见频道）。params: {}",
        },
        {
          name: "slack.send",
          description:
            "发送 Slack 频道消息。params: { channel, text }（channel 支持频道 ID 或 #频道名自动解析；L3 需审批）",
        },
      ];
    case "notion":
      return [
        {
          name: "notion.search",
          description:
            "检索已连接 Notion 工作空间的页面（只读验连 + 轻量检索）。params: { query? }",
        },
      ];
    case "logistics":
    case "customs-data":
    case "customs-analytics":
    case "price-engine":
    case "doc-ai":
    case "crm-gateway":
    case "email-gateway": {
      // 自定义 API 族（#032 通用执行器）：verify 端点可达性 + call 通用调用。
      // 不虚构供应商 API 路径——path 由调用方按后端文档传入。
      const label = CUSTOM_API_KINDS[kind].label;
      return [
        {
          name: `${kind}.verify`,
          description: `验证${label}服务端点可达性与鉴权（只读探测）。params: {}`,
        },
        {
          name: `${kind}.call`,
          description: `调用${label}服务端点（自动携带鉴权）。params: { path, method?, payload? }（path 以 / 开头，按后端 API 文档传入）`,
        },
      ];
    }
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
  kind: ChatConnectorKind | null,
  config: unknown,
): ChatConnectorAction[] {
  if (!kind) return [];
  if (kind === "email" && !hasSmtpConfig(config)) return [];
  // 各 REST 执行器 kind：status=connected 已由目录查询过滤（凭据就绪由执行期校验），
  // 直接给出动作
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
  kind: ChatConnectorKind | null,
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

    // 2026-11-08 修复：自定义 API 族（logistics/customs/price-engine 等）在行业包里
    // 只是 stub，status=connected 不代表端点/鉴权已配置。旧实现无论是否配置都向模型
    // 宣告 logistics.verify/call 可执行，导致模型调用后在 1s 内失败（用户看到红色失败节点）。
    // 这里先批量取 ConnectorSetup，再按「加密凭据存在 或 env 齐备」判定就绪；
    // 未就绪的连接器保留在目录中但清空 actions 并标注 unavailableReason，让模型如实引导配置。
    const connectorKinds = new Map(
      sortedConnectors.map((c) => [
        c.id,
        inferConnectorKind({
          registryType: readRegistryType(c.config),
          name: c.name,
          category: c.category,
        }),
      ]),
    );
    const customApiIds = sortedConnectors
      .filter((c) => {
        const kind = connectorKinds.get(c.id);
        return Boolean(kind && kind in CUSTOM_API_KINDS);
      })
      .map((c) => c.id);
    const configuredSetupIds = new Set<string>();
    if (customApiIds.length > 0) {
      try {
        const setups = await prisma.connectorSetup.findMany({
          where: {
            workspaceId: params.workspaceId,
            connectorId: { in: customApiIds },
          },
          select: { connectorId: true, encryptedCredentials: true },
        });
        for (const s of setups) {
          if (s.encryptedCredentials && s.encryptedCredentials.trim()) {
            configuredSetupIds.add(s.connectorId);
          }
        }
      } catch (setupErr) {
        logger.warn("[chat-capability] ConnectorSetup 就绪检查失败（按未配置处理）", {
          workspaceId: params.workspaceId,
          error: setupErr instanceof Error ? setupErr.message : String(setupErr),
        });
      }
    }

    const isCustomApiConfigured = (
      kind: ChatConnectorKind,
      connectorId: string,
    ): boolean => {
      if (configuredSetupIds.has(connectorId)) return true;
      const descriptor = CUSTOM_API_KINDS[kind as keyof typeof CUSTOM_API_KINDS];
      if (!descriptor) return false;
      if (!process.env[descriptor.baseEnvVar]?.trim()) return false;
      return descriptor.authEnvKeys.some((key) => Boolean(process.env[key]?.trim()));
    };

    return {
      skills: sortedSkills.slice(0, MAX_CATALOG_SKILLS).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        source: s.source,
        mounted: mounted.has(s.id),
      })),
      connectors: sortedConnectors.map((c) => {
        const kind = connectorKinds.get(c.id) ?? null;
        const canInvoke = canInvokeConnector(params.role, kind);
        let actions = canInvoke ? resolveExecutableActions(kind, c.config) : [];
        let unavailableReason: string | undefined;
        if (!kind) {
          unavailableReason = "该连接器类型暂未接入对话内执行通道";
        } else if (!canInvoke) {
          unavailableReason = "当前账号权限不足，暂不可调用该连接器";
        } else if (kind in CUSTOM_API_KINDS && !isCustomApiConfigured(kind, c.id)) {
          actions = [];
          unavailableReason = "服务端点或鉴权未配置，请先在连接器页完成配置";
        } else if (actions.length === 0) {
          unavailableReason =
            kind === "email"
              ? "邮件发信参数未配置，请先在连接器页完成 SMTP 配置"
              : "该类型暂未接入对话内执行通道";
        }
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
          actions,
          unavailableReason,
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

/**
 * 校验（或复用/创建）L3 连接器审批检查点。
 * 复用语义见函数体内 2026-10-31 注释（修复「反复需要审批多次」）。
 */
export async function ensureConnectorApproval(params: {
  input: InvokeChatConnectorInput;
  connectorName: string;
  automationLevel: string;
}): Promise<
  | { kind: "approved"; checkpointId: string; reused?: boolean }
  | { kind: "pending"; checkpointId: string; reused?: boolean }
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

  // ── 2026-10-31 自动复用（修复「反复需要审批多次」）──
  // 每轮对话都是新 chat run，模型跨轮可能不携带旧 checkpointId；未携带时按
  // (workspaceId + 确定性 actionSummary + policySnapshotVersion) 查找有效期内
  // 的既有检查点：已批准 → 直接放行（写 approval.verified 对账审计，§3.5）；
  // 待审批 → 复用同一编号，不再重复创建 pending 垃圾单。
  const actionSummary = `连接器调用: ${params.connectorName} → ${params.input.action}`;
  const existing = await prisma.approvalCheckpoint.findFirst({
    where: {
      workspaceId: params.input.workspaceId,
      actionSummary,
      // 2026-10-31 自审：连接器名不唯一（同名多实例）——必须按 connectorId 精确匹配，
      // 否则 A 实例的已批准检查点会被 B 实例复用（跨连接器审批旁路）
      inputSnapshot: { path: ["connectorId"], equals: params.input.connectorId },
      policySnapshotVersion: CHAT_CONNECTOR_POLICY_VERSION,
      decision: { in: ["approved", "auto-approved", "pending"] },
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    if (existing.decision === "pending") {
      return { kind: "pending", checkpointId: existing.checkpointId, reused: true };
    }
    // §3.5 审批-租约-执行可追溯链条：复用已批准检查点须写 approval.verified 对账审计
    void writeAuditLog({
      actor: params.input.actor ?? "system",
      action: AuditAction.APPROVAL_VERIFIED,
      targetType: "approval",
      targetId: existing.checkpointId,
      riskLevel: "medium",
      workspaceId: params.input.workspaceId,
      workflowRunId: params.input.workflowRunId,
      detail: `对话内连接器动作复用已批准检查点（有效期内）：${actionSummary}`,
      contextSnapshot: {
        connectorId: params.input.connectorId,
        action: params.input.action,
      },
    }).catch(() => {});
    return { kind: "approved", checkpointId: existing.checkpointId, reused: true };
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
    .map((r) => ({
      // 2026-10-31 自审：剔除控制字符（CRLF 头注入 / MIME 注入防线）
      address: r.address.replace(/[\r\n\x00-\x1f\x7f]/g, ""),
      name: r.name?.replace(/[\r\n\x00-\x1f\x7f]/g, ""),
    }))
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
  kind: ChatConnectorKind,
  action: string,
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
  if (kind === "zoho-mail") {
    // 只读验连动作：无需参数
    if (action === "zoho-mail.accounts") return null;
    if (normalizeRecipients(params.to).length === 0) {
      return "zoho-mail.send 缺少有效收件人 params.to";
    }
    if (typeof params.subject !== "string" || params.subject.trim().length === 0) {
      return "zoho-mail.send 缺少 params.subject";
    }
    if (typeof params.bodyHtml !== "string" && typeof params.body !== "string") {
      return "zoho-mail.send 缺少 params.bodyHtml";
    }
    // from 缺省自动取 Zoho 主账户邮箱，不强制
    return null;
  }
  if (kind === "zoho-crm") {
    // zoho-crm.modules：只读验连，无需参数（后续写动作在此扩展校验）
    return null;
  }
  if (kind === "hubspot") {
    // hubspot.contacts：只读验连，无需参数
    return null;
  }
  if (kind === "whatsapp") {
    if (action === "whatsapp.verify") return null;
    // whatsapp.send
    if (typeof params.to !== "string" || params.to.replace(/[^\d]/g, "").length < 8) {
      return "whatsapp.send 缺少有效收件人号码 params.to（E.164 数字，不带 +）";
    }
    if (typeof params.message !== "string" || params.message.trim().length === 0) {
      return "whatsapp.send 缺少 params.message";
    }
    return null;
  }
  if (kind === "alibaba-rfq") {
    // alibaba-rfq.call：api 名必填
    if (typeof params.api !== "string" || params.api.trim().length === 0) {
      return "alibaba-rfq.call 缺少 params.api（开放平台 API 名，以控制台已订阅为准）";
    }
    return null;
  }
  if (kind === "notion") {
    // notion.search：只读验连/检索动作，query 可选（hubspot/zoho-crm 分支已在上方处理）
    return null;
  }
  if (kind === "gmail") {
    if (action === "gmail.profile") return null;
    if (normalizeRecipients(params.to).length === 0) return "gmail.send 缺少有效收件人 params.to";
    if (typeof params.subject !== "string" || params.subject.trim().length === 0) return "gmail.send 缺少 params.subject";
    if (typeof params.bodyHtml !== "string" && typeof params.body !== "string") return "gmail.send 缺少 params.bodyHtml";
    // from 缺省取授权邮箱，不强制
    return null;
  }
  if (kind === "outlook") {
    if (action === "outlook.profile") return null;
    if (normalizeRecipients(params.to).length === 0) return "outlook.send 缺少有效收件人 params.to";
    if (typeof params.subject !== "string" || params.subject.trim().length === 0) return "outlook.send 缺少 params.subject";
    if (typeof params.bodyHtml !== "string" && typeof params.body !== "string") return "outlook.send 缺少 params.bodyHtml";
    return null;
  }
  if (kind === "sendgrid") {
    if (action === "sendgrid.verify") return null;
    if (normalizeRecipients(params.to).length === 0) return "sendgrid.send 缺少有效收件人 params.to";
    if (typeof params.subject !== "string" || params.subject.trim().length === 0) return "sendgrid.send 缺少 params.subject";
    if (typeof params.bodyHtml !== "string" && typeof params.body !== "string") return "sendgrid.send 缺少 params.bodyHtml";
    // from 缺省取配置/已验证发件人，不强制
    return null;
  }
  if (kind === "slack") {
    if (action === "slack.verify") return null;
    if (typeof params.channel !== "string" || params.channel.trim().length === 0) return "slack.send 缺少 params.channel（频道 ID 或 #频道名）";
    if (typeof params.text !== "string" || params.text.trim().length === 0) return "slack.send 缺少 params.text";
    return null;
  }
  if (kind in CUSTOM_API_KINDS) {
    // 自定义 API 族：verify 无参；call 须带以 / 开头的 path
    if (action.endsWith(".verify")) return null;
    if (typeof params.path !== "string" || !params.path.trim().startsWith("/")) {
      return `${action} 缺少有效 params.path（须以 / 开头，按后端 API 文档传入）`;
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
    // email 无 SMTP 配置时区分凭据类型：OAuth2 API 型（Gmail/Outlook 等模板）不是
    // 「未配置」，是暂无 SMTP 通道——避免误导用户去重复授权（UIRR #028）
    const emailNoSmtpHint =
      kind === "email" && supportedActionNames.length === 0
        ? (connector.config as Record<string, unknown> | null)?.credentialKind === "oauth2"
          ? `连接器「${connector.name}」已授权（OAuth2 API 型），但暂未接入对话内执行通道（对话内邮件通道目前仅支持 SMTP 发信口径）；可改用 MCP 接入`
          : `连接器「${connector.name}」尚未配置 SMTP 发信参数（host/user/pass），请先在连接器页完成邮件通道配置`
        : null;
    return errorResult(
      "CONNECTOR_ACTION_UNSUPPORTED",
      emailNoSmtpHint ??
        (kind
          ? `连接器「${connector.name}」不支持动作 ${action}；可用动作: ${supportedActionNames.join(", ") || "（暂无）"}`
          : `连接器「${connector.name}」暂未开放对话内执行通道（缺少执行器），请管理员在连接器页完成配置或改用 MCP 接入`),
    );
  }
  // 参数校验前置：无效参数不创建租约/审批/审计（避免脏 pending 审计）
  const paramsError = validateConnectorActionParams(kind, action, input.params, connector.config);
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
      const pendingNote = approval.reused
        ? `该动作已存在待审批检查点 ${approval.checkpointId}（未重复创建），请告知用户前往审批中心批准该编号后重试；重试时按能力调用协议在 params 中携带此审批编号。`
        : `该动作需要人工审批（L3${needsBatchApproval ? "，批量收件人超过 10 人" : ""}）。已创建审批检查点 ${approval.checkpointId}，请告知用户前往审批中心批准该编号后重试；重试时按能力调用协议在 params 中携带此审批编号。`;
      return JSON.stringify({
        ok: true,
        status: "pending_approval",
        connectorId,
        action,
        checkpointId: approval.checkpointId,
        reused: approval.reused === true,
        message: pendingNote,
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
      scope: [
        kind === "email" ||
        kind === "zoho-mail" ||
        action === "whatsapp.send" ||
        action === "gmail.send" ||
        action === "outlook.send" ||
        action === "sendgrid.send" ||
        action === "slack.send"
          ? "send"
          : kind === "http" || (kind in CUSTOM_API_KINDS && action.endsWith(".call"))
            ? "write"
            : "read",
      ],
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
    } else if (kind === "zoho-mail") {
      // Zoho Mail OAuth2 REST 执行器（UIRR #028）：accounts 只读验连 / send 发信。
      // token 解密/401 自动刷新/回执/结果审计均在执行器内部完成。
      const { listZohoMailAccounts, sendZohoMail } = await import(
        "@/lib/server/connectors/zoho-mail-connector"
      );
      if (action === "zoho-mail.accounts") {
        const data = await listZohoMailAccounts({
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const subject =
          typeof input.params.subject === "string" ? input.params.subject.trim() : "";
        const bodyHtml =
          typeof input.params.bodyHtml === "string"
            ? input.params.bodyHtml
            : typeof input.params.body === "string"
              ? input.params.body
              : "";
        const sendResult = await sendZohoMail({
          workspaceId: input.workspaceId,
          connectorId,
          to: normalizeRecipients(input.params.to),
          cc: normalizeRecipients(input.params.cc),
          subject,
          bodyHtml,
          from: typeof input.params.from === "string" ? input.params.from : undefined,
          accountId:
            typeof input.params.accountId === "string" ? input.params.accountId : undefined,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          actor,
        });
        receiptId = sendResult.receiptId;
        result = JSON.stringify({
          accountId: sendResult.accountId,
          fromAddress: sendResult.fromAddress,
          recipientCount: sendResult.recipientCount,
          messageId: sendResult.messageId,
          latencyMs: sendResult.latencyMs,
        });
      }
    } else if (kind === "zoho-crm") {
      // Zoho CRM OAuth2 REST 执行器（UIRR #029）：modules 只读验连。
      const { listZohoCrmModules } = await import(
        "@/lib/server/connectors/zoho-crm-connector"
      );
      const data = await listZohoCrmModules({
        workspaceId: input.workspaceId,
        connectorId,
        lease,
        idempotencyKey,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
      });
      result = truncateToolResult(JSON.stringify(data));
    } else if (kind === "hubspot") {
      // HubSpot OAuth2 REST 执行器（UIRR #030）：contacts 只读验连
      const { listHubSpotContacts } = await import(
        "@/lib/server/connectors/hubspot-connector"
      );
      const data = await listHubSpotContacts({
        workspaceId: input.workspaceId,
        connectorId,
        lease,
        idempotencyKey,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
      });
      result = truncateToolResult(JSON.stringify(data));
    } else if (kind === "whatsapp") {
      // WhatsApp Cloud API 执行器（UIRR #030）：verify 只读验连 / send 文本消息
      if (action === "whatsapp.verify") {
        const { verifyWhatsAppConnection } = await import(
          "@/lib/server/connectors/whatsapp-connector"
        );
        const data = await verifyWhatsAppConnection({
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const { sendWhatsAppMessage } = await import(
          "@/lib/server/connectors/whatsapp-connector"
        );
        const sendResult = await sendWhatsAppMessage({
          workspaceId: input.workspaceId,
          connectorId,
          to: typeof input.params.to === "string" ? input.params.to : "",
          message: typeof input.params.message === "string" ? input.params.message : "",
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          actor,
        });
        receiptId = sendResult.receiptId;
        result = JSON.stringify({
          phoneNumberId: sendResult.phoneNumberId,
          to: sendResult.to,
          messageId: sendResult.messageId,
          latencyMs: sendResult.latencyMs,
        });
      }
    } else if (kind === "alibaba-rfq") {
      // Alibaba 国际站开放平台执行器（UIRR #030）：签名网关通用调用
      const { callAlibabaRfqApi } = await import(
        "@/lib/server/connectors/alibaba-rfq-connector"
      );
      const apiParams: Record<string, string> = {};
      if (input.params.apiParams && typeof input.params.apiParams === "object" && !Array.isArray(input.params.apiParams)) {
        for (const [k, v] of Object.entries(input.params.apiParams as Record<string, unknown>)) {
          if (typeof v === "string" || typeof v === "number") apiParams[k] = String(v);
        }
      }
      const data = await callAlibabaRfqApi({
        workspaceId: input.workspaceId,
        connectorId,
        api: typeof input.params.api === "string" ? input.params.api : "",
        version: typeof input.params.version === "string" ? input.params.version : undefined,
        apiParams,
        lease,
        idempotencyKey,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
      });
      result = truncateToolResult(JSON.stringify(data));
    } else if (kind === "gmail") {
      // Gmail REST 执行器（UIRR #031）：profile 只读验连 / send 发信
      const { getGmailProfile, sendGmailMessage } = await import(
        "@/lib/server/connectors/gmail-connector"
      );
      if (action === "gmail.profile") {
        const data = await getGmailProfile({
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const subject = typeof input.params.subject === "string" ? input.params.subject : "";
        const bodyHtml =
          typeof input.params.bodyHtml === "string"
            ? input.params.bodyHtml
            : typeof input.params.body === "string"
              ? input.params.body
              : "";
        const sendResult = await sendGmailMessage({
          workspaceId: input.workspaceId,
          connectorId,
          to: normalizeRecipients(input.params.to),
          cc: normalizeRecipients(input.params.cc),
          subject,
          bodyHtml,
          from: typeof input.params.from === "string" ? input.params.from : undefined,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          actor,
        });
        receiptId = sendResult.receiptId;
        result = JSON.stringify({
          fromAddress: sendResult.fromAddress,
          recipientCount: sendResult.recipientCount,
          messageId: sendResult.messageId,
          latencyMs: sendResult.latencyMs,
        });
      }
    } else if (kind === "outlook") {
      // Outlook Graph 执行器（UIRR #031）：profile 只读验连 / send 发信
      const { getOutlookProfile, sendOutlookMessage } = await import(
        "@/lib/server/connectors/outlook-connector"
      );
      if (action === "outlook.profile") {
        const data = await getOutlookProfile({
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const subject = typeof input.params.subject === "string" ? input.params.subject : "";
        const bodyHtml =
          typeof input.params.bodyHtml === "string"
            ? input.params.bodyHtml
            : typeof input.params.body === "string"
              ? input.params.body
              : "";
        const sendResult = await sendOutlookMessage({
          workspaceId: input.workspaceId,
          connectorId,
          to: normalizeRecipients(input.params.to),
          cc: normalizeRecipients(input.params.cc),
          subject,
          bodyHtml,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          actor,
        });
        receiptId = sendResult.receiptId;
        result = JSON.stringify({
          recipientCount: sendResult.recipientCount,
          latencyMs: sendResult.latencyMs,
        });
      }
    } else if (kind === "sendgrid") {
      // SendGrid v3 执行器（UIRR #031）：verify 只读验连 / send 发信
      const { verifySendGridConnection, sendSendGridMessage } = await import(
        "@/lib/server/connectors/sendgrid-connector"
      );
      if (action === "sendgrid.verify") {
        const data = await verifySendGridConnection({
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const subject = typeof input.params.subject === "string" ? input.params.subject : "";
        const bodyHtml =
          typeof input.params.bodyHtml === "string"
            ? input.params.bodyHtml
            : typeof input.params.body === "string"
              ? input.params.body
              : "";
        const sendResult = await sendSendGridMessage({
          workspaceId: input.workspaceId,
          connectorId,
          to: normalizeRecipients(input.params.to),
          subject,
          bodyHtml,
          from: typeof input.params.from === "string" ? input.params.from : undefined,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          actor,
        });
        receiptId = sendResult.receiptId;
        result = JSON.stringify({
          fromAddress: sendResult.fromAddress,
          recipientCount: sendResult.recipientCount,
          latencyMs: sendResult.latencyMs,
        });
      }
    } else if (kind === "slack") {
      // Slack Web API 执行器（UIRR #031）：verify 只读验连 / send 频道消息
      const { verifySlackConnection, sendSlackMessage } = await import(
        "@/lib/server/connectors/slack-connector"
      );
      if (action === "slack.verify") {
        const data = await verifySlackConnection({
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const sendResult = await sendSlackMessage({
          workspaceId: input.workspaceId,
          connectorId,
          channel: typeof input.params.channel === "string" ? input.params.channel : "",
          text: typeof input.params.text === "string" ? input.params.text : "",
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
          actor,
        });
        receiptId = sendResult.receiptId;
        result = JSON.stringify({
          channel: sendResult.channel,
          messageId: sendResult.messageId,
          latencyMs: sendResult.latencyMs,
        });
      }
    } else if (kind === "notion") {
      // Notion API 执行器（UIRR #031）：search 只读检索/验连
      const { searchNotion } = await import("@/lib/server/connectors/notion-connector");
      const data = await searchNotion({
        workspaceId: input.workspaceId,
        connectorId,
        query: typeof input.params.query === "string" ? input.params.query : undefined,
        lease,
        idempotencyKey,
        workflowRunId: input.workflowRunId,
        traceId: input.traceId,
      });
      result = truncateToolResult(JSON.stringify(data));
    } else if (kind in CUSTOM_API_KINDS) {
      // 自定义 API 族通用执行器（UIRR #032）：verify 可达性探测 / call 通用调用
      const customKind = kind as keyof typeof CUSTOM_API_KINDS;
      const { verifyCustomApi, callCustomApi } = await import(
        "@/lib/server/connectors/custom-api-connector"
      );
      if (action.endsWith(".verify")) {
        const data = await verifyCustomApi(customKind, {
          workspaceId: input.workspaceId,
          connectorId,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      } else {
        const payload: Record<string, unknown> = {};
        if (input.params.payload && typeof input.params.payload === "object" && !Array.isArray(input.params.payload)) {
          Object.assign(payload, input.params.payload);
        }
        const data = await callCustomApi(customKind, {
          workspaceId: input.workspaceId,
          connectorId,
          path: typeof input.params.path === "string" ? input.params.path : "",
          method: input.params.method === "GET" ? "GET" : "POST",
          payload,
          lease,
          idempotencyKey,
          workflowRunId: input.workflowRunId,
          traceId: input.traceId,
        });
        result = truncateToolResult(JSON.stringify(data));
      }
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
    // 自定义 API 族的未配置错误包含环境变量名（如 FLEXPORT_BASE_URL），
    // 按 AGENTS §6.7 不得回传对话输出；对用户改为可执行的配置指引。
    const isCustomApiConfigError =
      Boolean(kind && kind in CUSTOM_API_KINDS) &&
      /端点未配置|鉴权未配置/.test(message);
    const userMessage = isCustomApiConfigError
      ? `连接器「${connector.name}」尚未完成服务端点或鉴权配置，请在连接器页完成配置后重试`
      : message;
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
    return errorResult(
      isCustomApiConfigError ? "CONNECTOR_NOT_CONFIGURED" : "CONNECTOR_EXECUTION_FAILED",
      userMessage,
    );
  }
}
