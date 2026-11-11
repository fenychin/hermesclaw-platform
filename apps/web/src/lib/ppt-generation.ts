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
 * slides-only 生成模式（2026-11-04 根源修复，对齐 guizang-ppt-skill 原版工作流）：
 * 原版技能从不一次性生成整份 HTML——模板（template.html / template-swiss.html）
 * 预先承载 CSS / WebGL 背景 / 翻页 JS / 动效引擎，作者只填 <!-- SLIDES_HERE -->。
 * 此前让模型从零输出完整文档，10 页 deck 体量（15k-30k tokens）+ glm-5.3 常思考
 * reasoning 占额，必然撞输出上限被截断（实测 32768 预算打满、救捞后仅剩 3 页）。
 * 现改为：模型只输出 `<section class="slide">` 页面块（首行 deck-style 标记声明风格，
 * 可选 deck-accent 标记声明高亮色），服务端 stitchPptDeck（ppt-deck-stitch.ts）把页面块
 * 拼接进官方模板产出完整自包含单文件 HTML——模板双通道解析（磁盘 vendored 资产优先，
 * 缺失时内嵌 bundle 兜底，见 ppt-deck-template-bundle.ts），任何部署形态下拼接不再失败；
 * 拼接/QA 产物由 chat-route-service 以 ```html 围栏回填消息终稿（2026-11-11），前端
 * 预览 / 下载 / 交付物沉淀三链路首次生成交付即全部可用。类名摘要均逐项核对过模板 <style>。
 *
 * 设计约束：
 *  - 业务语义由前端在此处收敛，后端无需新增协议。
 *  - userContent 自带报告摘录 → 即使对话上下文丢失也能基于报告生成，避免"无记忆"。
 *  - systemPrompt 明确"这是演示文稿生成，不是联网研究"，并强制单 ```html 代码块。
 */

import type { ResearchReportBodyV2 } from "@orrix/agent-os/event-contracts";

/** 可选的演示 PPT 视觉风格（对齐 guizang-ppt-skill 的 Style A / Style B） */
export interface PptStylePreset {
  id: "A" | "B";
  /** 简短展示名 */
  label: string;
  /** 一句话风格说明（展示与注入 prompt 复用） */
  description: string;
  /**
   * 注入 systemPrompt 的模板速查（slides-only 模式）：页面骨架、真实存在的模板类名、
   * 版式组合、动效配方名与主题标记。类名逐项核对过 vendored 模板 <style>，禁止虚构。
   */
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

/**
 * 默认风格（2026-11-11 起改为 Style B · 瑞士国际主义）：
 * 指引卡片不再展示风格选择（Style B 固化为默认，不在前端露出），
 * 用户仅选页数即可生成。Style A 仍保留为显式指定的可选预设。
 */
export const PPT_DEFAULT_STYLE_ID: PptStylePreset["id"] = "B";

/** 报告摘录注入 prompt 的硬上限（防超长导致请求体过大） */
const REPORT_EXCERPT_LIMIT = 12000;

export const PPT_STYLE_PRESETS: PptStylePreset[] = [
  {
    id: "A",
    label: "Style A · 电子杂志 × 电子墨水",
    description: "杂志编辑部式大标题、章节编号、纸感主题色（默认）",
    systemDetail: [
      `【Style A · 电子杂志 × 电子墨水 · 模板速查】`,
      `页面骨架：<section class="slide [hero] [light|dark]">——light=纸底墨字，dark=墨底纸字，hero=大标题页（封面/幕封/金句），query=悬念提问页；每页必须带 light 或 dark。内容直接放 section 内（页眉页码由模板 chrome 承载）。`,
      `字体三分工（模板预设，勿自设 font-family）：大标题衬线 .h-hero / .h-xl / .h-sub / .h-md；导语 .lead；元数据等宽 .kicker / .meta-row。`,
      `版式组合（只用这些真实类名）：`,
      `· 封面/幕封：hero 页 + 超大 .h-hero + .kicker + .meta-row；章节编号用 .meta-row 标注（01 / 02 …）。`,
      `· 数据大字报：.stat-card > .stat-label + .stat-nb（超大数字）+ .stat-unit + .stat-note，多指标并排用 .grid-3 / .grid-4 / .grid-6。`,
      `· 流水线：.pipeline-section > .pipeline-label + .pipeline > .step > .step-nb + .step-title + .step-desc。`,
      `· 多列网格：.grid-2-7-5 / .grid-2-6-6 / .grid-2-8-4 / .grid-3-3 / .grid-3 / .grid-4 / .grid-6。`,
      `· 大引用/金句页：hero 或 query 页 + 超大 .h-hero 引文 + .meta-row 署名。`,
      `· 点缀：.callout + .callout-src（注释框）、.hi（高亮下划线）、.rule（细分隔线）、.foot（页脚注记）。`,
      `动效配方（data-animate 可选值）：hero / cascade（默认）/ directional（配 data-anim="left|right|divider"）/ quote（配 data-anim="line"）/ pipeline。`,
      // 主题标记说明文案含 guizang-ppt-skill themes.md 主题 token（hex 值仅供模型选色参考）
      `主题标记 deck-accent 可选值：ink（墨水经典 #0a0a0b/#f1efea，默认）/ porcelain（靛蓝瓷）/ forest（森林墨）/ kraft（牛皮纸）/ dune（沙丘）。一套 PPT 只用一套主题。`,
    ].join("\n"),
  },
  {
    id: "B",
    label: "Style B · 瑞士国际主义",
    description: "无衬线网格 + IKB/柠檬黄/柠檬绿/安全橙高亮",
    systemDetail: [
      `【Style B · 瑞士国际主义 · 模板速查】`,
      `页面骨架：<section class="slide [hero|dark|accent|grey|split]">——默认白底；dark=近黑底；accent=满屏高亮色反白（封面/结语推荐）；grey=灰底；split=左右分屏（内放两个 .half）；hero=大字页。除 split 外，section 内第一层放 .canvas-card 容器 div 承载内容，首位放 .chrome 或 .chrome-min 页眉（.l 左侧 deck 标题 / .r 右侧「编号 · 01 / NN」）。`,
      `字体（模板预设，勿自设 font-family）：大字 .h-hero / .h-xl（weight 200）；中标题 .h-md / .h-sub；导语 .lead；正文 .t-body / .t-body-sm / .t-body-emp；小标 .t-cat；等宽标注 .t-meta / .kicker / .meta-row；超大数字 .num-mega / .name-mega / .kpi-big / .kpi-mid / .kpi-thin。`,
      `卡片（四类互斥，同页同款统一；card-accent 全 deck 只允许一张）：.card-fill（灰底默认）/ .card-ink（反白）/ .card-accent（高亮焦点）/ .ink-block / .grey-block / .sub-card。`,
      `网格：.grid-12 + .span-2 … .span-12；.grid-2-7-5 / .grid-2-6-6 / .grid-2-8-4 / .grid-2-4-8 / .grid-3-3 / .grid-3 / .grid-4 / .grid-6；分屏 .split-half。`,
      `数据页（必须有真实数据）：横向条形 .h-bar-chart > .bar-row（.row-lbl + .row-val + .row-fill，fill 宽度=数值百分比）；纵向塔 .bar-tower / .bar-towers；KPI 格 .kpi-cell / .kpi-row-4；账单列表 .stack-block / .stack-row。`,
      `时间线：纵向 .timeline-v > .tl-node；横向 .timeline-h > .th-node。`,
      `装饰（只做几何，不做渐变/阴影/圆角）：.dot-mat / .ring-mat / .cross-mat / .dots / .dots-fine / .dots-bold / .hatch / .rule / .underline-accent / .mark。`,
      `图片位：.frame-img + .img-cap（无图时用纯色块占位）+ .fit-contain；贴底元素用 .nav-safe-bottom。`,
      `动效配方（data-animate 可选值）：hero / progression / statement / grid-reveal / stack-build / measure-up / bar-grow / duo-mirror / split-statement / timeline-walk / manifesto / three-forces / loop-form / matrix-fill / field-notes / system-diagram / why-now / four-cards / stacked-ledger / tech-spec / image-hero（未知配方名自动退化为淡入，安全）。`,
      // 主题标记说明文案含 guizang-ppt-skill Style B 主题 token（hex 值以 vendored
      // references/themes-swiss.md 为准，仅供模型选色参考）
      `主题标记 deck-accent 可选值：ikb（国际克莱因蓝 #002FA7，默认）/ lemon（柠檬黄 #FFD500）/ lime（柠檬绿 #C5E803）/ orange（安全橙 #FF6B35）。高亮色全套 PPT 只选一种。`,
      ``,
      `【版式白名单 · Style B 全部页面只允许以下 6 种结构（2026-11-04 版式面收缩，防溢出重叠）】`,
      `① 封面/结语页：slide accent（或 dark）+ .canvas-card + .chrome-min + .t-meta kicker + .h-hero 大标题 + .lead + 底部 .meta-row 数据行。`,
      `② 观点/章节页：kicker + .h-xl 标题 + .lead + .rule 分隔线（深浅底均可）。`,
      `③ KPI 数据页：.kpi-row-4 或 .grid-4 + .kpi-cell（每页 ≤ 4 格）；数字 .num-mega 且字号必须 min(6vw,10vh)，标签 .t-meta 独立成行放数字下方，禁止与数字同格叠放。`,
      `④ 条形对比页：.h-bar-chart + .bar-row（每页 ≤ 6 行，.row-lbl / .row-val / .row-fill 宽度=数值%）。`,
      `⑤ 双栏对比页：.grid-2-7-5 或 .duo-compare 两栏，每栏 ≤ 5 条要点。`,
      `⑥ 清单/总结页：.stack-block / .stack-row（每页 ≤ 5 块）。`,
      `【禁用】（出现即废稿）：.pos-absolute / .split / .timeline-v / .timeline-h / .image-hero* / .system-diagram / .loop-diagram / .matrix-* / .brief-grid / .brief-card / .why-now-grid / .four-cards / .three-forces / .stacked-ledger / .ledger-row / .tech-spec / .cover-split / .closing-split / .bar-tower / .bar-towers / .spec-bars；动效配方仅允许 statement / hero / grid-reveal / bar-grow / manifesto / stack-build。`,
    ].join("\n"),
  },
];

/** 根据风格 id 取预设（未知/缺省 id 回退默认风格），key 可为 undefined */
export function getPptStylePreset(id?: string): PptStylePreset {
  return (
    PPT_STYLE_PRESETS.find((s) => s.id === id) ??
    getPptStylePresetById(PPT_DEFAULT_STYLE_ID)
  );
}

/** 按精确 id 取预设（内部兜底用，不再递归） */
function getPptStylePresetById(id: PptStylePreset["id"]): PptStylePreset {
  return PPT_STYLE_PRESETS.find((s) => s.id === id) ?? PPT_STYLE_PRESETS[0];
}

/** 各风格可用的 deck-accent 主题键（与 ppt-deck-stitch 的调色板键一致） */
const ACCENT_KEYS: Record<PptStylePreset["id"], string> = {
  A: "ink / porcelain / forest / kraft / dune",
  B: "ikb / lemon / lime / orange",
};

/**
 * slides-only 生成指令的识别标记（2026-11-04）：
 * 服务端（chat-route-service）据此识别「PPT 幻灯片生成轮」，把会话历史裁剪为仅当前
 * 用户消息——报告摘录已随 systemPrompt 注入，历史中的旧交付物（单条可达数万 token）
 * 只会滚大输入、加剧上游限流，对生成质量无益。
 */
export const PPT_SLIDES_SYSTEM_PROMPT_MARKER = "制作 HTML 演示文稿 PPT";

/** 判定一个 systemPrompt 是否为 slides-only PPT 生成指令 */
export function isPptSlidesSystemPrompt(systemPrompt: string | undefined | null): boolean {
  return Boolean(systemPrompt && systemPrompt.includes(PPT_SLIDES_SYSTEM_PROMPT_MARKER));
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

/** 主题节奏约束（每页 section 的 light/dark 交替与 hero 配比） */
function themeRhythmRule(styleId: PptStylePreset["id"]): string {
  if (styleId === "B") {
    return `每页在 默认白底 / dark / accent / grey 中选择并交替，连续同主题不超过 2 页；封面与结语推荐 accent 满屏高亮；≥8 页时至少 1 个 dark 或 accent 页 + 至少 1 个白底 hero 页。`;
  }
  return `每页必须带 light 或 dark 并交替，连续同主题不超过 2 页；hero 页用于封面/幕封/大引用；≥8 页时至少 1 个 hero dark + 至少 1 个 hero light。`;
}

/** 版式多样性约束（防连续同构页） */
function layoutDiversityRule(styleId: PptStylePreset["id"]): string {
  if (styleId === "B") {
    return `在下方「版式白名单」6 种结构内交替选用；禁止连续 3 页同一种主体结构（如连续三页 头部+grid+card）。`;
  }
  return `数据大字报 / 流水线 / 网格 / 引用 / 图文等主体版式交替出现，禁止连续 3 页同一种主体结构。`;
}

/**
 * 组装一份演示 PPT 生成指令（slides-only 模式，2026-11-04）。
 *
 * 拆分为两层，避免在对话里把完整提示词/报告摘录铺成一屏：
 * - userContent（会作为用户消息气泡显示在对话中）：仅一行简洁指令；
 * - systemPrompt（注入模型、界面不展示）：完整生成规则 + 模板速查 + 报告内容摘录。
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
    `请直接输出单个 \`\`\`html 代码块（只含幻灯片页面块与 deck-style 声明，平台自动装配 guizang 官方模板），内容取材自该报告；详细的风格约定、页数要求与取材范围以随行的生成要求为准。`,
  ].join("\n");

  const systemPrompt = [
    `你正在根据用户提供的一份「深度研究报告内容摘录」制作 HTML 演示文稿 PPT。平台已内置 guizang-ppt-skill 官方模板（承载全部 CSS / WebGL 背景 / 键盘·滚轮·触屏翻页 / 动效引擎 / ESC 索引），你只负责产出幻灯片页面本身，由平台自动装配成完整单文件 HTML。`,
    ``,
    `## 任务定性（一次性成稿，禁止交互）`,
    `1. 这是「演示文稿生成」任务，不是联网研究任务。禁止将其理解为"研究如何制作 PPT"或发起联网搜索；直接基于摘录内容制作幻灯片即可，内容一律来自摘录，不得编造摘录中不存在的事实。`,
    `2. 你必须在本次回复中一次性输出成品，禁止向用户提出任何澄清问题（风格/受众/素材等已由本指令全部指定）；也不要说明"接下来将做什么"——直接给出最终代码。`,
    `3. 你处于无文件系统的对话沙箱：禁止引用"读取模板文件/参考文件/图片目录"等操作，禁止引用本地或外部图片资源；需要配图处用主题色纯色块或几何装饰（点阵/色块/细线）占位。`,
    ``,
    `## 输出格式（最高优先级，违反即废稿）`,
    `4. <html>/<head>/<style>/<script>/翻页 JS 全部由平台模板承载——你严禁输出 <!DOCTYPE、<html>、</html>、<head>、<body>、<style>、<script> 标签，严禁自写 CSS 或 JS。`,
    `5. 全部输出放在单个 \`\`\`html 代码块中，内容依次为：`,
    `   - 第一行风格标记：<!-- deck-style:${style.id} -->`,
    `   - 第二行高亮色标记（可选）：<!-- deck-accent:键 -->，键从 ${ACCENT_KEYS[style.id]} 中选一个；省略则用模板默认主题。`,
    `   - 之后：恰好 ${pages} 个连续的 <section class="slide …">…</section> 页面块，页与页之间直接相邻，禁止任何包裹容器。`,
    `6. 每页必须是一个独立的 <section class="slide …"> 全屏页元素（禁止用 <div> 充当页容器）；翻页、动效、索引全部由模板脚本承载，页面代码里禁止出现任何 JS。`,
    ``,
    `## 页面规划（共 ${pages} 页）`,
    `7. 覆盖：封面、研究概要、核心发现、对比/数据、分章节内容、方案建议、局限与结语。务必输出恰好 ${pages} 页。`,
    `8. 主题节奏：${themeRhythmRule(style.id)}`,
    `9. 版式多样性：${layoutDiversityRule(style.id)}`,
    `10. 中文大标题必须双约束限高 font-size:min(Xvw,Yvh)；${style.id === "B" ? "字号下限：meta/图表标签 14px、caption 16px、正文 18px；" : ""}字号越大字重越细（封面大字 weight 200-300，正文 400-500）。`,
    `11. 数据页必须使用摘录中的真实数据，不能靠文案硬填；图表用纯 HTML/CSS 结构呈现（条形=色块宽度、时间线=节点列表）。`,
    ``,
    `## ${style.label} 模板速查（类名必须全部来自下方清单，禁止自造新类；微调一律 style="…" 内联）`,
    style.systemDetail,
    ``,
    `## 版式与空间硬纪律（防重叠溢出，违反即废稿）`,
    `12. 一切元素只允许出现在网格/文档流中：严禁 position:absolute（含模板类 .pos-absolute）、严禁负 margin、严禁 transform 平移叠层——绝对定位是文字互相压盖的唯一来源。`,
    `13. 一切大字号必须 font-size:min(Xvw,Yvh) 双约束；数字/单位（万、亿、%）与标签分层：数字独占一行，标签 .t-meta 独立成行放数字下方，禁止同行塞多组「数字+标签」。`,
    `14. 每页容量上限：正文要点 ≤ 5 条、KPI ≤ 4 格、条形 ≤ 6 行；内容总高 ≤ 66vh（模板 chrome 与页脚占其余）——超出必须拆成两页，宁可多页，严禁塞页。`,
    ``,
    `## 装饰纪律（防输出膨胀）`,
    `15. 装饰类（.dots / .dot-mat / .ring-mat / .cross-mat / .hatch / .geo-* 等）是 CSS 图案类：写 1 个容器 div 即可，由模板背景渲染——严禁逐个手写点阵/网格/十字的子元素（一张页里同装饰类子元素 ≤ 4 个），严禁为图案写内联 SVG data-URI（data:image/svg+xml）、base64 或自定义 mask 图案；大面积纹理用 CSS repeating-linear-gradient 一行表达。`,
    `16. 每页密度锚点（${style.label} 示例，其余页面保持同等密度）：`,
    ...(style.id === "B"
      ? [
          `    <section class="slide dark" data-animate="statement">`,
          `      <div class="canvas-card"><div class="chrome-min"><div class="l">标题 · 编号</div><div class="r">02 / 10</div></div>`,
          `      <div data-anim="kicker" class="t-meta">SECTION EN</div>`,
          `      <h2 data-anim="title" class="h-xl">核心论点 ≤ 12 字</h2>`,
          `      <p data-anim="lead" class="lead">一句 1-2 行支撑论据，数据来自摘录。</p>`,
          `      <div class="rule"></div>`,
          `      </div>`,
          `    </section>`,
        ]
      : [
          `    <section class="slide dark" data-animate="hero">`,
          `      <div data-anim="kicker" class="kicker">SECTION EN</div>`,
          `      <h1 data-anim="title" class="h-hero">核心论点 ≤ 12 字</h1>`,
          `      <p data-anim="lead" class="lead">一句 1-2 行支撑论据，数据来自摘录。</p>`,
          `      <div class="meta-row">来源 · 页码</div>`,
          `    </section>`,
        ]),
    `    （≈10 行 / ≤ 1.5KB；数据页可到 ~60 行，任何页严禁超过 ~80 行 / ~4KB）`,
    ``,
    `## 输出预算纪律（防截断，最高优先级）`,
    `17. 以密度锚点为基准：10 页 deck 全部源码目标 ≤ 30KB；写完一页立即进入下一页，禁止回头扩写。`,
    `18. 禁止 base64 图片、大段第三方库代码、自写 shader 或动画库；禁止 <style>/<script> 块（模板已承载全部样式与脚本）。`,
    `19. 页面必须逐页完整闭合；若预算吃紧，宁可输出较少的完整页，也绝不输出被截断的半页 HTML。`,
    `20. 输出前自检：section 数量 = ${pages}、每页 data-animate 命中配方清单、类名全部在速查清单内、标签闭合、无装饰元素堆砌；然后直接输出代码块，不要任何解释文字。`,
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
 *
 * slides-only 交付链（2026-11-04）：模型只输出幻灯片页面块，服务端
 * stitchPptDeck 把页面块拼接进 vendored guizang 官方模板（CSS/WebGL/翻页 JS 零生成成本），
 * 并经 kernel transformFinalContent 替换帧回传完整 HTML——前端预览、落库、
 * 交付物沉淀全部拿到成品文档。模板缺失/输出不符合 slides-only 形态时自动
 * 回退原始链路（Fail-safe），不阻断对话。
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
    options.sendMessage(
      req.userContent,
      req.systemPrompt,
      options.getModelId(),
      undefined,
      undefined,
      options.getProjectId?.(),
      undefined,
      undefined,
      options.getLiveBrowserSessionId?.(),
      options.getAgentId?.(),
    );
    options.onSuccess?.();
  };
}
