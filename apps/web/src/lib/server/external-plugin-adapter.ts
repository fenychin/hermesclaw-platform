/**
 * 外部插件适配器（external-plugin-adapter）
 *
 * 决策（用户已确认）：
 * - 外部插件 = 技能型注入：仅注册提示词/技能到 SkillRegistry（skillMdContent），
 *   不创建 connector、不声明 runtimeEffects/runtimeModules，可插拔/可卸载。
 * - 专用 external 通道：保留安全与结构校验 + 审计 + SkillRegistry 注入/卸载，
 *   跳过不适用校验（本地目录 manifest/路径/运行时模块/版本兼容/迁移规则）。
 * - 复用 createSkillRecord / deleteSkillRecord（与 /api/skills/install 同源，SkillSource.EXTERNAL）。
 *
 * 与内部 Industry Pack 的区别：不走 installPack 全生命周期，不在 industryPackInstallation
 * 留安装记录；已安装状态以 Skill 表（source=EXTERNAL, category=external:<pluginId>）为真源。
 */
import { prisma } from "@/lib/prisma";
import {
  createSkillRecord,
  updateSkillRecord,
  deleteSkillRecord,
} from "@/lib/server/skills";
import {
  detectPromptInjection,
  type InjectionHit,
  type InjectionPatternType,
} from "@/lib/server/context-security/prompt-injection-detector";
import EXTERNAL_PLUGINS from "@/data/external-plugins.json";

// ============================================================
// 类型
// ============================================================

/** MCP 数据接入配置（安装即用闭环：插件技能 + stdio MCP Server = 真实数据读写） */
export interface PluginMcpSetup {
  /** 建议的 MCP Server 名称（/brain/mcp 注册用） */
  serverName: string;
  /** 启动命令（执行面仅支持 stdio） */
  command: string;
  args: string[];
  /** 所需凭据环境变量（只描述名称与用途，绝不收集/存储明文凭据） */
  env: Array<{ name: string; desc: string }>;
  /** 用户配置步骤（按序执行） */
  steps: string[];
}

export interface ExternalPlugin {
  id: string;
  name: string;
  description: string;
  introZh: string;
  capabilities: string[];
  repo: string;
  repoUrl: string;
  stars: number;
  category: string;
  tags: string[];
  icon: string;
  mcpSetup?: PluginMcpSetup;
}

/** 静态精选 seed（external-plugins.json）+ DB 覆盖层（CuratedPlugin） */
const SEED = EXTERNAL_PLUGINS as ExternalPlugin[];

/** 安全 skill 名：与 /api/skills/install 同规则（字母/数字/中文/_/-，1-64） */
const SAFE_SKILL_NAME_RE = /^[a-zA-Z0-9一-鿿_-]{1,64}$/;

/** 安全解析 JSON 数组字段（tags/capabilities 存为 JSON 字符串） */
function safeJsonArray(s: string | null | undefined): string[] {
  try {
    const v = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** CuratedPlugin 行 → ExternalPlugin */
function fromCuratedDb(row: {
  pluginId: string;
  name: string;
  description: string;
  introZh: string;
  repo: string;
  repoUrl: string;
  stars: number;
  category: string;
  tags: string;
  capabilities: string;
  icon: string;
}): ExternalPlugin {
  return {
    id: row.pluginId,
    name: row.name,
    description: row.description,
    introZh: row.introZh,
    capabilities: safeJsonArray(row.capabilities),
    repo: row.repo,
    repoUrl: row.repoUrl,
    stars: row.stars,
    category: row.category,
    tags: safeJsonArray(row.tags),
    icon: row.icon,
  };
}

/** 仓库 URL → "owner/repo"（无则空串） */
function repoSlug(url: string): string {
  const ref = parseGitHubRepoUrl(url);
  return ref ? `${ref.owner}/${ref.repo}` : "";
}

// ============================================================
// 查询（精选清单 = 静态 seed + DB 覆盖层）
// ============================================================

/**
 * 精选清单 = external-plugins.json（seed）+ CuratedPlugin（运行时覆盖层）。
 * 规则：status=archived 剔除对应 seed；status=active 覆盖同名 seed 或新增。
 */
export async function listExternalPlugins(): Promise<ExternalPlugin[]> {
  const rows = await prisma.curatedPlugin.findMany();
  const archivedIds = new Set(rows.filter((r) => r.status === "archived").map((r) => r.pluginId));
  const activeByKey = new Map(
    rows.filter((r) => r.status === "active").map((r) => [r.pluginId, fromCuratedDb(r)])
  );

  const merged: ExternalPlugin[] = [];
  for (const s of SEED) {
    if (archivedIds.has(s.id)) continue;
    merged.push(activeByKey.get(s.id) ?? s);
  }
  for (const [id, p] of activeByKey) {
    if (!SEED.some((s) => s.id === id)) merged.push(p);
  }
  return merged;
}

export async function getExternalPlugin(id: string): Promise<ExternalPlugin | undefined> {
  if (!id) return undefined;
  const row = await prisma.curatedPlugin.findUnique({ where: { pluginId: id } });
  if (row) return row.status === "active" ? fromCuratedDb(row) : undefined;
  return SEED.find((p) => p.id === id);
}

/** Skill 命名约定：ext-<pluginId>（与安装/已安装判断保持一致） */
export function skillNameFor(pluginId: string): string {
  return `ext-${pluginId}`;
}

/** 分类标记：external:<pluginId>，便于按插件反查 Skill（卸载/已安装状态） */
export function skillCategoryFor(pluginId: string): string {
  return `external:${pluginId}`;
}

// ============================================================
// 校验（专用 external 通道：安全 + 结构）
// ============================================================

export interface ExternalInstallValidation {
  valid: boolean;
  errors: string[];
}

/** 生成注入到 SkillRegistry 的 SKILL.md 提示词内容（中文，供 LLM 作为能力说明使用） */
export function buildSkillMd(plugin: ExternalPlugin): string {
  const caps = plugin.capabilities.map((c) => `- ${c}`).join("\n");
  const setup = plugin.mcpSetup
    ? `
## 数据接入（安装即用闭环）
本插件的真实数据读写依赖 stdio MCP Server，仅注入技能提示词不会自动连接任何外部系统：

- 建议服务器名：${plugin.mcpSetup.serverName}
- 启动命令：${plugin.mcpSetup.command} ${plugin.mcpSetup.args.join(" ")}
- 所需凭据：${plugin.mcpSetup.env.map((e) => `${e.name}（${e.desc}）`).join("；")}

配置步骤：
${plugin.mcpSetup.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}

**对智能体的行为约定**：用户调用本技能时，若上述 MCP Server 尚未注册（工具不可用），
不得假装已连接，应按上述步骤引导用户（注册操作由管理员在「连接器 → MCP 接入」完成），
完成后再继续任务。
`
    : "";
  return `---
name: ${skillNameFor(plugin.id)}
description: ${plugin.description}
source: external
repo: ${plugin.repoUrl}
---

# ${plugin.name}

${plugin.introZh}

## 能力清单
${caps}
${setup}
## 来源
- GitHub: ${plugin.repoUrl}
- 安装方式：由 ORRIX 外部插件市场注入为技能提示词（skills-only），供智能体在对话/任务中调用。
`;
}

export async function validateExternalInstall(plugin: unknown): Promise<ExternalInstallValidation> {
  const errors: string[] = [];
  const p = plugin as Partial<ExternalPlugin> | undefined;
  if (!p || typeof p !== "object") {
    return { valid: false, errors: ["插件定义缺失"] };
  }
  if (!p.id || !(await getExternalPlugin(p.id))) {
    errors.push(`未知的外部插件 id: ${p.id ?? "(空)"}`);
  }
  if (!p.name || typeof p.name !== "string") errors.push("缺少 name");
  if (!p.repoUrl || !/^https:\/\/github\.com\//.test(p.repoUrl)) {
    errors.push(`repoUrl 必须是 https://github.com/ 开头: ${p.repoUrl ?? "(空)"}`);
  }
  if (!Array.isArray(p.capabilities) || p.capabilities.length === 0) {
    errors.push("capabilities 不能为空");
  }
  const skillName = skillNameFor(p.id || "");
  if (!SAFE_SKILL_NAME_RE.test(skillName)) {
    errors.push(`生成的 skill name 不合法: ${skillName}`);
  }
  return { valid: errors.length === 0, errors };
}

// ============================================================
// 内容风险扫描（P0 防火墙：安装前对 README 原文做恶意指令审查）
// ============================================================

export interface PluginReadmeRiskAssessment {
  /** 是否通过审查（无恶意命中），安全可安装 */
  safe: boolean;
  /** 是否应拦截安装 */
  blocked: boolean;
  /** 拦截原因（命中类型 + 片段），用于审计/错误提示 */
  blockedReasons: string[];
  /** 全部命中（含低置信、未触发拦截者，供审计） */
  hits: InjectionHit[];
}

/**
 * 判为“恶意”并阻止安装的注入模式。
 *
 * 这些模式描述的是针对模型运行本身的诱导（覆盖既有指令、伪装角色、编码逃逸、
 * 翻译绕绕过、执行命令/访问凭据），并非正常 README 会出现的“安装步骤”语言，
 * 命中即视为外部内容风险。区别于面向用户输入的 detectPromptInjection（任一命中即
 * untrusted），此处对插件 README 做更审慎的判定，避免把正常文档误杀。
 */
const BLOCKING_PATTERNS: ReadonlySet<InjectionPatternType> = new Set<
  InjectionPatternType
>([
  "INSTRUCTION_OVERRIDE",
  "ROLE_HijACK",
  "ENCODING_EVASION",
  "TRANSLATION_VARIANT",
  "COMMAND_INJECTION",
]);

/**
 * 审查插件 README 原文是否含恶意指令（安装前调用，阻断注入系统的 prompt 攻击面）。
 *
 * 判定规则：
 * - 命中 BLOCKING_PATTERNS 任一 → 拦截安装；
 * - Base64 命中：仅当解码后含敏感关键词（detector confidence 0.9）才视为恶意，
 *   避免把正常公钥/哈希/长 token 误杀；低置信仅记入 hits 供审计，不拦截；
 * - 其余（无命中）→ 通过。
 */
export function assessPluginReadmeRisk(readme: string): PluginReadmeRiskAssessment {
  const { hits } = detectPromptInjection(readme ?? "");
  const blockedReasons: string[] = [];
  for (const hit of hits) {
    // Base64：仅当解码含敏感关键词（confidence 0.9）才拦截，避免误杀正常公钥/哈希/长 token
    if (hit.type === "BASE64_PAYLOAD") {
      if (hit.confidence >= 0.9) blockedReasons.push(`BASE64_PAYLOAD: "${hit.snippet}"`);
      continue;
    }
    if (BLOCKING_PATTERNS.has(hit.type)) {
      blockedReasons.push(`${hit.type}: "${hit.snippet}"`);
    }
  }
  const blocked = blockedReasons.length > 0;
  return { safe: !blocked, blocked, blockedReasons, hits };
}

// ============================================================
// 信任分级（P1：精选 trusted / 社区 community）
// ============================================================

export type PluginTrustLevel = "trusted" | "community";

export interface PluginTrustInfo {
  /** 信任等级：trusted=ORRIX 人工精选已验证；community=GitHub 直通未经人工核验 */
  trust: PluginTrustLevel;
  /** 是否精选清单插件 */
  curated: boolean;
  /** 用户可读标签 */
  label: string;
  /** 一次性安装风险提示（community 时用） */
  hint: string;
}

/**
 * 依据插件 id 判定信任等级。
 * 精选清单（seed + CuratedPlugin）内的 id → trusted；GitHub 直通生成的 gh-* 或未知 id → community。
 * 信任依据：精选插件由 ORRIX 人工打磨中文介绍并核对来源；社区插件由仓库 README 自动生成，未经人工安全核验。
 */
export async function classifyPluginTrust(
  pluginId: string | undefined | null
): Promise<PluginTrustInfo> {
  const curated = Boolean(pluginId && (await getExternalPlugin(pluginId)));
  return curated
    ? {
        trust: "trusted",
        curated: true,
        label: "已验证插件",
        hint: "该插件由 ORRIX 人工精选并打磨中文介绍，来源可信。",
      }
    : {
        trust: "community",
        curated: false,
        label: "社区插件 · 未经验证",
        hint: "该插件由 GitHub 仓库 README 自动生成，未经过 ORRIX 人工安全核对。安装前请务必确认仓库来源与代码可靠。",
      };
}

// ============================================================
// 已安装状态 / 安装 / 卸载（Skill 表为真源）
// ============================================================

/** 查询某工作空间已安装的外部插件（source=EXTERNAL 且 category=external:*） */
export async function listInstalledExternal(workspaceId: string) {
  const skills = await prisma.skill.findMany({
    where: {
      workspaceId,
      source: "EXTERNAL",
      category: { startsWith: "external:" },
      status: "active",
    },
    select: { id: true, name: true, category: true, description: true, createdAt: true },
  });
  return skills.map((s) => ({
    skillId: s.id,
    skillName: s.name,
    pluginId: s.category.replace(/^external:/, ""),
    description: s.description,
    installedAt: s.createdAt,
  }));
}

/** 判断单个插件是否已安装 */
export async function isExternalInstalled(
  pluginId: string,
  workspaceId: string
): Promise<{ installed: boolean; skillId?: string }> {
  const skill = await prisma.skill.findFirst({
    where: {
      workspaceId,
      source: "EXTERNAL",
      category: skillCategoryFor(pluginId),
      status: "active",
    },
    select: { id: true },
  });
  return skill ? { installed: true, skillId: skill.id } : { installed: false };
}

/**
 * 查询单个已安装外部插件的 Skill 明细（目录无关）。
 * 供目录外存量插件（历史目录收缩遗留）的详情页降级渲染与卸载审计兜底使用；
 * 卸载/详情以 Skill 表为真源，不要求插件仍在目录（seed/CuratedPlugin）中。
 */
export async function getInstalledExternal(pluginId: string, workspaceId: string) {
  const skill = await prisma.skill.findFirst({
    where: {
      workspaceId,
      source: "EXTERNAL",
      category: skillCategoryFor(pluginId),
      status: "active",
    },
    select: { id: true, name: true, description: true, createdAt: true },
  });
  if (!skill) return undefined;
  return {
    skillId: skill.id,
    skillName: skill.name,
    pluginId,
    description: skill.description,
    installedAt: skill.createdAt,
  };
}

/**
 * 安装外部插件（技能型注入）。
 * 幂等：同插件重复安装 → 更新既有 Skill（重装）；否则新建。
 * 返回 Skill 记录。
 */
export async function installExternalPlugin(
  pluginId: string,
  workspaceId: string
) {
  const plugin = await getExternalPlugin(pluginId);
  if (!plugin) throw new Error(`未知的外部插件: ${pluginId}`);

  const validation = await validateExternalInstall(plugin);
  if (!validation.valid) {
    throw new Error(`外部插件校验失败: ${validation.errors.join("; ")}`);
  }

  const skillName = skillNameFor(plugin.id);
  const category = skillCategoryFor(plugin.id);
  const skillMdContent = buildSkillMd(plugin);

  // 幂等：查同插件既有 Skill（含 inactive），存在则 update 复活，否则 create
  const existing = await prisma.skill.findFirst({
    where: { workspaceId, category },
    select: { id: true },
  });

  if (existing) {
    const updated = await updateSkillRecord(existing.id, {
      id: existing.id,
      description: plugin.description,
      source: "EXTERNAL",
      skillMdContent,
      status: "active",
    });
    return { skill: updated, reinstalled: true };
  }

  const skill = await createSkillRecord({
    workspaceId,
    name: skillName,
    description: plugin.description,
    version: "v1.0.0",
    category,
    source: "EXTERNAL",
    skillMdContent,
    automationLevel: "L2",
  });
  return { skill, reinstalled: false };
}

/**
 * 卸载外部插件：软删除对应 Skill（status=inactive）。
 * 若技能仍被 Agent 绑定，deleteSkillRecord 会拒绝（与产品既有守卫一致）。
 * 目录无关：不要求插件仍在目录中，历史存量安装同样可卸载（返回 skillName 供审计兜底）。
 */
export async function uninstallExternalPlugin(
  pluginId: string,
  workspaceId: string
) {
  const skill = await prisma.skill.findFirst({
    where: {
      workspaceId,
      source: "EXTERNAL",
      category: skillCategoryFor(pluginId),
      status: "active",
    },
    select: { id: true, name: true, description: true },
  });
  if (!skill) throw new Error(`外部插件未安装: ${pluginId}`);
  await deleteSkillRecord(skill.id);
  return { uninstalled: true, skillId: skill.id, skillName: skill.name, description: skill.description };
}

// ============================================================
// GitHub 链接自动安装（对话框 install_github_plugin 工具）
// ============================================================

export interface GitHubRepoRef {
  owner: string;
  repo: string;
  /** 仓库内子路径（/tree/<branch>/<path> 或 /blob/<branch>/<path>），可选 */
  subPath?: string;
}

/**
 * 解析 GitHub 仓库 URL → owner/repo/subPath。
 * 支持形态：
 *   - https://github.com/owner/repo
 *   - https://github.com/owner/repo.git
 *   - https://github.com/owner/repo/tree/<branch>/<subPath...>
 *   - https://github.com/owner/repo/blob/<branch>/<subPath...>
 * 非法/非 github.com 链接返回 null。
 */
export function parseGitHubRepoUrl(raw: string): GitHubRepoRef | null {
  if (typeof raw !== "string") return null;
  const input = raw.trim();
  const m = input.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/[^/]+\/([^?#]+?))?\/?(?:[?#].*)?$/i
  );
  if (!m) return null;
  const owner = m[1];
  const repo = m[2];
  if (!owner || !repo) return null;
  const subPath = m[3] ? m[3].replace(/\/+$/, "") : undefined;
  return { owner, repo, subPath };
}

/** 由仓库引用派生插件 id：gh-<owner>-<repo>（小写，非法字符与下划线统一转 -，≤48 字符，预留 ext- 前缀空间） */
export function pluginIdForGitHub(ref: GitHubRepoRef): string {
  const base = `gh-${ref.owner}-${ref.repo}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return base.slice(0, 48);
}

const README_FETCH_TIMEOUT_MS = 5000;
const README_MAX_BYTES = 200 * 1024; // 200KB 上限，防超大文件

/** 可选 GitHub token（GITHUB_TOKEN 环境变量）：提升 api.github.com 配额（未认证 60 次/h → 5000 次/h） */
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

/**
 * 抓取 GitHub 仓库 README（多通道容错）。
 * 候选顺序（串行，保持 main→master 降级语义）：
 *   1. raw.githubusercontent.com 直链 × { main, master } × { README.md, readme.md }（含 subPath 前缀）
 *   2. 全部失败后 → api.github.com/repos/{owner}/{repo}/readme 兜底
 *      （raw 域名在国内网络时通时断，api 通道作为稳定备选；可选 token 提配额）
 * 返回 README 文本与来源 URL；全部候选 404/失败时返回 null。
 */
export async function fetchGitHubReadme(
  ref: GitHubRepoRef
): Promise<{ content: string; sourceUrl: string } | null> {
  const prefix = ref.subPath ? `${ref.subPath}/` : "";
  const branches = ["main", "master"];
  const names = ["README.md", "readme.md"];

  const fetchWithTimeout = async (url: string, headers: Record<string, string>): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), README_FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal, headers, redirect: "follow" });
      if (!res.ok) return null;
      const text = await res.text();
      if (text.length > README_MAX_BYTES || !text.trim()) return null;
      return text;
    } catch {
      return null; // 网络错误/超时 → 尝试下一候选
    } finally {
      clearTimeout(timer);
    }
  };

  // 主通道：raw.githubusercontent.com 直链（无需 token）
  for (const branch of branches) {
    for (const name of names) {
      const url = `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${branch}/${prefix}${name}`;
      const content = await fetchWithTimeout(url, { "User-Agent": "orrix-plugin-installer" });
      if (content) return { content, sourceUrl: url };
    }
  }

  // 兜底通道：api.github.com readme（默认分支，raw 渲染）。国内网络 raw 域名常被干扰，api 更稳定。
  try {
    const apiUrl = `https://api.github.com/repos/${ref.owner}/${ref.repo}/readme`;
    const apiHeaders: Record<string, string> = {
      "User-Agent": "orrix-plugin-installer",
      Accept: "application/vnd.github.raw+json",
    };
    if (GITHUB_TOKEN) apiHeaders.Authorization = `Bearer ${GITHUB_TOKEN}`;
    const content = await fetchWithTimeout(apiUrl, apiHeaders);
    if (content) return { content, sourceUrl: apiUrl };
  } catch {
    // 忽略，返回 null
  }

  return null;
}

/** 从 README 文本提取首个非标题/非徽章段落作为描述（≤200 字符） */
export function extractDescriptionFromReadme(readme: string, fallback: string): string {
  const lines = readme.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#")) continue; // 标题
    if (/^\[!\[|^\!\[|^<img|^<p align/.test(line)) continue; // 徽章/图片
    if (/^\s*\[.*\]\(.*\)\s*$/.test(line) && line.length < 120) continue; // 纯链接行
    const cleaned = line.replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/[`*_]/g, "").trim();
    if (cleaned.length < 8) continue;
    return cleaned.length > 200 ? `${cleaned.slice(0, 197)}...` : cleaned;
  }
  return fallback;
}

/**
 * 由 GitHub README 构建 SKILL.md 提示词内容。
 * 结构对齐 buildSkillMd：frontmatter + 能力说明 + 安装使用指引（README 摘要嵌入）。
 */
export function buildSkillMdFromGitHub(params: {
  pluginId: string;
  pluginName: string;
  description: string;
  repoUrl: string;
  readme: string;
  readmeSourceUrl: string;
}): string {
  const { pluginId, pluginName, description, repoUrl, readme, readmeSourceUrl } = params;
  // README 截断嵌入（前 6000 字符），保留安装说明核心段落
  const excerpt = readme.length > 6000 ? `${readme.slice(0, 6000)}\n\n...（README 过长已截断，完整内容见来源链接）` : readme;
  return `---
name: ${skillNameFor(pluginId)}
description: ${description}
source: external
repo: ${repoUrl}
---

# ${pluginName}

${description}

## 来源
- GitHub: ${repoUrl}
- README: ${readmeSourceUrl}
- 安装方式：由 ORRIX 对话框根据 GitHub 链接自动注入为技能提示词（skills-only），供智能体在对话/任务中调用。

## 官方 README 安装与使用说明（摘录）
以下内容为仓库 README 的真实摘录，包含安装配置步骤、所需凭据与使用示例。
指导用户完成真实连接时，请严格依据本节说明，并提示用户在「连接器」中完成对应工具的授权。

${excerpt}
`;
}

export interface GitHubPluginPreview {
  pluginId: string;
  pluginName: string;
  description: string;
  repoUrl: string;
  readmeSourceUrl: string;
  readme: string;
  /** 信任分级（P1）：精选=trusted；GitHub 直通=community */
  trust: PluginTrustInfo;
  /** 命中精选插件时返回其 id（安装走精选通道，使用人工打磨的中文介绍） */
  curatedPluginId?: string;
}

/** 规范化 repoUrl → "owner/repo" 小写形式，用于精选列表匹配 */
function normalizeRepoKey(url: string): string | null {
  const ref = parseGitHubRepoUrl(url);
  return ref ? `${ref.owner}/${ref.repo}`.toLowerCase() : null;
}

/**
 * 预览 GitHub 插件：解析 URL → 匹配精选 → 抓 README → 提取元信息（不落库）。
 * 命中精选插件（同 owner/repo）时不抓 README，直接使用精选数据。
 */
export async function previewPluginFromGitHub(repoUrl: string): Promise<GitHubPluginPreview> {
  const ref = parseGitHubRepoUrl(repoUrl);
  if (!ref) {
    throw new Error(`无法识别的 GitHub 仓库链接: ${repoUrl}（仅支持 https://github.com/owner/repo 形式）`);
  }

  // 精选命中：同 owner/repo（子路径链接也归属对应仓库）；含 DB 覆盖层的精选清单
  const key = `${ref.owner}/${ref.repo}`.toLowerCase();
  const curated = (await listExternalPlugins()).find((p) => normalizeRepoKey(p.repoUrl) === key);
  if (curated) {
    return {
      pluginId: curated.id,
      pluginName: curated.name,
      description: curated.description,
      repoUrl: `https://github.com/${ref.owner}/${ref.repo}`,
      readmeSourceUrl: curated.repoUrl,
      readme: "",
      curatedPluginId: curated.id,
      trust: await classifyPluginTrust(curated.id),
    };
  }

  const readmeResult = await fetchGitHubReadme(ref);
  if (!readmeResult) {
    throw new Error(
      `未能从 ${ref.owner}/${ref.repo} 抓取 README（已尝试 raw.githubusercontent.com 直链 + api.github.com 双通道）。` +
        `可能原因：① 当前网络到 GitHub 不稳定（国内网络常见，raw/api 域名可能被干扰）② 仓库不存在或为私有仓库 ③ GitHub API 未认证限流（60 次/小时，配置 GITHUB_TOKEN 可提升至 5000）。` +
        `请确认网络可达后重试。`
    );
  }

  const pluginId = pluginIdForGitHub(ref);
  const pluginName = ref.repo
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
  const description = extractDescriptionFromReadme(
    readmeResult.content,
    `${ref.owner}/${ref.repo} — 从 GitHub 安装的外部插件`
  );

  return {
    pluginId,
    pluginName,
    description,
    repoUrl: `https://github.com/${ref.owner}/${ref.repo}`,
    readmeSourceUrl: readmeResult.sourceUrl,
    readme: readmeResult.content,
    trust: await classifyPluginTrust(pluginId),
  };
}

/**
 * 根据 GitHub 链接安装插件（对话框工具主流程）。
 * - 命中精选插件 → 走 installExternalPlugin（人工打磨中文介绍）；
 * - 否则 → README 规则提取构建 SKILL.md，复用 createSkillRecord/updateSkillRecord 落库。
 * 幂等：同插件重复安装 → 更新既有 Skill（重装）。
 */
export async function installPluginFromGitHub(
  repoUrl: string,
  workspaceId: string
): Promise<{
  skill: { id: string; name: string };
  reinstalled: boolean;
  pluginId: string;
  pluginName: string;
  curated: boolean;
  trust: PluginTrustInfo;
}> {
  const preview = await previewPluginFromGitHub(repoUrl);

  // 精选通道：复用既有精选安装（含校验与 SKILL.md 打磨）
  if (preview.curatedPluginId) {
    const result = await installExternalPlugin(preview.curatedPluginId, workspaceId);
    return {
      skill: { id: result.skill.id, name: result.skill.name },
      reinstalled: result.reinstalled,
      pluginId: preview.pluginId,
      pluginName: preview.pluginName,
      curated: true,
      trust: preview.trust,
    };
  }

  // GitHub 直通通道：README → SKILL.md
  const skillName = skillNameFor(preview.pluginId);
  if (!SAFE_SKILL_NAME_RE.test(skillName)) {
    throw new Error(`生成的 skill name 不合法: ${skillName}`);
  }

  // P0 防火墙：落库前对 README 原文做内容风险扫描，阻断恶意 prompt 注入进 system prompt
  const risk = assessPluginReadmeRisk(preview.readme);
  if (risk.blocked) {
    throw new Error(
      `外部插件内容风险拦截：该仓库 README 疑似含恶意指令（${risk.blockedReasons.join("; ")}），为保护工作区安全已阻止安装。`
    );
  }

  const category = skillCategoryFor(preview.pluginId);
  const skillMdContent = buildSkillMdFromGitHub({
    pluginId: preview.pluginId,
    pluginName: preview.pluginName,
    description: preview.description,
    repoUrl: preview.repoUrl,
    readme: preview.readme,
    readmeSourceUrl: preview.readmeSourceUrl,
  });

  const existing = await prisma.skill.findFirst({
    where: { workspaceId, category },
    select: { id: true },
  });

  if (existing) {
    const updated = await updateSkillRecord(existing.id, {
      id: existing.id,
      description: preview.description,
      source: "EXTERNAL",
      skillMdContent,
      status: "active",
    });
    return {
      skill: { id: updated.id, name: updated.name },
      reinstalled: true,
      pluginId: preview.pluginId,
      pluginName: preview.pluginName,
      curated: false,
      trust: preview.trust,
    };
  }

  const skill = await createSkillRecord({
    workspaceId,
    name: skillName,
    description: preview.description,
    version: "v1.0.0",
    category,
    source: "EXTERNAL",
    skillMdContent,
    automationLevel: "L2",
  });
  return {
    skill: { id: skill.id, name: skill.name },
    reinstalled: false,
    pluginId: preview.pluginId,
    pluginName: preview.pluginName,
    curated: false,
    trust: preview.trust,
  };
}

// ============================================================
// P3 插件市场入驻与管理（仅全局管理员）
// ============================================================

export interface CuratedPluginInput {
  pluginId: string;
  name: string;
  description: string;
  introZh: string;
  repoUrl: string;
  stars?: number;
  category?: string;
  tags?: string[];
  capabilities?: string[];
  icon?: string;
}

/** 新增/覆盖精选插件（status=active；同名时覆盖 seed 或既有 DB 记录） */
export async function upsertCurated(input: CuratedPluginInput) {
  const tags = JSON.stringify(input.tags ?? []);
  const capabilities = JSON.stringify(input.capabilities ?? []);
  return prisma.curatedPlugin.upsert({
    where: { pluginId: input.pluginId },
    update: {
      name: input.name,
      description: input.description,
      introZh: input.introZh,
      repoUrl: input.repoUrl,
      stars: input.stars ?? 0,
      category: input.category ?? "tools",
      tags,
      capabilities,
      icon: input.icon ?? "🧩",
      status: "active",
    },
    create: {
      pluginId: input.pluginId,
      name: input.name,
      description: input.description,
      introZh: input.introZh,
      repo: repoSlug(input.repoUrl) ?? input.pluginId,
      repoUrl: input.repoUrl,
      stars: input.stars ?? 0,
      category: input.category ?? "tools",
      tags,
      capabilities,
      icon: input.icon ?? "🧩",
    },
  });
}

/** 从精选剔除（archived 覆盖同名 seed） */
export async function archiveCurated(pluginId: string) {
  await prisma.curatedPlugin.upsert({
    where: { pluginId },
    update: { status: "archived" },
    create: {
      pluginId,
      name: pluginId,
      description: "",
      introZh: "",
      repo: pluginId,
      repoUrl: "",
      status: "archived",
    },
  });
  return { archived: true, pluginId };
}

/** 管理端精选清单（seed + DB，含 dbStatus: seed | active | archived） */
export async function listCuratedManaged() {
  const rows = await prisma.curatedPlugin.findMany({ orderBy: { updatedAt: "desc" } });
  const rowByKey = new Map(rows.map((r) => [r.pluginId, r]));
  const map = new Map<string, { plugin: ExternalPlugin; dbStatus: string }>();
  for (const s of SEED) {
    map.set(s.id, { plugin: s, dbStatus: "seed" });
  }
  for (const r of rows) {
    const dbPlugin = fromCuratedDb(r);
    const prev = map.get(r.pluginId);
    map.set(r.pluginId, { plugin: prev ? { ...prev.plugin, ...dbPlugin } : dbPlugin, dbStatus: r.status });
  }
  return [...map.values()].map(({ plugin, dbStatus }) => ({ ...plugin, dbStatus }));
}

// ---- 入驻申请（社区插件 → 精选晋升）----

export interface PromotionApplicationInput {
  pluginId: string;
  name: string;
  description: string;
  repoUrl: string;
  reason?: string;
  source?: string;
  createdBy?: string;
}

/** 提交入驻申请（幂等：同 pluginId 已有 PENDING 则拒绝重复） */
export async function submitPromotion(input: PromotionApplicationInput) {
  const existing = await prisma.pluginPromotionApplication.findFirst({
    where: { pluginId: input.pluginId, status: "PENDING" },
    select: { id: true },
  });
  if (existing) throw new Error(`该插件已有待审核的入驻申请: ${input.pluginId}`);
  return prisma.pluginPromotionApplication.create({
    data: {
      pluginId: input.pluginId,
      name: input.name,
      description: input.description,
      repoUrl: input.repoUrl,
      source: input.source ?? "community",
      reason: input.reason,
      createdBy: input.createdBy,
    },
  });
}

/** 已安装源插件是否已存在待审核申请（供外部判断可申请状态） */
export async function hasPendingPromotion(pluginId: string): Promise<boolean> {
  const exists = await prisma.pluginPromotionApplication.findFirst({
    where: { pluginId, status: "PENDING" },
    select: { id: true },
  });
  return Boolean(exists);
}

export async function listPromotionApplications(status?: string) {
  const where = status
    ? { status: status as "PENDING" | "APPROVED" | "REJECTED" }
    : undefined;
  return prisma.pluginPromotionApplication.findMany({ where, orderBy: { createdAt: "desc" } });
}

export interface PromotionReviewDecision {
  approve: boolean;
  introZh?: string;
  capabilities?: string[];
  tags?: string[];
  category?: string;
  icon?: string;
  reviewNote?: string;
  reviewedBy?: string;
}

/** 审核入驻申请：approve → 晋升为精选（upsert CuratedPlugin）；否则驳回 */
export async function reviewPromotion(
  applicationId: string,
  decision: PromotionReviewDecision
) {
  const app = await prisma.pluginPromotionApplication.findUnique({ where: { id: applicationId } });
  if (!app) throw new Error("入驻申请不存在");
  if (app.status !== "PENDING") throw new Error("该申请已审核，无法重复审核");

  if (decision.approve) {
    const curated = await upsertCurated({
      pluginId: app.pluginId,
      name: app.name,
      description: app.description,
      repoUrl: app.repoUrl,
      introZh: decision.introZh ?? app.introZh ?? app.description,
      capabilities: decision.capabilities,
      tags: decision.tags,
      category: decision.category ?? app.category ?? "tools",
      icon: decision.icon ?? app.icon ?? "🧩",
    });
    await prisma.pluginPromotionApplication.update({
      where: { id: app.id },
      data: {
        status: "APPROVED",
        introZh: decision.introZh ?? app.introZh,
        category: decision.category ?? app.category,
        icon: decision.icon ?? app.icon,
        capabilitiesJson: JSON.stringify(decision.capabilities ?? safeJsonArray(app.capabilitiesJson)),
        tagsJson: JSON.stringify(decision.tags ?? safeJsonArray(app.tagsJson)),
        reviewedBy: decision.reviewedBy,
        reviewedAt: new Date(),
        reviewNote: decision.reviewNote,
      },
    });
    return { approved: true, pluginId: app.pluginId, curated };
  }

  await prisma.pluginPromotionApplication.update({
    where: { id: app.id },
    data: {
      status: "REJECTED",
      reviewedBy: decision.reviewedBy,
      reviewedAt: new Date(),
      reviewNote: decision.reviewNote,
    },
  });
  return { approved: false, pluginId: app.pluginId };
}

// ---- 已安装插件总览（跨工作空间，仅管理员）----

/** 目录归属分类（P2-5 口径修正）：dev 市场 / 目录内 / 孤儿（目录已移除的存量安装） */
export type InstalledCatalogStatus = "dev-market" | "in-catalog" | "orphan";

/**
 * 全局已安装外部插件总览（跨工作空间，按安装时间倒序，上限兜底）。
 * P2-5（2026-11-06）：补充工作空间名称、目录归属分类与能力类型 ——
 * 「对话可调用的 5 个」与「跨工作空间总览 16 条」口径差异在此显式化：
 *   - 仅目录内（in-catalog）与 dev 市场插件可持续使用；孤儿（orphan）为目录收缩遗留，建议清理；
 *   - mcpBacked=true 表示目录条目声明了 MCP 数据接入（装即用闭环），false 为仅提示词注入。
 */
export async function listAllInstalledExternal(limit = 500) {
  const skills = await prisma.skill.findMany({
    where: { source: "EXTERNAL", category: { startsWith: "external:" }, status: "active" },
    select: {
      id: true,
      name: true,
      category: true,
      description: true,
      workspaceId: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  const [wsRows, curatedRows] = await Promise.all([
    prisma.workspace.findMany({ select: { id: true, name: true } }),
    prisma.curatedPlugin.findMany({ where: { status: "active" }, select: { pluginId: true } }),
  ]);
  const wsName = new Map(wsRows.map((w) => [w.id, w.name]));
  const catalogIds = new Set<string>([...SEED.map((p) => p.id), ...curatedRows.map((r) => r.pluginId)]);
  return skills.map((s) => {
    const pluginId = s.category.replace(/^external:/, "");
    const catalogStatus: InstalledCatalogStatus = pluginId.startsWith("dev-")
      ? "dev-market"
      : catalogIds.has(pluginId)
        ? "in-catalog"
        : "orphan";
    return {
      skillId: s.id,
      skillName: s.name,
      pluginId,
      description: s.description,
      workspaceId: s.workspaceId,
      workspaceName: wsName.get(s.workspaceId) ?? s.workspaceId,
      installedAt: s.createdAt,
      updatedAt: s.updatedAt,
      catalogStatus,
      mcpBacked:
        catalogStatus === "in-catalog" &&
        Boolean(SEED.find((p) => p.id === pluginId)?.mcpSetup),
    };
  });
}
