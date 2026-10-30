import { NextRequest } from "next/server";
import { rateLimit, getClientIp } from "@/lib/rate-limit";
import { buildWorkspaceContext } from "@/lib/workspace";
import { requireRestrictedPageApiAccess } from "@/lib/server/restricted-page-access";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { CompassSubmissionSchema } from "@orrix/agent-os/event-contracts";
import { streamCompassProposal } from "@/lib/server/compass-proposal-engine";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import {
  COUNTRY_BASELINES,
  findIndustry,
  PACKAGE_DEFINITIONS,
} from "@/lib/compass/country-industry-const";

export const runtime = "nodejs";

/**
 * 全球企业 AI 诊断罗盘 V2 —— 定制方案生成（SSE 流式 + 即时落库）
 *
 * 输入：CompassSubmission（契约层 zod schema 严格校验，前后端共享类型）
 * 输出：text/event-stream，逐 delta 推送《90 天数字员工定制部署方案》Markdown
 *
 * 即时落库：流式完成后自动写入独立诊断方案库（compass_proposals），
 * 记录方案全文、生成引擎与降级标注 —— 历史方案可随时查阅 / 打印 PDF，
 * 避免重复生成浪费 Token。落库失败不阻断方案输出（仅记日志）。
 *
 * SSE 事件协议：
 *   {"delta": "..."}                     文本增量（LLM 或模板引擎共用）
 *   {"reasoning": "..."}                 思考通道增量（推理模型思考过程，前端滚动展示防卡死观感）
 *   {"fallback": true, "notice": {...}}  降级状态标注（三段式业务说明；discardPartial 时前端丢弃残文）
 *   {"saved": {"id": "..."}}             落库完成（前端据此刷新历史列表）
 *   data: [DONE]                         结束标记
 */

const MAX_BODY_BYTES = 256 * 1024;
/** 低于该长度的生成结果不入库（空跑/中止防护） */
const MIN_SAVE_CHARS = 200;

function sseData(json: Record<string, unknown>): string {
  return `data: ${JSON.stringify(json)}\n\n`;
}

export async function POST(req: NextRequest) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(req);
  if (denied) return denied;

  const ip = getClientIp(req);
  if (!rateLimit(ip, 10, 60_000)) {
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });
  }

  // 契约先行：CompassSubmissionSchema（前后端共享）严格校验
  let submission: import("@orrix/agent-os/event-contracts").CompassSubmission;
  try {
    const rawText = await req.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return Response.json({ error: "请求体过大" }, { status: 413 });
    }
    const parsed = CompassSubmissionSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success) {
      return Response.json(
        { error: "问卷载荷不符合契约（CompassSubmission）", detail: parsed.error.issues.slice(0, 5) },
        { status: 400 },
      );
    }
    submission = parsed.data;
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const ctx = await buildWorkspaceContext(req);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      // 自我升级：本工作区历史高频场景 → 蓝图推荐态与 LLM 载荷（失败静默降级为无洞察）
      let insights: Record<string, number> | undefined;
      try {
        const rows = await prisma.compassProposal.findMany({
          where: { workspaceId: ctx.workspaceId },
          orderBy: { createdAt: "desc" },
          take: 200,
          select: { submissionJson: true },
        });
        const counts: Record<string, number> = {};
        for (const row of rows) {
          try {
            const snap = JSON.parse(row.submissionJson) as Record<string, Record<string, unknown>>;
            for (const key of ["marketingAgent", "salesAgent", "csAgent", "opsAgent", "hrAgent", "financeAgent", "xGovernance"]) {
              for (const [qid, value] of Object.entries(snap[key] ?? {})) {
                if ((Array.isArray(value) ? value.length : 1) > 0) counts[qid] = (counts[qid] ?? 0) + 1;
              }
            }
          } catch { /* 跳过损坏快照 */ }
        }
        insights = counts;
      } catch { /* 洞察失败不影响生成 */ }

      try {
        let fullText = "";
        const result = await streamCompassProposal({
          submission,
          insights,
          onDelta: (text) => {
            if (text) {
              fullText += text;
              safeEnqueue(sseData({ delta: text }));
            }
          },
          onReasoning: (text) => {
            if (text) safeEnqueue(sseData({ reasoning: text }));
          },
          onFallback: (notice) => {
            // 截断/中断场景：丢弃已接收的残文，库与前端只呈现完整模板方案
            if (notice.discardPartial) fullText = "";
            safeEnqueue(sseData({ fallback: true, notice }));
          },
          signal: req.signal,
        });

        // ── 即时落库（独立诊断方案库）：失败不阻断方案输出 ──
        if (fullText.trim().length >= MIN_SAVE_CHARS) {
          try {
            const baseline = COUNTRY_BASELINES[submission.country];
            const pkg = PACKAGE_DEFINITIONS.find((p) => p.id === submission.packageMode);
            const industry = findIndustry(submission.country, submission.clientProfile.industryId);
            const created = await prisma.compassProposal.create({
              data: {
                workspaceId: ctx.workspaceId,
                clientName: submission.clientProfile.clientName || "未命名客户",
                country: submission.country,
                packageMode: submission.packageMode,
                industryId: submission.clientProfile.industryId,
                industryName: industry?.name ?? "",
                surveyMode: submission.mode,
                title: `${submission.clientProfile.clientName || "未命名客户"} · ${baseline.flag} ${baseline.label} · ${pkg?.name ?? submission.packageMode}`,
                planMarkdown: fullText,
                submissionJson: JSON.stringify(submission),
                engine: result.engine,
                fallbackUsed: result.fallbackUsed,
              },
              select: { id: true, title: true },
            });
            safeEnqueue(sseData({ saved: { id: created.id } }));
            const titleSnapshot = created.title;
            // 审计留痕：将成为项目规则核心附件的产物，生成即留痕（失败不阻断输出）
            void writeAuditLog({
              actor: ctx.userId ?? "compass-workbench",
              action: AuditAction.COMPASS_PROPOSAL_GENERATED,
              targetType: "compassProposal",
              targetId: created.id,
              workspaceId: ctx.workspaceId,
              riskLevel: "low",
              detail: `方案生成并落库：${titleSnapshot}`,
              contextSnapshot: {
                country: submission.country,
                packageMode: submission.packageMode,
                engine: result.engine,
                fallbackUsed: result.fallbackUsed,
              },
            }).catch(() => undefined);
          } catch (err) {
            logger.warn("[compass/generate-plan] 方案落库失败（不阻断输出）", {
              workspaceId: ctx.workspaceId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        safeEnqueue("data: [DONE]\n\n");
      } catch (err) {
        // 引擎内部已兜底；此处仅为防御性收尾（保证流不悬挂）
        safeEnqueue(
          sseData({
            fallback: true,
            notice: {
              what: "方案生成出现未预期异常。",
              why: err instanceof Error ? err.message : "未知错误",
              next: "请点击重新生成；如持续失败请联系平台管理员。",
            },
          }),
        );
        safeEnqueue("data: [DONE]\n\n");
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          /* 已关闭则忽略 */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
