/**
 * Harness 自演化引擎 —— AI 分析层（Provider 抽象）
 *
 * 职责：将「最近运行日志摘要 + 指标」交给大模型分析，产出一份结构化的
 *       Harness 升级提案草稿（对应 AGENTS.md 第三章 Level 2 评估层）。
 *
 * 🔄 P0 重构（2026-06-13）：
 *   - 移除内部 Provider 解析逻辑（analyzeHarnessLogs 不再自行决定用哪个 LLM），
 *     改由调用方经 model-router.selectModel() 决策后传入 provider + model。
 *   - 这确保了每次 Harness 评估的 LLM 调用都会产生 model.route 审计留痕。
 *   - 文件从 src/lib/harness-llm.ts 迁至 src/lib/server/harness-llm.ts，
 *     与服务端模块同目录，消除跨层引用。
 *
 * ⚠️ 仅在服务端（Route Handler / lib/server）调用，切勿在客户端引入。
 */
import type { RiskLevel, HarnessMetrics } from "../../types"
import type { LlmProvider } from "./llm-provider"
import { callAnthropicStructured, callDeepSeekJson } from "./llm-provider"

/** AI 产出的 Harness 升级提案核心字段（写库前的草稿） */
export interface HarnessProposalDraft {
  problemStatement: string
  evidence: string[]
  targetComponent: string
  proposedChange: string
  riskLevel: RiskLevel
  estimatedImpact: string
  /** Markdown 评估报告（推送维护者，AGENTS.md 4.6） */
  reportMd: string
}

/** 分析结果 + 溯源信息（呼应 AGENTS.md：决策须可溯源） */
export interface HarnessAnalysis {
  draft: HarnessProposalDraft
  provider: LlmProvider
  model: string
  /** AI 分析耗时（秒） */
  durationSeconds: number
}

/** 分析输入 */
export interface HarnessAnalysisInput {
  /** 最近运行日志摘要（已截断至前 N 条） */
  logSummary: string
  /** 指标快照 */
  metrics: HarnessMetrics
  /** 调用方经 selectModel() 决策后的 Provider */
  provider: LlmProvider
  /** 调用方经 selectModel() 决策后的 Model */
  model: string
  /** 企业知识库快照（可选） */
  memoryContext?: string
}

/** 六大核心组件枚举（AGENTS.md 第四章），约束 AI 的 targetComponent */
const TARGET_COMPONENTS = [
  "任务边界",
  "上下文供给",
  "工具接入",
  "反馈闭环",
  "安全护栏",
  "进化调度器",
] as const

/** 结构化输出 JSON Schema（Anthropic structured outputs 使用） */
const PROPOSAL_SCHEMA = {
  type: "object",
  properties: {
    problemStatement: { type: "string", description: "当前 Harness 瓶颈的清晰描述" },
    evidence: {
      type: "array",
      items: { type: "string" },
      description: "支撑结论的证据（失败日志引用、性能数据等）",
    },
    targetComponent: {
      type: "string",
      enum: TARGET_COMPONENTS,
      description: "升级目标组件",
    },
    proposedChange: { type: "string", description: "具体变更建议" },
    riskLevel: { type: "string", enum: ["low", "medium", "high"], description: "风险等级" },
    estimatedImpact: { type: "string", description: "预期效果" },
    reportMd: {
      type: "string",
      description: "面向维护者的 Markdown 评估报告（含指标解读、瓶颈、建议）",
    },
  },
  required: [
    "problemStatement",
    "evidence",
    "targetComponent",
    "proposedChange",
    "riskLevel",
    "estimatedImpact",
    "reportMd",
  ],
  additionalProperties: false,
} as const

const SYSTEM_PROMPT = `你是 ORRIX 的 Harness 自演化引擎，正在执行 AGENTS.md 第三章定义的 Level 2 全系统评估。

## 🧠 知识库优先级规则（新增 - P0 必须遵守）
1. 推理时必须**优先引用企业知识库（Memory）中的数据**，包括：
   - 项目空间历史记录（ProjectLog）
   - 智能体运行日志（AgentLog）
   - 企业自定义记忆条目（Memory: short/mid/long-term）
2. 知识库数据与 LLM 通用知识冲突时，以知识库数据为准，标注「已覆盖通用结论」
3. 每条 evidence 必须标注数据来源：
   - 【来源：AgentLog-{id}】
   - 【来源：Memory-{id}】
   - 【来源：通用推理】（仅无知识库数据时使用）

## 你的任务
分析智能体最近的运行日志与指标，识别 Harness（驾驭层）的性能瓶颈，产出一份可供人工审批的升级提案（HEP）。

判断与措辞要求：
- targetComponent 必须落在六大核心组件之一：任务边界 / 上下文供给 / 工具接入 / 反馈闭环 / 安全护栏 / 进化调度器。
- evidence 必须引用具体日志或指标（含来源标注），禁止空泛套话。
- 若日志为空（最近窗口无任何运行记录），按 AGENTS.md 第五章「无日志的执行属严重违规」给出反馈闭环 / 进化调度器方向的提案。
- riskLevel 仅取 low / medium / high；涉及边界或安全护栏变更倾向 medium 或 high。
- 所有文本字段用中文。
- 这是一份升级建议，最终须经人工审批，不要假设会自动生效。`

/** 构造用户提示词 */
function buildUserPrompt({ 
  logSummary, 
  metrics,
  memoryContext 
}: Omit<HarnessAnalysisInput, "provider" | "model">): string {
  const memorySection = memoryContext 
    ? `\n企业知识库上下文（优先参考）：\n${memoryContext}\n`
    : "\n企业知识库：本次评估未提供知识库上下文，请标注「通用推理」。\n"

  return `运行日志（最近 ${metrics.windowHours} 小时，最多前 20 条）：
${logSummary}
${memorySection}
指标快照：
- 总任务数：${metrics.total}
- 失败任务数：${metrics.errors}
- 失败率：${(metrics.errorRate * 100).toFixed(1)}%
- 成功率：${(metrics.successRate * 100).toFixed(1)}%

请基于以上数据（优先使用知识库上下文）生成一份 Harness 升级提案。`
}

/** 归一化风险等级：兼容模型可能返回的 mid / 中 等旧写法 */
function normalizeRiskLevel(value: unknown): RiskLevel {
  const v = String(value ?? "").toLowerCase().trim()
  if (v === "high" || v === "高") return "high"
  if (v === "mid" || v === "medium" || v === "中") return "medium"
  return "low"
}

/** 校验并收窄 AI 返回的原始对象为 HarnessProposalDraft */
function validateDraft(raw: unknown): HarnessProposalDraft {
  if (!raw || typeof raw !== "object") {
    throw new Error("AI 返回结果不是合法对象")
  }
  const obj = raw as Record<string, unknown>

  const problemStatement = String(obj.problemStatement ?? "").trim()
  const proposedChange = String(obj.proposedChange ?? "").trim()
  const targetComponent = String(obj.targetComponent ?? "").trim()
  const estimatedImpact = String(obj.estimatedImpact ?? "").trim()

  if (!problemStatement || !proposedChange) {
    throw new Error("AI 返回结果缺少必要字段（problemStatement / proposedChange）")
  }

  const evidence = Array.isArray(obj.evidence)
    ? obj.evidence.map((e) => String(e)).filter(Boolean)
    : []

  const reportMd = String(obj.reportMd ?? "").trim()

  return {
    problemStatement,
    evidence,
    targetComponent: targetComponent || "进化调度器",
    proposedChange,
    riskLevel: normalizeRiskLevel(obj.riskLevel),
    estimatedImpact: estimatedImpact || "（模型未给出预期效果）",
    reportMd:
      reportMd ||
      `## Harness 评估报告\n\n- 问题：${problemStatement}\n- 目标组件：${targetComponent}\n- 建议：${proposedChange}`,
  }
}

/**
 * 修复 LLM 常见的"松散 JSON"缺陷，使其可通过 JSON.parse：
 * - 裸属性名（{ key: 1 }）→ 补双引号
 * - 单引号字符串（'值'）→ 转双引号
 * - 尾随逗号（[1,2,]）→ 移除
 * 采用单遍字符扫描，仅处理字符串之外的裸键/逗号，避免误伤字符串内部内容。
 */
export function repairLooseJson(text: string): string {
  let result = ""
  let inString = false
  let quoteChar = ""
  let i = 0
  const n = text.length

  while (i < n) {
    const ch = text[i]

    if (inString) {
      if (ch === "\\") {
        result += ch
        if (i + 1 < n) {
          result += text[i + 1]
          i += 2
        } else {
          i += 1
        }
        continue
      }
      if (ch === quoteChar) {
        result += '"'
        inString = false
        i += 1
        continue
      }
      if (quoteChar === "'" && ch === '"') {
        result += '\\"'
        i += 1
        continue
      }
      result += ch
      i += 1
      continue
    }

    if (ch === '"') {
      inString = true
      quoteChar = '"'
      result += '"'
      i += 1
      continue
    }
    if (ch === "'") {
      inString = true
      quoteChar = "'"
      result += '"'
      i += 1
      continue
    }
    if (ch === ",") {
      let k = i + 1
      while (k < n && (text[k] === " " || text[k] === "\t" || text[k] === "\n" || text[k] === "\r")) k += 1
      if (text[k] === "}" || text[k] === "]") {
        i += 1
        continue
      }
      result += ch
      i += 1
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j += 1
      const ident = text.slice(i, j)
      let k = j
      while (k < n && (text[k] === " " || text[k] === "\t" || text[k] === "\n" || text[k] === "\r")) k += 1
      if (text[k] === ":") {
        result += '"' + ident + '"'
        i = j
        continue
      }
      result += ident
      i = j
      continue
    }

    result += ch
    i += 1
  }

  return result
}

/**
 * 修复被 max_tokens 截断的 JSON（推理 token 挤占输出预算的典型产物：字符串/容器未闭合）。
 * 策略：回退到最后一个"结构安全点"（完整元素末尾 / 逗号 / 字符串收尾 / 完整字面量），
 * 丢弃悬挂 token，再按栈补齐闭合括号与悬挂字符串；辅以悬挂 "key" / "key": 清理。
 * 返回可 JSON.parse 的完整文本；输入无截断（括号已平衡）或无法修复时返回 null。
 */
export function repairTruncatedJson(text: string): string | null {
  const src = text.trim()
  if (!src) return null
  // 截断的 ```json fence 可能缺少闭合 ```，先剥头
  const stripped = src.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  if (!stripped.startsWith("{") && !stripped.startsWith("[")) return null

  // 首扫：收集结构安全点（切片终点，均位于字符串之外）与字符串开点
  const safePoints: number[] = []
  const stringOpens: number[] = []
  let stackDepth = 0
  let inString = false
  let escaped = false
  let tokenStart = -1
  const pushSafe = (idx: number) => {
    if (safePoints[safePoints.length - 1] !== idx) safePoints.push(idx)
  }
  const isLiteral = (t: string) =>
    /^(\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)$/.test(t)
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') {
        inString = false
        pushSafe(i + 1)
      }
      continue
    }
    if (ch === '"') {
      inString = true
      stringOpens.push(i)
      tokenStart = -1
      continue
    }
    if (ch === "{" || ch === "[") {
      stackDepth += 1
      tokenStart = -1
      continue
    }
    if (ch === "}" || ch === "]") {
      stackDepth -= 1
      pushSafe(i + 1)
      tokenStart = -1
      continue
    }
    if (ch === ",") {
      pushSafe(i) // 逗号本身不进切片（尾部逗号非法）
      tokenStart = -1
      continue
    }
    if (/[0-9a-z]/i.test(ch)) {
      if (tokenStart < 0) tokenStart = i
      continue
    }
    if (tokenStart >= 0) {
      if (isLiteral(stripped.slice(tokenStart, i).trim())) pushSafe(i)
      tokenStart = -1
    }
  }
  if (tokenStart >= 0 && isLiteral(stripped.slice(tokenStart).trim())) {
    pushSafe(stripped.length)
  }

  // 括号已平衡且不在字符串内 → 无截断
  if (!inString && stackDepth === 0) return null

  /** 扫描 base 得未闭合容器栈（切点均在字符串外，但保险起见仍处理字符串态） */
  const closeOpen = (base: string): string => {
    const st: string[] = []
    let inStr = false
    let esc = false
    for (let i = 0; i < base.length; i++) {
      const ch = base[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === "\\") esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === "{") st.push("}")
      else if (ch === "[") st.push("]")
      else if (ch === "}" || ch === "]") st.pop()
    }
    let out = base
    if (inStr) {
      // 悬挂字符串：去掉可能的悬挂反斜杠转义后闭合
      out = out.replace(/\\$/, "") + '"'
    }
    return out + st.reverse().join("")
  }

  /** 悬挂 token 清理：`"key":` → 补 null；`,"key"` / `{"key"`（有键无值）→ 丢弃该键 */
  const stripDangling = (base: string): string => {
    if (/:\s*$/.test(base)) return base.replace(/:\s*$/, ": null")
    const afterComma = base.match(/,\s*"(?:[^"\\]|\\.)*"\s*$/)
    if (afterComma && afterComma.index !== undefined) return base.slice(0, afterComma.index)
    const afterOpen = base.match(/^([\s\S]*[{\[])\s*"(?:[^"\\]|\\.)*"\s*$/)
    if (afterOpen) return afterOpen[1]
    return base
  }

  const tryParse = (s: string): string | null => {
    try {
      JSON.parse(s)
      return s
    } catch {
      return null
    }
  }

  /** 单个候选切点：切片 → 清理悬挂 token（≤3 轮）→ 闭合 → 验证 */
  const attempt = (cut: number): string | null => {
    let base = stripped.slice(0, cut).replace(/[\s,]+$/, "")
    for (let round = 0; round < 3; round++) {
      const candidate = closeOpen(base)
      const ok = tryParse(candidate)
      if (ok) return ok
      const cleaned = stripDangling(base).replace(/[\s,]+$/, "")
      if (cleaned === base) break
      base = cleaned
    }
    return null
  }

  // 候选切点（优→劣）：EOF 直接闭合悬挂字符串 → 各安全点（新→旧，最多回退 8 个）→ 首个悬挂字符串开点
  const candidates: number[] = []
  if (inString) candidates.push(stripped.length)
  for (
    let k = safePoints.length - 1;
    k >= 0 && k >= safePoints.length - 8;
    k--
  ) {
    candidates.push(safePoints[k])
  }
  if (inString && stringOpens.length > 0) {
    candidates.push(stringOpens[stringOpens.length - 1])
  }

  for (const cut of candidates) {
    const fixed = attempt(cut)
    if (fixed) return fixed
  }
  return null
}

/** 从可能含 ```json 包裹的文本中提取 JSON 并解析（含松散/截断 JSON 修复兜底） */
export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1] : trimmed

  const tryParse = (s: string): unknown | undefined => {
    try {
      return JSON.parse(s) as unknown
    } catch {
      return undefined
    }
  }

  // 1. 直接解析（严格 JSON）
  const direct = tryParse(candidate)
  if (direct !== undefined) return direct

  // 2. 兜底：截取第一个 { 到最后一个 } 的片段，先严格后修复
  const start = candidate.indexOf("{")
  const end = candidate.lastIndexOf("}")
  if (start >= 0 && end > start) {
    const sliced = candidate.slice(start, end + 1)
    const slicedDirect = tryParse(sliced)
    if (slicedDirect !== undefined) return slicedDirect
    const slicedRepaired = tryParse(repairLooseJson(sliced))
    if (slicedRepaired !== undefined) return slicedRepaired
  }

  // 3. 兜底：整体修复
  const repairedWhole = tryParse(repairLooseJson(candidate))
  if (repairedWhole !== undefined) return repairedWhole

  // 4. 兜底（2026-09-04）：截断 JSON 修复——max_tokens 截断产生的未闭合字符串/容器，
  //    repairLooseJson 无法补齐闭合括号，此处按栈补齐后解析（可先过一遍 loose 修复叠加两种缺陷）
  const truncatedDirect = repairTruncatedJson(candidate)
  if (truncatedDirect !== null) {
    const parsedTruncated = tryParse(truncatedDirect)
    if (parsedTruncated !== undefined) return parsedTruncated
  }
  const truncatedAfterLoose = repairTruncatedJson(repairLooseJson(candidate))
  if (truncatedAfterLoose !== null) {
    const parsedTruncatedLoose = tryParse(truncatedAfterLoose)
    if (parsedTruncatedLoose !== undefined) return parsedTruncatedLoose
  }

  throw new Error("无法从模型输出中解析出 JSON")
}

/**
 * Anthropic 路径：通过共享 llm-provider 调用结构化输出 + adaptive thinking。
 */
async function analyzeWithAnthropic(
  prompt: string,
  model: string,
): Promise<Omit<HarnessAnalysis, "durationSeconds">> {
  const raw = await callAnthropicStructured({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: prompt,
    schema: PROPOSAL_SCHEMA as Record<string, unknown>,
    model,
    maxTokens: 8000,
    thinking: true,
  })
  return {
    draft: validateDraft(raw),
    provider: "anthropic",
    model,
  }
}

/**
 * DeepSeek 路径：通过共享 llm-provider 调用 JSON 模式。
 */
async function analyzeWithDeepSeek(
  prompt: string,
  model: string,
): Promise<Omit<HarnessAnalysis, "durationSeconds">> {
  const raw = await callDeepSeekJson({
    systemPrompt: `${SYSTEM_PROMPT}

只输出一个 JSON 对象，不要任何额外文字或 Markdown 包裹，字段如下：
{
  "problemStatement": string,            // 问题描述
  "evidence": string[],                  // 证据列表
  "targetComponent": string,             // 任务边界|上下文供给|工具接入|反馈闭环|安全护栏|进化调度器 之一
  "proposedChange": string,              // 具体变更建议
  "riskLevel": "low" | "medium" | "high",   // 风险等级
  "estimatedImpact": string,             // 预期效果
  "reportMd": string                     // 面向维护者的 Markdown 评估报告（含指标解读、瓶颈、建议）
}`,
    userPrompt: prompt,
    model,
    maxTokens: 2048,
    temperature: 0.4,
  })
  return {
    draft: validateDraft(raw),
    provider: "deepseek",
    model,
  }
}

/**
 * 分析运行日志，产出 Harness 升级提案草稿。
 *
 * 🔄 P0 变更：provider + model 由调用方传入（调用方应先经 model-router.selectModel()
 * 决策，确保审计留痕），本函数不再自行解析环境变量选择 Provider。
 *
 * 请求失败时抛出错误，由上层 harness-eval.ts 捕获并写入 evolutionLog。
 */
export async function analyzeHarnessLogs(
  input: HarnessAnalysisInput,
): Promise<HarnessAnalysis> {
  const prompt = buildUserPrompt(input)
  const startTime = Date.now()

  let result: Omit<HarnessAnalysis, "durationSeconds">

  if (input.provider === "anthropic") {
    result = await analyzeWithAnthropic(prompt, input.model)
  } else {
    result = await analyzeWithDeepSeek(prompt, input.model)
  }

  return {
    ...result,
    durationSeconds: Math.round((Date.now() - startTime) / 100) / 10,
  }
}
