"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Braces,
  Brain,
  Check,
  Copy,
  FileText,
  FolderInput,
  History,
  Loader2,
  Pencil,
  Printer,
  ShieldQuestion,
  Sparkles,
  Square,
  Trash2,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MarkdownRenderer } from "@/components/common/markdown-renderer";
import { buildCompassFallbackPlan } from "@/lib/compass/compass-fallback-plan";
import { COUNTRY_BASELINES } from "@/lib/compass/country-industry-const";
import { CompassSubmissionSchema, type CompassSubmission } from "@orrix/agent-os/event-contracts";
import { cn } from "@/lib/utils";
import { t } from "@/lib/compass/i18n/locale";

/** 服务端降级三段式业务说明（发生了什么 / 为什么 / 下一步建议） */
interface FallbackNotice {
  what: string;
  why: string;
  next: string;
  discardPartial?: boolean;
}

/** 历史方案元信息（独立诊断方案库） */
interface ProposalMeta {
  id: string;
  title: string;
  clientName: string;
  country: string;
  packageMode: string;
  industryName: string;
  surveyMode: string;
  engine: string;
  fallbackUsed: boolean;
  createdAt: string;
}

/** 历史方案详情（含全文与载荷快照） */
interface ProposalDetail extends ProposalMeta {
  planMarkdown: string;
  submissionJson: string;
}

type PlanState =
  | { phase: "idle" }
  | { phase: "streaming"; text: string; source: "llm" | "fallback" }
  | { phase: "done"; text: string; source: "llm" | "fallback" }
  | { phase: "error"; text: string; source: "fallback"; notice: FallbackNotice };

const CLIENT_FALLBACK_NOTICE: FallbackNotice = {
  what: "与方案生成服务的连接中断或超时，本地模板已即时补全。",
  why: "现场网络波动导致无法取得服务端生成结果。",
  next: "当前模板方案数据口径与现场问卷一致，可放心演示；网络恢复后可点击重新生成云端深度版。",
};

function countryFlag(country: string): string {
  return COUNTRY_BASELINES[country as keyof typeof COUNTRY_BASELINES]?.flag ?? "🌐";
}

/**
 * Tab 3 · 📄 AI 定制方案全文预览
 * 流式渲染（GLM-5.3 → GLM-5.3-Flash → deepseek-v4-pro → deepseek-v4-flash 模型链，
 * 失败自动降级本地规则模板）+ 生成后即时落库 + 历史方案查阅 / 打印 PDF
 * （避免重复生成浪费 Token）。
 */
export function PlanPanel({
  submission,
  onRestore,
}: {
  submission: CompassSubmission;
  /** 历史方案载入工作台（继续编辑/再生成，免重复作答） */
  onRestore?: (submission: CompassSubmission) => void;
}) {
  const [state, setState] = useState<PlanState>({ phase: "idle" });
  const [showJson, setShowJson] = useState(false);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // ── 历史方案（独立诊断方案库）──
  const [history, setHistory] = useState<ProposalMeta[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [viewing, setViewing] = useState<ProposalDetail | null>(null);
  const [viewLoadingId, setViewLoadingId] = useState<string | null>(null);

  // 思考通道（推理模型思考过程滚动展示，防长时间无反馈误判卡死）
  const [reasoningText, setReasoningText] = useState("");
  const [reasoningOpen, setReasoningOpen] = useState(true);
  const reasoningBoxRef = useRef<HTMLPreElement | null>(null);

  // 历史库行内编辑（重命名 / 两步删除）
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  // PDF 直出（不走浏览器打印：离屏白底渲染 → 应用内预览 → 直接下载）
  const [pdfBusy, setPdfBusy] = useState(false);
  const [savedProposalId, setSavedProposalId] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [pdf, setPdf] = useState<{ url: string; filename: string; pageCount: number } | null>(null);

  const refreshHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/diagnosis/proposals?limit=50");
      if (res.ok) {
        const body = (await res.json()) as { proposals?: ProposalMeta[] };
        setHistory(body.proposals ?? []);
      }
    } catch {
      /* 历史列表加载失败静默（不影响生成主流程） */
    }
  }, []);

  useEffect(() => {
    const box = reasoningBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [reasoningText]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/diagnosis/proposals?limit=50");
        if (res.ok) {
          const body = (await res.json()) as { proposals?: ProposalMeta[] };
          if (!cancelled) setHistory(body.proposals ?? []);
        }
      } catch {
        /* 历史列表加载失败静默（不影响生成主流程） */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const generate = useCallback(async () => {
    stop();
    setViewing(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setReasoningText("");
    setSavedProposalId(null);
    setState({ phase: "streaming", text: "", source: "llm" });

    // 最后兜底：仅当 fetch 本身失败（网络级故障）时才用前端内置模板
    const clientFallback = (notice: FallbackNotice) => {
      setState({
        phase: "error",
        text: buildCompassFallbackPlan(submission),
        source: "fallback",
        notice,
      });
    };

    try {
      const res = await fetch("/api/diagnosis/generate-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submission),
        signal: controller.signal,
      });

      if (!res.ok) {
        clientFallback({
          what: "方案生成服务返回异常。",
          why: `服务返回状态码 ${res.status}，请稍后重试。`,
          next: "已自动切换本地行业规则模板，立即生成完整方案，现场演示不受影响。",
        });
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        clientFallback(CLIENT_FALLBACK_NOTICE);
        return;
      }

      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      let fallbackNotice: FallbackNotice | null = null;
      let source: "llm" | "fallback" = "llm";
      let savedDuringStream = false;
      let savedId: string | null = null;

      const handleEvent = (data: string): boolean => {
        if (data === "[DONE]") return true;
        try {
          const json = JSON.parse(data) as {
            delta?: string;
            reasoning?: string;
            fallback?: boolean;
            notice?: FallbackNotice;
            saved?: { id: string };
          };
          if (json.reasoning) setReasoningText((prev) => prev + json.reasoning);
          if (json.delta) text += json.delta;
          if (json.fallback && json.notice) {
            fallbackNotice = json.notice;
            source = "fallback";
            // 截断/中断场景：丢弃残文，只呈现完整模板方案
            if (json.notice.discardPartial) text = "";
          }
          if (json.saved?.id) {
            savedDuringStream = true;
            savedId = json.saved.id;
          }
        } catch {
          /* 跳过无法解析的事件 */
        }
        return false;
      };

      setState({ phase: "streaming", text: "", source: "llm" });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const dataLine = event.trim();
          if (dataLine.startsWith("data: ")) handleEvent(dataLine.slice(6));
        }
        setState({ phase: "streaming", text, source });
      }
      if (buffer.trim().startsWith("data: ")) handleEvent(buffer.trim().slice(6));

      // 服务端已自动落库 → 记录 id 并刷新历史列表
      if (savedId) setSavedProposalId(savedId);
      if (savedDuringStream || text.length > 200) void refreshHistory();

      if (!text) {
        clientFallback(fallbackNotice ?? CLIENT_FALLBACK_NOTICE);
        return;
      }
      if (fallbackNotice) {
        setState({ phase: "error", text, source: "fallback", notice: fallbackNotice });
        return;
      }
      setState({ phase: "done", text, source });
    } catch (err) {
      if (controller.signal.aborted) {
        // 用户主动停止：保留已生成内容
        setState((prev) =>
          prev.phase === "streaming"
            ? { phase: "done", text: prev.text, source: prev.source }
            : prev,
        );
        return;
      }
      clientFallback({
        ...CLIENT_FALLBACK_NOTICE,
        why: `网络请求失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, [submission, stop, refreshHistory]);

  const promoteProposal = useCallback(async (id: string) => {
    if (promoting) return;
    setPromoting(true);
    try {
      const url = new URL(window.location.href);
      const projectId = url.searchParams.get("project") ?? undefined;
      const res = await fetch(`/api/diagnosis/proposals/${id}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ createHarnessProposal: true, projectId }),
      });
      if (res.ok) {
        const body = (await res.json()) as {
          promoted: { harnessProposalId?: string; projectId?: string; instructionVersion?: string };
        };
        import("sonner").then(({ toast }) =>
          toast.success("已推送为交付提案", {
            description: `${body.promoted.harnessProposalId ? `Harness 提案 ${body.promoted.harnessProposalId} 已进入审批` : ""}${body.promoted.instructionVersion ? ` · 项目附件 v${body.promoted.instructionVersion}` : ""}（左侧「审批」可处理）`,
          }),
        );
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        import("sonner").then(({ toast }) => toast.error(body.error ?? "推送失败，请重试"));
      }
    } catch {
      import("sonner").then(({ toast }) => toast.error("推送失败：网络异常"));
    } finally {
      setPromoting(false);
    }
  }, [promoting]);

  const exportPdf = useCallback(async () => {
    const markdown = viewing ? viewing.planMarkdown : state.phase === "idle" ? "" : state.text;
    if (!markdown || pdfBusy) return;
    setPdfBusy(true);
    try {
      const title = viewing
        ? viewing.title
        : `${submission.clientProfile.clientName || "客户"} · 90 天数字员工定制部署方案`;
      const res = await fetch("/api/diagnosis/proposals/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "proposal",
          title,
          meta: `生成于 ${new Date().toLocaleString("zh-HK")} · ORRIX 全球诊断罗盘 V2.0${viewing ? " · 历史方案" : ""}`,
          markdown,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; hint?: string };
        import("sonner").then(({ toast }) =>
          toast.error(body.error ?? "PDF 导出失败，请重试", { description: body.hint }),
        );
        return;
      }
      const blob = await res.blob();
      setPdf({
        url: URL.createObjectURL(blob),
        filename: `${title}.pdf`,
        pageCount: 0,
      });
    } catch {
      import("sonner").then(({ toast }) => toast.error("PDF 导出失败：网络异常，请重试"));
    } finally {
      setPdfBusy(false);
    }
  }, [pdfBusy, submission, viewing, state]);

  const copyText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用时静默 */
    }
  }, []);

  const renameProposal = useCallback(
    async (id: string, title: string) => {
      const trimmed = title.trim();
      if (!trimmed) return;
      try {
        const res = await fetch(`/api/diagnosis/proposals/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: trimmed }),
        });
        if (res.ok) {
          setHistory((prev) =>
            prev.map((item) => (item.id === id ? { ...item, title: trimmed } : item)),
          );
          setViewing((prev) => (prev && prev.id === id ? { ...prev, title: trimmed } : prev));
        }
      } catch {
        /* 静默 */
      }
    },
    [],
  );

  const deleteProposal = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/diagnosis/proposals/${id}`, { method: "DELETE" });
        if (res.ok) {
          setHistory((prev) => prev.filter((item) => item.id !== id));
          setViewing((prev) => (prev && prev.id === id ? null : prev));
        }
      } catch {
        /* 静默 */
      }
    },
    [],
  );

  const openProposal = useCallback(async (id: string) => {
    setViewLoadingId(id);
    try {
      const res = await fetch(`/api/diagnosis/proposals/${id}`);
      if (res.ok) {
        const body = (await res.json()) as { proposal: ProposalDetail };
        setViewing(body.proposal);
      }
    } catch {
      /* 静默 */
    } finally {
      setViewLoadingId(null);
    }
  }, []);

  const isFallback =
    state.phase === "error" || (state.phase !== "idle" && state.source === "fallback");
  const activeText = viewing
    ? viewing.planMarkdown
    : state.phase === "idle"
      ? ""
      : state.text;

  return (
    <div className="space-y-3">
      {/* 操作条 */}
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {state.phase === "streaming" ? (
          <>
            <Button size="sm" disabled>
              <Loader2 className="size-3.5 animate-spin" />
              {t("正在生成…", submission.country)}
            </Button>
            <Button size="sm" variant="outline" onClick={stop}>
              <Square className="size-3.5" />
              停止
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            onClick={generate}
            className="bg-brand text-brand-foreground hover:bg-brand-muted"
          >
            <Sparkles className="size-3.5" />
            {t(state.phase === "idle" ? "生成专属落地方案" : "重新生成", submission.country)}
          </Button>
        )}
        {savedProposalId && !viewing && (
          <Button
            size="sm"
            variant="outline"
            disabled={promoting}
            onClick={() => void promoteProposal(savedProposalId)}
          >
            {promoting ? <Loader2 className="size-3.5 animate-spin" /> : <ShieldCheck className="size-3.5 text-brand" />}
            {t("推送为交付提案", submission.country)}
          </Button>
        )}
        {savedProposalId && !viewing && (
          <a
            href={`/brain/agents?fleet=${submission.packageMode}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium hover:border-brand/40 hover:text-brand transition-colors"
          >
            <Brain className="size-3.5 text-brand" />
            {t("前往开通智能体编队", submission.country)}
          </a>
        )}
        {activeText && (
          <>
            <Button size="sm" variant="outline" onClick={() => copyText(activeText)}>
              {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
              {copied ? t("已复制", submission.country) : t("复制全文", submission.country)}
            </Button>
            <Button size="sm" variant="outline" disabled={pdfBusy} onClick={() => void exportPdf()}>
              {pdfBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Printer className="size-3.5" />}
              {pdfBusy ? t("生成 PDF…", submission.country) : t("导出 PDF", submission.country)}
            </Button>
          </>
        )}
      </div>

      {/* 降级状态标注（三段式业务说明） */}
      {isFallback && !viewing && (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs leading-relaxed print:hidden">
          <p className="flex items-center gap-1.5 font-medium text-warning">
            <AlertTriangle className="size-3.5" />
            已启用本地行业规则模板模式（内容完整，可直接演示）
          </p>
          {"notice" in state ? (
            <>
              <p>
                <span className="font-semibold text-foreground">发生了什么：</span>
                {state.notice.what}
              </p>
              <p>
                <span className="font-semibold text-foreground">为什么：</span>
                {state.notice.why}
              </p>
              <p>
                <span className="font-semibold text-foreground">下一步建议：</span>
                {state.notice.next}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">
              服务端已标注本方案由模板引擎生成；数据口径与现场问卷一致。
            </p>
          )}
        </div>
      )}

      {/* 正文：历史查阅模式 或 生成模式 */}
      {viewing ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-xs print:hidden">
            <FileText className="size-3.5 shrink-0 text-brand" />
            <span className="font-medium text-foreground">历史方案（只读）</span>
            <span className="text-muted-foreground">
              {countryFlag(viewing.country)} {viewing.title} ·{" "}
              {new Date(viewing.createdAt).toLocaleString("zh-HK")} · 引擎 {viewing.engine}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto h-7 px-2 text-xs"
              onClick={() => setViewing(null)}
            >
              返回生成器
            </Button>
          </div>
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="hidden print:mb-3 print:block print:border-b print:border-neutral-300 print:pb-2">
              <p className="text-lg font-bold text-neutral-900">{viewing.title}</p>
              <p className="mt-0.5 text-xs text-neutral-500">
                生成于 {new Date(viewing.createdAt).toLocaleString("zh-HK")} · ORRIX 诊断罗盘 V2
              </p>
            </div>
            <MarkdownRenderer content={viewing.planMarkdown} />
          </div>
        </div>
      ) : state.phase === "idle" ? (
        <div className="flex min-h-48 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-card p-6 text-center print:hidden">
          <Sparkles className="size-8 text-brand/50" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">《90 天数字员工定制部署方案》</p>
            <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
              问卷答得越全，方案越贴身。生成后自动存入独立诊断方案库，可随时从下方历史记录查阅与打印
              PDF，无需重复生成。即使现场网络不稳，内置规则模板也会即时补全完整方案，绝不白屏。
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {state.phase === "streaming" && reasoningText && (
            <div className="rounded-lg border border-border bg-muted/30 print:hidden">
              <button
                type="button"
                onClick={() => setReasoningOpen((v) => !v)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs"
              >
                <Brain className="size-3.5 animate-pulse text-brand" />
                <span className={cn("font-medium", reasoningOpen ? "text-brand" : "text-muted-foreground")}>
                  {reasoningOpen ? "思考过程（点击收起）" : "思考中…（点击展开）"}
                </span>
                <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
                  {reasoningText.length.toLocaleString("en-HK")} 字
                </span>
              </button>
              {reasoningOpen && (
                <pre
                  ref={reasoningBoxRef}
                  className="max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-border px-3 py-2 text-[11px] leading-relaxed text-muted-foreground"
                >
                  {reasoningText}
                </pre>
              )}
            </div>
          )}
          <div
            className={cn(
              "rounded-lg border border-border bg-card p-4 print:border-0 print:p-0",
              state.phase === "streaming" && "border-brand/40",
            )}
          >
          <div className="hidden print:mb-3 print:block print:border-b print:border-neutral-300 print:pb-2">
            <p className="text-lg font-bold text-neutral-900">
              {submission.clientProfile.clientName || "客户"} · 90 天数字员工定制部署方案
            </p>
            <p className="mt-0.5 text-xs text-neutral-500">
              生成于 {new Date().toLocaleDateString("zh-HK")} · ORRIX 诊断罗盘 V2
            </p>
          </div>
          <MarkdownRenderer content={state.text} isStreaming={state.phase === "streaming"} />
          {state.phase === "streaming" && (
            <span className="mt-1 inline-block h-4 w-2 animate-pulse bg-brand align-middle print:hidden" />
          )}
          </div>
        </div>
      )}

      {/* 可折叠系统配置 JSON 摘要（实施工程师用） */}
      {activeText && (
        <div className="print:hidden">
          <button
            type="button"
            onClick={() => setShowJson((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <Braces className="size-3.5" />
            查看系统配置 JSON 摘要
            <ShieldQuestion className="size-3 text-muted-foreground/60" />
          </button>
          {showJson && (
            <pre className="mt-2 max-h-72 overflow-auto rounded-lg border border-border bg-muted/50 p-3 text-[11px] leading-relaxed text-muted-foreground">
              {viewing ? viewing.submissionJson : JSON.stringify(submission, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* PDF 预览与下载（应用内直出，不走浏览器打印） */}
      <Dialog open={pdf !== null} onOpenChange={(open) => !open && setPdf(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>{t("PDF 预览", submission.country)}</DialogTitle>
            <DialogDescription>
              已生成完整 PDF 文档，可直接下载留存或发给客户
            </DialogDescription>
          </DialogHeader>
          {pdf && (
            <iframe
              src={pdf.url}
              title="PDF 预览"
              className="h-[70vh] w-full rounded-lg border border-border bg-white"
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPdf(null)}>
              关闭
            </Button>
            {pdf && (
              <a href={pdf.url} download={pdf.filename}>
                <Button size="sm" className="bg-brand text-brand-foreground hover:bg-brand-muted">
                  <Printer className="size-3.5" />
                  下载 {pdf.filename.length > 28 ? "PDF" : pdf.filename}
                </Button>
              </a>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 历史方案（独立诊断方案库）：随时查阅 / 打印，避免重复生成 */}
      <div className="rounded-lg border border-border bg-card print:hidden">
        <button
          type="button"
          onClick={() => setHistoryOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs"
        >
          <History className="size-3.5 text-brand" />
          <span className="font-medium text-foreground">{t("历史方案库", submission.country)}</span>
          <span className="text-muted-foreground">
            （{history.length} 份 · 自动存档，查看無需消耗 Token）
          </span>
          <span className="ml-auto text-muted-foreground">{historyOpen ? "收起 ▲" : "展开 ▼"}</span>
        </button>
        {historyOpen && (
          <div className="max-h-64 space-y-1 overflow-y-auto border-t border-border p-2">
            {history.length === 0 ? (
              <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                暂无存档 —— 完成一次生成后，方案会自动保存到这里
              </p>
            ) : (
              history.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2 text-xs hover:bg-accent/50"
                >
                  <span className="shrink-0">{countryFlag(item.country)}</span>
                  <div className="min-w-0 flex-1">
                    {editingId === item.id ? (
                      <div className="flex items-center gap-1.5">
                        <Input
                          autoFocus
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              void renameProposal(item.id, editingTitle);
                              setEditingId(null);
                            } else if (e.key === "Escape") {
                              setEditingId(null);
                            }
                          }}
                          className="h-7 text-xs"
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-[11px]"
                          onClick={() => {
                            void renameProposal(item.id, editingTitle);
                            setEditingId(null);
                          }}
                        >
                          <Check className="size-3" />
                          保存
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 shrink-0 px-2 text-[11px]"
                          onClick={() => setEditingId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <>
                        <p className="truncate font-medium text-foreground">{item.title}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {new Date(item.createdAt).toLocaleString("zh-HK")} · {item.engine}
                          {item.fallbackUsed ? " · 模板降级" : ""}
                          {item.industryName ? ` · ${item.industryName}` : ""}
                        </p>
                      </>
                    )}
                  </div>
                  {editingId === item.id ? null : (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        disabled={viewLoadingId === item.id}
                        onClick={() => void openProposal(item.id)}
                      >
                        {viewLoadingId === item.id ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <FileText className="size-3" />
                        )}
                        {t("查阅", submission.country)}
                      </Button>
                      {onRestore && <RestoreProposalButton onRestore={onRestore} proposalId={item.id} />}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                        aria-label="重命名"
                        onClick={() => {
                          setEditingId(item.id);
                          setEditingTitle(item.title);
                        }}
                      >
                        <Pencil className="size-3" />
                      </Button>
                      {deleteConfirmId === item.id ? (
                        <Button
                          size="sm"
                          className="h-7 bg-danger px-2 text-[11px] text-white hover:bg-danger/80"
                          onClick={() => {
                            void deleteProposal(item.id);
                            setDeleteConfirmId(null);
                          }}
                        >
                          确认删除
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-danger"
                          aria-label="删除"
                          onClick={() => {
                            setDeleteConfirmId(item.id);
                            // 3 秒未确认自动复位
                            setTimeout(() => setDeleteConfirmId((cur) => (cur === item.id ? null : cur)), 3000);
                          }}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}


/** 历史行「载入」按钮：拉详情 → 契约反解 → 回填工作台 */
function RestoreProposalButton({
  onRestore,
  proposalId,
}: {
  onRestore: (submission: CompassSubmission) => void;
  proposalId: string;
}) {
  const [loading, setLoading] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 w-7 p-0 text-muted-foreground hover:text-brand"
      aria-label="载入工作台"
      title="載入工作台：回填該方案的問卷作答，可繼續編輯或改題再產生"
      disabled={loading}
      onClick={async () => {
        setLoading(true);
        try {
          const res = await fetch(`/api/diagnosis/proposals/${proposalId}`);
          if (res.ok) {
            const body = (await res.json()) as { proposal: { submissionJson: string } };
            const parsed = CompassSubmissionSchema.safeParse(JSON.parse(body.proposal.submissionJson));
            if (parsed.success) {
              onRestore(parsed.data);
              import("sonner").then(({ toast }) =>
                toast.success("已載入工作台", { description: "問卷作答已回填，可繼續編輯或改題再產生" }),
              );
            }
          }
        } catch {
          /* 静默 */
        } finally {
          setLoading(false);
        }
      }}
    >
      {loading ? <Loader2 className="size-3 animate-spin" /> : <FolderInput className="size-3" />}
    </Button>
  );
}
