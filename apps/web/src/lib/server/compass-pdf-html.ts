/**
 * 诊断罗盘 · PDF 打印 HTML 构建器（服务端纯函数）
 *
 * 遵循 pdf 技能规范（anthropics/skills/pdf · Report/文档工作流）：
 * - `@page` 显式 A4 + 统一页边距（禁浏览器默认边距导致的偏移/白边）
 * - html/body 背景与内容画布一致（白色文档 → 白色 body，杜绝子像素白边）
 * - 真实分页规则：h2/h3 break-after: avoid（孤儿标题）、tr break-inside: avoid、
 *   thead display: table-header-group（跨页表头重复）、orphans/widows ≥ 2
 * - CJK 字体栈：本地字体优先 + 通用族兜底（FONT_NO_FALLBACK 红线），line-break: strict
 * - 全文 ≤ 5 色（墨色/灰线/浅底/品牌紫/白），正文页无装饰边框
 * - LLM 产物落地前剥离 <script> 与内联事件，配合 Playwright 关 JS 双保险
 */

import { marked } from "marked";
import type { CompassFiveGetsChecklist, CompassSubmission } from "@orrix/agent-os/event-contracts";

const CJK_FONT_STACK =
  '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", "WenQuanYi Micro Hei", sans-serif';

const BASE_CSS = `
  @page { size: A4; margin: 16mm 14mm 18mm; }
  html, body { margin: 0; padding: 0; background: #ffffff; }
  body {
    font-family: ${CJK_FONT_STACK};
    color: #1f2937;
    font-size: 11pt;
    line-height: 1.75;
    line-break: strict;
    overflow-wrap: break-word;
  }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font-size: 20pt; line-height: 1.4; margin: 0 0 4mm; color: #111827; }
  h2 {
    font-size: 15pt; margin: 8mm 0 3mm; color: #111827;
    border-left: 4px solid #7c5cff; padding-left: 3mm;
    break-after: avoid; page-break-after: avoid;
  }
  h3 { font-size: 12.5pt; margin: 5mm 0 2mm; color: #111827; break-after: avoid; page-break-after: avoid; }
  p { margin: 2mm 0; orphans: 2; widows: 2; }
  li { margin: 1mm 0; }
  strong { color: #111827; }
  table { width: 100%; border-collapse: collapse; margin: 4mm 0; font-size: 9.5pt; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 0.6pt solid #9ca3af; padding: 2mm 2.5mm; text-align: left; vertical-align: top; }
  th { background: #f3f4f6; font-weight: 600; color: #111827; }
  blockquote {
    margin: 3mm 0; padding: 1.5mm 4mm; color: #374151;
    border-left: 3px solid #7c5cff; background: #f9fafb;
    break-inside: avoid; page-break-inside: avoid;
  }
  code { font-family: Consolas, monospace; font-size: 9.5pt; background: #f3f4f6; padding: 0 1mm; }
  pre { background: #f3f4f6; border: 0.6pt solid #9ca3af; padding: 3mm; overflow-wrap: break-word; white-space: pre-wrap; }
  hr { border: none; border-top: 0.6pt solid #d1d5db; margin: 6mm 0; }
  .doc-header { border-bottom: 2px solid #111827; padding-bottom: 4mm; margin-bottom: 8mm; }
  .doc-header .doc-title { font-size: 21pt; font-weight: 700; color: #111827; line-height: 1.35; }
  .doc-header .doc-meta { font-size: 9.5pt; color: #6b7280; margin-top: 2mm; }
  .kv-table { margin-top: 2mm; }
  .sign-item { border: 0.6pt solid #9ca3af; border-radius: 2mm; padding: 3mm 4mm; margin: 3mm 0; break-inside: avoid; page-break-inside: avoid; }
  .sign-item .sign-title { font-size: 11.5pt; font-weight: 700; color: #111827; margin-bottom: 1.5mm; }
  .sign-item .sign-body { font-size: 10.5pt; color: #374151; }
  .sign-item .sign-confirmed { color: #15803d; font-weight: 600; }
  .sign-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 4mm; margin-top: 1.5mm; }
  .sign-grid .field .label { font-size: 9pt; color: #6b7280; }
  .sign-grid .field .value { font-size: 10.5pt; color: #111827; border-bottom: 0.6pt solid #9ca3af; padding-bottom: 1mm; min-height: 6mm; }
`;

/** 剥离 LLM 产物中的脚本与内联事件（配合 Playwright 关 JS 双保险） */
function sanitizeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

/** Markdown → 打印正文 HTML（GFM 表格/列表/条形图字符原样保留） */
export function markdownToPrintHtml(markdown: string): string {
  marked.setOptions({ gfm: true, breaks: false });
  const html = marked.parse(markdown, { async: false });
  return sanitizeHtml(typeof html === "string" ? html : "");
}

function headerBlock(title: string, meta?: string): string {
  const metaHtml = meta ? `<div class="doc-meta">${escapeHtml(meta)}</div>` : "";
  return `<div class="doc-header"><div class="doc-title">${escapeHtml(title)}</div>${metaHtml}</div>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapDocument(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>${BASE_CSS}</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

export interface ProposalPdfInput {
  title: string;
  meta?: string;
  markdown: string;
}

/** 《90 天数字员工定制部署方案》打印 HTML */
export function renderProposalHtml(input: ProposalPdfInput): string {
  const body = `${headerBlock(input.title, input.meta)}
${markdownToPrintHtml(input.markdown)}`;
  return wrapDocument(input.title, body);
}

export interface SignoffPdfInput {
  title: string;
  meta?: string;
  submission: CompassSubmission;
  fiveGets: CompassFiveGetsChecklist;
}

/** 《首访五拿立项确认单》打印 HTML（含套餐 3 知识库样本移交项） */
export function renderSignoffHtml(input: SignoffPdfInput): string {
  const { submission, fiveGets } = input;
  const isKnowledge = submission.packageMode === "knowledge_infra";
  const connectorQuestion = "gov-connectors";
  const rawConnectors = submission.xGovernance[connectorQuestion];

  const signItem = (index: number, title: string, body: string, confirmed?: boolean) => `
  <div class="sign-item">
    <div class="sign-title">${index}. ${escapeHtml(title)}${confirmed === true ? ' <span class="sign-confirmed">✓ 已确认</span>' : ""}</div>
    <div class="sign-body">${body}</div>
  </div>`;

  const goalLabel =
    submission.clientProfile.coreGoal === "save_labor"
      ? "省人账 · 释放前线重复工时"
      : submission.clientProfile.coreGoal === "save_money"
        ? "省钱账 · 防失血与跑冒滴漏"
        : submission.clientProfile.coreGoal === "save_time"
          ? "抢时账 · 响应制胜防退单"
          : "未确认（待二次访谈）";

  const body = `${headerBlock(input.title, input.meta)}
${signItem(1, "拿「唯一目标」", `90 天唯一核心目标：<strong>${goalLabel}</strong>`, fiveGets.uniqueGoalConfirmed)}
${signItem(
  2,
  "拿「试点范围」",
  fiveGets.pilotScope
    ? escapeHtml(fiveGets.pilotScope)
    : "待确认：先行的门店 / 团队 / 场景尚未填写",
  Boolean(fiveGets.pilotScope.trim()),
)}
${signItem(
  3,
  "拿「预算区间与决策链」",
  `<div class="sign-grid">
    <div class="field"><div class="label">预算区间（本地货币/月）</div><div class="value">${escapeHtml(fiveGets.budgetRange) || "待确认"}</div></div>
    <div class="field"><div class="label">最终决策人</div><div class="value">${escapeHtml(fiveGets.decisionMaker) || "待确认"}</div></div>
  </div>`,
  Boolean(fiveGets.budgetRange.trim() && fiveGets.decisionMaker.trim()),
)}
${signItem(
  4,
  "拿「数据钥匙」开放清单",
  Array.isArray(rawConnectors) && rawConnectors.length
    ? `首期开放：${rawConnectors.map((v) => escapeHtml(String(v))).join("、")}`
    : "待确认：首期通道尚未勾选",
  fiveGets.dataKeysConfirmed && Array.isArray(rawConnectors) && rawConnectors.length > 0,
)}
${signItem(
  5,
  "拿「下次会议与立项时间表」",
  `<div class="sign-grid">
    <div class="field"><div class="label">下次会议日期</div><div class="value">${escapeHtml(fiveGets.nextMeetingDate) || "待定"}</div></div>
    <div class="field"><div class="label">立项启动日期</div><div class="value">${escapeHtml(fiveGets.kickoffDate) || "待定"}</div></div>
  </div>`,
  Boolean(fiveGets.nextMeetingDate && fiveGets.kickoffDate),
)}
${
  isKnowledge
    ? signItem(
        6,
        "拿「知识库测试集」移交承诺（套餐 3 专属）",
        "首批 50 份高价值非结构化文档（含复杂表格/扫描件）移交测试：用于清洗管线调优与检索准确率验收",
        fiveGets.knowledgeSampleHandoverConfirmed,
      )
    : ""
}
<table class="kv-table">
  <thead><tr><th>签核区</th><th>签署</th></tr></thead>
  <tbody>
    <tr><td>客户签核人 / 职位</td><td>${escapeHtml(fiveGets.clientSigner) || "＿＿＿＿"}（${escapeHtml(fiveGets.clientTitle) || "职位"}）</td></tr>
    <tr><td>我方顾问</td><td>${escapeHtml(fiveGets.consultant) || "＿＿＿＿"}</td></tr>
    <tr><td>签核日期</td><td>${new Date().toISOString().slice(0, 10)}</td></tr>
  </tbody>
</table>`;
  return wrapDocument(input.title, body);
}
