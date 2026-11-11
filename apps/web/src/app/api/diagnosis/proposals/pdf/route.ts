import { NextRequest } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIp } from "@/lib/rate-limit";
import { buildWorkspaceContext } from "@/lib/workspace";
import { requireRestrictedPageApiAccess } from "@/lib/server/restricted-page-access";
import { logger } from "@/lib/logger";
import {
  CompassFiveGetsChecklistSchema,
  CompassSubmissionSchema,
} from "@orrix/agent-os/event-contracts";
import {
  renderProposalHtml,
  renderSignoffHtml,
} from "@/lib/server/compass-pdf-html";

export const runtime = "nodejs";

/**
 * 诊断罗盘 V2 · PDF 直出（服务端 Playwright page.pdf —— 矢量文本 + @page 真分页）
 *
 * 遵循 anthropics/skills/pdf 铁律：文档级 PDF 禁止截图管线，必须矢量输出；
 * 多页文档经 Chromium 打印引擎按 @page 规则真实分页（h2 孤儿标题避免、跨页表头重复、
 * tr 不跨页断裂、CJK 严格断行），文本可选中、缩放不糊。
 *
 * 输入（zod 校验）：
 *   { kind: "proposal", title, meta?, markdown }
 *   { kind: "signoff",  title, meta?, submission, fiveGets }
 * 输出：application/pdf（inline，文件名由前端 download 属性控制）
 */

const MAX_MARKDOWN_CHARS = 200_000;

const PdfPayloadSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("proposal"),
    title: z.string().min(1).max(200),
    meta: z.string().max(300).optional(),
    markdown: z.string().min(1).max(MAX_MARKDOWN_CHARS),
  }),
  z.object({
    kind: z.literal("signoff"),
    title: z.string().min(1).max(200),
    meta: z.string().max(300).optional(),
    submission: CompassSubmissionSchema,
    fiveGets: CompassFiveGetsChecklistSchema,
  }),
]);

// 浏览器单例：避免每次导出冷启动 Chromium（dev 热重载泄漏可接受，随进程回收）
const globalForPdf = globalThis as unknown as {
  __compassPdfBrowser?: import("playwright").Browser;
};

async function getBrowser(): Promise<import("playwright").Browser> {
  if (globalForPdf.__compassPdfBrowser?.isConnected()) {
    return globalForPdf.__compassPdfBrowser;
  }
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"],
  });
  globalForPdf.__compassPdfBrowser = browser;
  return browser;
}

export async function POST(req: NextRequest) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(req);
  if (denied) return denied;

  const ip = getClientIp(req);
  if (!rateLimit(ip, 20, 60_000)) {
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });
  }

  await buildWorkspaceContext(req);

  let payload: z.infer<typeof PdfPayloadSchema>;
  try {
    const raw = await req.text();
    const parsed = PdfPayloadSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return Response.json(
        { error: "PDF 导出载荷校验失败", detail: parsed.error.issues.slice(0, 3) },
        { status: 400 },
      );
    }
    payload = parsed.data;
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const html =
    payload.kind === "proposal"
      ? renderProposalHtml({ title: payload.title, meta: payload.meta, markdown: payload.markdown })
      : renderSignoffHtml({
          title: payload.title,
          meta: payload.meta,
          submission: payload.submission,
          fiveGets: payload.fiveGets,
        });

  try {
    const browser = await getBrowser();
    const context = await browser.newContext({
      // 关页面 JS：LLM 产物不执行任何脚本（双保险，HTML 构建器已剥离）
      javaScriptEnabled: false,
      viewport: { width: 794, height: 1123 }, // A4 @96dpi
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load" });
    const pdfBuffer = await page.pdf({
      format: "A4",
      printBackground: true,
      // 页边距由 @page 规则统一控制（技能全出血规则：Playwright 侧传 0）
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    });
    await context.close();

    const asciiName = "compass-proposal.pdf";
    return new Response(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(payload.title)}.pdf`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    logger.error("[compass/pdf] PDF 生成失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json(
      {
        error: "PDF 生成失败：Chromium 未安装或启动异常",
        hint: "请在 apps/web 目录执行 npx playwright install chromium 后重试",
      },
      { status: 503 },
    );
  }
}
