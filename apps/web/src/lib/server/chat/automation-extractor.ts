/**
 * 对话中创建自动化任务 — JSON 提取器（共享模块）
 *
 * 三域归属：Hermes Control Kernel（策略面）+ OpenClaw Execution Runtime（执行面）
 *
 * 提供两层提取：
 * 1. extractAutomationJson() — 正则匹配（快速，无网络开销）
 * 2. extractAutomationViaLLM() — LLM 从自然语言提取（兜底，可靠）
 */

import { logger } from "@/lib/logger";

/** 正则提取（6 层兜底） */
export function extractAutomationJson(content: string): {
  name: string;
  cronExpression: string;
  description?: string;
} | null {
  let jsonStr: string | null = null;

  // 模式 0：[SCHEDULE_JSON]...[/SCHEDULE_JSON]
  const m0 = content.match(/\[SCHEDULE_JSON\]\s*(\{[\s\S]*?\})\s*\[\/SCHEDULE_JSON\]/);
  if (m0) { jsonStr = m0[1].trim(); }

  // 模式 1：```hermes-automation ... ```
  if (!jsonStr) {
    const m1 = content.match(/```hermes-automation\s*([\s\S]*?)```/);
    if (m1) { jsonStr = m1[1].trim(); }
  }

  // 模式 2：hermes-automation {...}
  if (!jsonStr) {
    const m2 = content.match(/hermes-automation\s*(\{[\s\S]*?\})/i);
    if (m2) { jsonStr = m2[1].trim(); }
  }

  // 模式 3：```json...``` 含 name + cron
  if (!jsonStr) {
    const m3 = content.match(/```json\s*([\s\S]*?)```/g);
    if (m3) {
      for (const block of m3) {
        const inner = block.replace(/```json\s*|```/g, "").trim();
        if (inner.includes('"name"') && (inner.includes('"cron"') || inner.includes('"cronExpression"'))) {
          jsonStr = inner; break;
        }
      }
    }
  }

  // 模式 4：裸 JSON 含 name + cronExpression
  if (!jsonStr) {
    const m4 = content.match(/\{\s*"name"\s*:\s*"[^"]*"\s*,\s*"cron(Expression)?"\s*:\s*"[^"]*"[\s\S]*?\}/);
    if (m4) { jsonStr = m4[0].trim(); }
  }

  // 模式 5：从文本碎片拼 JSON
  if (!jsonStr) {
    const nameM = content.match(/"name"\s*:\s*"([^"]+)"/);
    const cronM = content.match(/"cron(Expression)?"\s*:\s*"([^"]+)"/);
    if (nameM && cronM) {
      const descM = content.match(/"description"\s*:\s*"([^"]*)"/);
      jsonStr = JSON.stringify({ name: nameM[1], cronExpression: cronM[2], description: descM?.[1] ?? "" });
    }
  }

  if (!jsonStr) return null;

  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(jsonStr); } catch { return null; }

  const name = (parsed.name || parsed.taskName || parsed.title) as string | undefined;
  const rawCron = (parsed.cronExpression || parsed.cron || parsed.schedule) as string | undefined;
  const description = (parsed.description || parsed.desc || parsed.detail) as string | undefined;

  if (!name || !rawCron) return null;

  let cronExpression = rawCron.trim();
  const parts = cronExpression.split(/\s+/);
  if (parts.length === 4) cronExpression = cronExpression + " *";
  else if (parts.length < 4) return null;

  return { name, cronExpression, description };
}

/** LLM 从自然语言提取（兜底） */
export async function extractAutomationViaLLM(content: string): Promise<{
  name: string;
  cronExpression: string;
  description?: string;
} | null> {
  try {
    const extractPrompt = `从以下文本中提取定时任务信息，返回纯JSON（只返回JSON）：
{"name":"任务名称","cronExpression":"0 9 * * *","description":"任务描述"}

cronExpression必须是5段Unix cron。人类可读时间转换：每天9:00→0 9 * * *，每小时→0 * * * *。

文本：
${content.slice(0, 1500)}`;

    const { callLlmText } = await import("@/lib/server/llm-provider");
    const jsonText = await callLlmText({
      provider: "deepseek",
      model: "deepseek-chat",
      systemPrompt: "你是一个JSON提取器。只返回JSON。",
      userPrompt: extractPrompt,
      maxTokens: 200,
    });

    const jsonMatch = jsonText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;

    const parsed = JSON.parse(jsonMatch[0]);
    if (!parsed.name || !(parsed.cronExpression || parsed.cron)) return null;

    let cronExpression = (parsed.cronExpression || parsed.cron).trim();
    const parts = cronExpression.split(/\s+/);
    if (parts.length === 4) cronExpression = cronExpression + " *";

    return {
      name: parsed.name,
      cronExpression,
      description: parsed.description || parsed.desc || "",
    };
  } catch (err) {
    logger.warn("[automation-extractor] LLM提取失败", {
      error: err instanceof Error ? err.message : "未知",
    });
    return null;
  }
}

/** 判断文本是否为调度确认回复 */
export function isScheduleConfirmation(content: string): boolean {
  return /(?:任务名称|Cron|调度任务|定时任务|已确认|方案已确认|确认执行|确认创建)/.test(content)
    && /\d+\s+\*|每天|每周|每小时|工作日/.test(content);
}
