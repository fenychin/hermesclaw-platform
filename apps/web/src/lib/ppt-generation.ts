/**
 * PPT 生成指引 —— 预设与 prompt 构建工具
 *
 * 背景：用户对深度研究报告追问"把以上报告生成 N 页 PPT"时，
 * 系统常把它误判为"研究如何做 PPT"的联网研究主题（无上下文关联），
 * 或派发 deliverable 但无实际 PPT 交付。
 *
 * 这里把"风格 + 页数"收敛为前端可点的卡片，并在本地把
 * 「报告内容摘录 + 风格约定 + 页数要求」拼成一条自包含的
 * 演示文稿生成指令（userContent + systemPrompt），由调用方
 * 直接 sendMessage（不走 dispatch/研究路由），从根本上杜绝误判。
 *
 * 设计约束：
 *  - 业务语义由前端在此处收敛，后端无需新增协议。
 *  - userContent 自带报告摘录 → 即使对话上下文丢失也能基于报告生成，避免"无记忆"。
 *  - systemPrompt 明确"这是演示文稿生成，不是联网研究"，并强制单 ```html 代码块。
 */

import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

import { fetchWithWorkspace } from "@/lib/api-client";

/** 可选的演示 PPT 视觉风格（对齐 guizang-ppt-skill 的 Style A / Style B） */
export interface PptStylePreset {
  id: "A" | "B";
  /** 简短展示名 */
  label: string;
  /** 一句话风格说明（展示与注入 prompt 复用） */
  description: string;
  /** 注入 systemPrompt 的详细风格约定 */
  systemDetail: string;
}

export interface PptGenerationRequest {
  /** 本次选择的页数 */
  pages: number;
  /** 贴合上下文、待发送给 /api/chat 的用户消息（含报告摘录） */
  userContent: string;
  /** 演示文稿生成指令（系统层，随 sendMessage 透传） */
  systemPrompt: string;
}

/** 支持的用户可选页数预设 */
export const PPT_PAGE_PRESETS = [10, 15, 20] as const;

/** 默认页数 */
export const PPT_DEFAULT_PAGES = 10;

/** 默认风格（未选择时） */
export const PPT_DEFAULT_STYLE_ID: PptStylePreset["id"] = "A";

/** guizang-ppt-skill 的技能名（用于在 /api/skills/list 里解析其 id 以挂载 SKILL.md） */
export const PPT_SKILL_NAME = "guizang-ppt-skill";

/** 报告摘录注入 prompt 的硬上限（防超长导致请求体过大） */
const REPORT_EXCERPT_LIMIT = 12000;

export const PPT_STYLE_PRESETS: PptStylePreset[] = [
  {
    id: "A",
    label: "Style A · 电子杂志 × 电子墨水",
    description: "杂志编辑部式大标题、章节编号、纸感主题色（默认）",
    systemDetail:
      // 此处 hex 为注入 systemPrompt 的文案常量（guizang-ppt-skill Style A 主题 token），
      // 并非真实 CSS；为让模型复现精确色值而保留，故豁免 hermes-ui/no-hardcoded-color。
      // eslint-disable-next-line hermes-ui/no-hardcoded-color
      "Style A「电子杂志 × 电子墨水」（guizang-ppt-skill 默认）：标题用衬线字体（优先 Noto Serif SC / Playfair Display，并入 Georgia / Songti SC / SimSun / serif 兜底栈），正文无衬线，元数据用等宽字体；主题色用「墨水经典」（--ink:#0a0a0b / --paper:#f1efea），科技/数据类可选「靛蓝瓷」，行业观察类可选「森林墨」，一套 PPT 只使用一套主题色；排版为杂志编辑部式超大衬线标题、章节编号 01/02/…、充足留白、细分隔线，关键指标用超大数字「数据大字报」呈现；区块达到 8+ 时深浅交替，至少含 1 个深色 hero 与 1 个浅色 hero；图标一律用 Lucide（CDN 引入），禁止用 emoji 充当图标。",
  },
  {
    id: "B",
    label: "Style B · 瑞士国际主义",
    description: "无衬线网格 + IKB/柠檬黄/柠檬绿/安全橙高亮",
    systemDetail:
      "Style B「瑞士国际主义」（guizang-ppt-skill）：无衬线字体 + 网格点阵背景，强调信息层级与留白；高亮用国际克莱因蓝 IKB、柠檬黄、柠檬绿、安全橙之一；瑞士式严谨排版、对齐网格、强对比色块；同样保持单 ```html 代码块完成横向翻页 PPT，禁用 JS 时仍完整可读。",
  },
];

/** 根据风格 id 取预设（未知 id 回退 Style A），key 可为 undefined */
export function getPptStylePreset(id?: string): PptStylePreset {
  return (
    PPT_STYLE_PRESETS.find((s) => s.id === id) ??
    PPT_STYLE_PRESETS[0]
  );
}

/** 把一段文本截断至硬上限（超长时追加截断标记；内容保持一致） */
function truncateExcerpt(content: string): string {
  return content.length > REPORT_EXCERPT_LIMIT
    ? `${content.slice(0, REPORT_EXCERPT_LIMIT)}\n\n…（报告摘录已截断）`
    : content;
}

/**
 * 判定一段纯 Markdown 文本是否为「旧版深度研究报告」。
 * 仅用于无 V1/V2 marker 的兜底场景：首行为 `# 深度研究报告`，或含
 * `## 参考来源` 段即视为深度研究报告，据此在报告末尾渲染「生成演示 PPT」指引卡。
 * 集中管理标题命中逻辑，避免调用方各自硬编码判定词造成散弹式修改。
 */
export function isLegacyDeepResearchReport(content: string): boolean {
  const trimmed = (content || "").trimStart();
  return (
    trimmed.startsWith("# 深度研究报告") ||
    /(^|\n)##\s*参考来源/.test(trimmed)
  );
}

/** 把检查过的 V2 报告转成紧凑 Markdown 摘录（供 PPT 内容取材） */
export function buildReportExcerpt(report: ResearchReportBodyV2): string {
  const lines: string[] = [];

  lines.push(`# ${report.title}`);
  if (report.scope) lines.push(`## 研究范围\n${report.scope}`);
  if (report.directAnswer) lines.push(`## 直接回答\n${report.directAnswer}`);

  if (report.keyFindings?.length) {
    lines.push(`## 核心发现`);
    report.keyFindings.forEach((f, i) => {
      lines.push(`${i + 1}. **${f.claim}**（${f.kind} / ${f.confidence}）`);
      if (f.implication) lines.push(`   - 含义：${f.implication}`);
    });
  }

  if (report.sections?.length) {
    lines.push(`## 章节`);
    report.sections.forEach((s) => {
      lines.push(`### ${s.heading}`);
      if (s.purpose) lines.push(`目的：${s.purpose}`);
      if (s.takeaways?.length) lines.push(`要点：${s.takeaways.join("；")}`);
    });
  }

  if (report.comparisons?.length) {
    lines.push(`## 对比`);
    report.comparisons.forEach((c) => {
      lines.push(`### ${c.title}`);
      lines.push(`维度：${c.columns.join(" | ")}`);
      c.rows.forEach((r) => lines.push(`- ${r.join(" | ")}`));
      if (c.interpretation) lines.push(`解读：${c.interpretation}`);
    });
  }

  if (report.recommendations?.length) {
    lines.push(`## 建议`);
    report.recommendations.forEach((r) => {
      lines.push(`- [${r.priority}] **${r.action}**（置信度 ${r.confidence}）`);
      if (r.rationale) lines.push(`   - 理由：${r.rationale}`);
      if (r.expectedImpact) lines.push(`   - 预期影响：${r.expectedImpact}`);
    });
  }

  if (report.limitations?.length) {
    lines.push(`## 局限\n${report.limitations.join("\n")}`);
  }

  return truncateExcerpt(lines.join("\n\n"));
}

/**
 * 组装一份演示 PPT 生成指令。
 *
 * 拆分为两层，避免在对话里把完整提示词/报告摘录铺成一屏：
 * - userContent（会作为用户消息气泡显示在对话中）：仅一行简洁指令；
 * - systemPrompt（注入模型、界面不展示）：完整生成规则 + 报告内容摘录。
 * 两者叠加后模型仍拿到全部上下文，只是用户界面简洁。
 */
function assemblePptGeneration(
  title: string,
  excerpt: string,
  style: PptStylePreset,
  pages: number,
): { userContent: string; systemPrompt: string } {
  const userContent = [
    `将上面的深度研究报告《${title}》生成为 ${pages} 页 HTML 演示文稿 PPT（视觉风格：${style.label}）。`,
    `请直接输出单个横向翻页的 \`\`\`html 代码块，内容取材自该报告；详细的风格约定、页数要求与取材范围以随行的生成要求为准。`,
  ].join("\n");

  const systemPrompt = [
    `你正在根据用户提供的一份「深度研究报告内容摘录」制作 HTML 演示文稿 PPT。请严格遵守以下规则：`,
    ``,
    `1. 这是「演示文稿生成」任务，不是联网研究任务。禁止将其理解为"研究如何制作 PPT"或发起联网搜索；直接基于摘录内容制作幻灯片即可，内容一律来自摘录，不得编造摘录中不存在的事实。`,
    `2. 完整 HTML 输出在单个 \`\`\`html 代码块中（语言标记必须为 html），以 <!DOCTYPE html> 开头，全部 CSS/JS 内联在同一文件；横向翻页 PPT 用全屏 section 逐页结构（键盘/滚轮翻页仅为渐进增强），禁用 JS 时页面必须仍完整可读。`,
    `3. 务必制作约 ${pages} 页幻灯片，覆盖：封面、研究概要、核心发现、对比/数据、分章节内容、方案建议、局限与结语。`,
    `4. 视觉风格必须遵循 guizang-ppt-skill 的 ${style.label} 约定：${style.systemDetail}`,
    `5. 输出前自检：标签闭合、引号闭合、特殊字符转义正确、无解析歧义；核心内容只靠 HTML+CSS 呈现。`,
    `6. 不要输出 PPT 之外的多余解释，直接把完整 \`\`\`html 代码块输出即可。`,
    ``,
    `报告标题：${title}`,
    `视觉风格：${style.label}`,
    `页数：${pages} 页`,
    ``,
    `----- 报告内容摘录（本段随 systemPrompt 注入模型，不展示在用户界面）-----`,
    excerpt,
  ].join("\n");

  return { userContent, systemPrompt };
}

/** 把一段原始文本归一化为紧凑摘录（截断至硬上限；空文本给占位） */
function excerptFromText(content: string): string {
  const trimmed = (content || "").trim();
  if (!trimmed) return "（无可用内容）";
  return truncateExcerpt(trimmed);
}

/**
 * 基于结构化 V2 报告构建一整套 PPT 生成指令。
 */
export function buildPptGenerationRequest(
  report: ResearchReportBodyV2,
  styleId: PptStylePreset["id"],
  pages: number,
): { userContent: string; systemPrompt: string } {
  return assemblePptGeneration(
    report.title,
    buildReportExcerpt(report),
    getPptStylePreset(styleId),
    pages,
  );
}

/**
 * 基于原始正文文本构建一整套 PPT 生成指令。
 * 用于旧版 Markdown 深度研究报告（无结构化 body）路径：把整份报告正文作为摘录源。
 */
export function buildPptGenerationRequestFromContent(
  content: string,
  styleId: PptStylePreset["id"],
  pages: number,
  title?: string,
): { userContent: string; systemPrompt: string } {
  // 从正文首行解析标题（旧报告格式 `# 深度研究报告：<主题>`）
  const resolvedTitle =
    title?.trim() ||
    (() => {
      const first = (content || "").split("\n").find((l) => l.trim().startsWith("#")) || "";
      return first.replace(/^#+\s*/, "").trim() || "深度研究报告";
    })().slice(0, 120);

  return assemblePptGeneration(
    resolvedTitle,
    excerptFromText(content),
    getPptStylePreset(styleId),
    pages,
  );
}

/**
 * 解析平台预装 PPT 技能（guizang-ppt-skill）在 Skill 表中的 id，
 * 供页面挂载其完整 SKILL.md。幂等 + 进程内缓存；未找到时返回 null，
 * 调用方降级为仅靠 userContent/systemPrompt 生成（仍有 HTML_GENERATION_SYSTEM_PROMPT + 常驻目录兜底）。
 */
let pptSkillIdCache: string | null | undefined;
export async function resolvePptSkillId(): Promise<string | null> {
  if (pptSkillIdCache !== undefined) return pptSkillIdCache;
  try {
    const res = await fetchWithWorkspace("/api/skills/list");
    if (!res.ok) {
      pptSkillIdCache = null;
      return null;
    }
    const json = await res.json();
    const list = json?.data?.skills;
    if (!Array.isArray(list)) {
      pptSkillIdCache = null;
      return null;
    }
    const found = list.find(
      (s: { name?: string }) => s?.name === PPT_SKILL_NAME,
    ) as { id?: string } | undefined;
    pptSkillIdCache = found?.id ?? null;
    return pptSkillIdCache;
  } catch {
    pptSkillIdCache = null;
    return null;
  }
}

/**
 * `sendMessage` 的可调用类型（与 useChat 的签名对齐，仅取 PPT 生成需要的参数位）。
 * 双方（/new 主页 & 项目详情页）各自持有 sendMessage 闭包，这里只声明其形状。
 */
export type PptSendMessage = (
  content: string,
  systemPrompt?: string,
  modelId?: string,
  taskId?: string,
  workflowRunId?: string,
  projectId?: string,
  frontendPrimary?: "search" | "deep_research" | "deep_mode",
  traceId?: string,
  liveBrowserSessionId?: string,
  agentId?: string,
  images?: string[],
  pluginSkillIds?: string[],
) => void;

/**
 * 统一生成「PPT 指引卡片确认后的生成处理」回调，避免在多个页面重复实现。
 *
 * 关键设计：直接走 sendMessage（普通对话通道，绕开 dispatch/研究路由），
 * 传入的 userContent 已内嵌报告摘录 + systemPrompt 明确"演示文稿生成"，
 * 从根本上避免"把『生成 PPT』误判为研究主题/丢失上下文"的问题。
 * 若解析到 guizang-ppt-skill 的 id，则合并挂载其完整 SKILL.md 注入风格约定。
 *
 * 各页面差异（projectId / agentId / liveBrowserSessionId / onSuccess）以 getter 注入，
 * 保持调用方闭包最新值，避免固定在创建时刻。isStreaming 由调用方传入最新值。
 */
export function createPptGenerateHandler(options: {
  isStreaming: boolean;
  getModelId: () => string | undefined;
  sendMessage: PptSendMessage;
  getProjectId?: () => string | undefined;
  getAgentId?: () => string | undefined;
  getLiveBrowserSessionId?: () => string | undefined;
  onSuccess?: () => void;
}): (req: PptGenerationRequest) => Promise<void> {
  return async (req: PptGenerationRequest) => {
    if (options.isStreaming || !req?.userContent || !req?.systemPrompt) return;
    const apiModelId = options.getModelId();
    const pptSkillId = await resolvePptSkillId();
    options.sendMessage(
      req.userContent,
      req.systemPrompt,
      apiModelId,
      undefined,
      undefined,
      options.getProjectId?.(),
      undefined,
      undefined,
      options.getLiveBrowserSessionId?.(),
      options.getAgentId?.(),
      undefined,
      pptSkillId ? [pptSkillId] : undefined,
    );
    options.onSuccess?.();
  };
}