"use client";

import { useState } from "react";

import {
  CalendarClock,
  Download,
  FileBox,
  Check,
  ClipboardCheck,
  Copy,
  KeyRound,
  ListChecks,
  Loader2,
  PenLine,
  Printer,
  Target,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ALL_QUESTIONS } from "@/lib/diagnosis/questions";
import {
  CORE_GOAL_LABELS,
  type CoreGoal,
} from "@/lib/diagnosis/types";
import type { CompassFiveGetsChecklist, CompassSubmission } from "@orrix/agent-os/event-contracts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { t } from "@/lib/compass/i18n/locale";

interface SignoffPanelProps {
  submission: CompassSubmission;
  fiveGets: CompassFiveGetsChecklist;
  onChange: (patch: Partial<CompassFiveGetsChecklist>) => void;
}

/**
 * Tab 4 · ✅ 首访「五拿」立项签核单 —— 会议最后 5 分钟与老板当场确认并填空锁定。
 * 受控组件：签核状态由工作台持有（契约字段 fiveGetsChecklist），随载荷一并提交。
 * 五拿：拿唯一目标 / 拿试点范围 / 拿预算与决策链 / 拿数据钥匙 / 拿时间表。
 */
export function SignoffPanel({ submission, fiveGets, onChange }: SignoffPanelProps) {
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdf, setPdf] = useState<{ url: string; filename: string; pageCount: number } | null>(null);
  const goalLabel = submission.clientProfile.coreGoal
    ? CORE_GOAL_LABELS[submission.clientProfile.coreGoal as CoreGoal]
    : null;

  const connectorQuestion = ALL_QUESTIONS.find((q) => q.id === "gov-connectors");
  const rawConnectors = submission.xGovernance["gov-connectors"];
  const connectorLabels = (() => {
    if (!connectorQuestion || rawConnectors == null) return [];
    const values = Array.isArray(rawConnectors) ? rawConnectors : [rawConnectors];
    return values
      .map((v) => connectorQuestion.options.find((o) => o.value === v)?.label ?? v)
      .filter(Boolean);
  })();

  const doneCount = [
    fiveGets.uniqueGoalConfirmed,
    Boolean(fiveGets.pilotScope.trim()),
    Boolean(fiveGets.budgetRange.trim() && fiveGets.decisionMaker.trim()),
    fiveGets.dataKeysConfirmed && connectorLabels.length > 0,
    Boolean(fiveGets.nextMeetingDate && fiveGets.kickoffDate),
    ...(submission.packageMode === "knowledge_infra"
      ? [fiveGets.knowledgeSampleHandoverConfirmed]
      : []),
  ].filter(Boolean).length;

  const today = new Date().toISOString().slice(0, 10);

  const exportPdf = async () => {
    if (pdfBusy) return;
    setPdfBusy(true);
    try {
      const title = `首访五拿立项确认单 · ${submission.clientProfile.clientName || "客户"}`;
      const res = await fetch("/api/diagnosis/proposals/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "signoff",
          title,
          meta: `生成于 ${new Date().toLocaleString("zh-HK")} · ORRIX 全球诊断罗盘 V2.0`,
          submission,
          fiveGets,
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
      setPdf({ url: URL.createObjectURL(blob), filename: `${title}.pdf`, pageCount: 0 });
    } catch {
      import("sonner").then(({ toast }) => toast.error("PDF 导出失败：网络异常，请重试"));
    } finally {
      setPdfBusy(false);
    }
  };

  const copySheet = async () => {
    const lines = [
      `【首访五拿 · 立项确认单】${submission.clientProfile.clientName || "（客户名称待填）"}`,
      ``,
      `① 唯一目标：${fiveGets.uniqueGoalConfirmed && goalLabel ? goalLabel : "待确认"}`,
      `② 试点范围：${fiveGets.pilotScope || "待确认"}`,
      `③ 预算与决策链：${fiveGets.budgetRange || "待确认"}｜决策人：${fiveGets.decisionMaker || "待确认"}`,
      `④ 数据钥匙（首期开放清单）：${fiveGets.dataKeysConfirmed && connectorLabels.length ? connectorLabels.join("、") : "待确认"}`,
      `⑤ 时间表：下次会议 ${fiveGets.nextMeetingDate || "待定"}｜立项启动 ${fiveGets.kickoffDate || "待定"}`,
      ...(submission.packageMode === "knowledge_infra"
        ? [`⑥ 知识库样本移交：${fiveGets.knowledgeSampleHandoverConfirmed ? "已承诺移交首批 50 份高价值文档测试集（含复杂表格/扫描件）" : "待确认"}`]
        : []),
      ``,
      `客户签核：${fiveGets.clientSigner || "＿＿＿"}（${fiveGets.clientTitle || "职位"}）`,
      `顾问：${fiveGets.consultant || "＿＿＿"}`,
      `日期：${today}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
    } catch {
      /* 剪贴板不可用时静默 */
    }
  };

  return (
    <div className="space-y-3">
      {/* 完成度 */}
      <div className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2.5 print:hidden">
        <div className="flex items-center gap-2 text-sm">
          <ListChecks className="size-4 text-brand" />
          <span className="text-muted-foreground">五拿完成度</span>
          <span className={cn("font-bold tabular-nums", doneCount === 5 ? "text-success" : "text-brand")}>
            {doneCount} / {submission.packageMode === "knowledge_infra" ? 6 : 5}
          </span>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={copySheet}>
            <Copy className="size-3.5" />
            複製簽核單
          </Button>
          <Button size="sm" variant="outline" disabled={pdfBusy} onClick={() => void exportPdf()}>
            {pdfBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Printer className="size-3.5" />}
            {pdfBusy ? "產生 PDF…" : "导出 PDF"}
          </Button>
        </div>
      </div>

      <div className="space-y-3 rounded-lg border border-border bg-card p-4 print:border-0 print:p-0">
        {/* 打印专属页眉 */}
        <div className="hidden print:mb-4 print:block print:border-b print:border-neutral-300 print:pb-2">
          <p className="text-lg font-bold text-neutral-900">
            首访「五拿」立项确认单 · {submission.clientProfile.clientName || "（客户名称待填）"}
          </p>
          <p className="mt-0.5 text-xs text-neutral-500">离开客户办公室前必核 · 生成于 {today}</p>
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground print:hidden">
          以下 5 项逐条与老板口头确认并填空锁定，达成共识后才握手告别。
        </p>

        {/* ① 拿唯一目标 */}
        <SignoffItem
          index={1}
          icon={<Target className="size-3.5" />}
          title="拿「唯一目標」"
          auto={
            goalLabel
              ? `90 天唯一核心目标：${goalLabel}`
              : "Step 0 尚未选择核心目标（回到左侧 Step 0 勾选）"
          }
          checked={fiveGets.uniqueGoalConfirmed}
          onToggle={() => onChange({ uniqueGoalConfirmed: !fiveGets.uniqueGoalConfirmed })}
        />

        {/* ② 拿试点范围 */}
        <SignoffItem
          index={2}
          icon={<ClipboardCheck className="size-3.5" />}
          title="拿「試點範圍」"
          checked={Boolean(fiveGets.pilotScope.trim())}
        >
          <Input
            value={fiveGets.pilotScope}
            onChange={(e) => onChange({ pilotScope: e.target.value })}
            placeholder="如：尖沙咀旗舰店先行，前台 6 人 + WhatsApp 通道"
            className="mt-2"
          />
        </SignoffItem>

        {/* ③ 拿预算与决策链 */}
        <SignoffItem
          index={3}
          icon={<UserRound className="size-3.5" />}
          title="拿「預算區間與決策鏈」"
          checked={Boolean(fiveGets.budgetRange.trim() && fiveGets.decisionMaker.trim())}
        >
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">预算区间（HK$/月）</Label>
              <Input
                value={fiveGets.budgetRange}
                onChange={(e) => onChange({ budgetRange: e.target.value })}
                placeholder="如：HK$15,000-25,000"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">最终决策人</Label>
              <Input
                value={fiveGets.decisionMaker}
                onChange={(e) => onChange({ decisionMaker: e.target.value })}
                placeholder="如：陈老板（创始人）"
              />
            </div>
          </div>
        </SignoffItem>

        {/* ④ 拿数据钥匙 */}
        <SignoffItem
          index={4}
          icon={<KeyRound className="size-3.5" />}
          title="拿「數據鑰匙」開放清單"
          auto={
            connectorLabels.length
              ? `首期开放：${connectorLabels.join("、")}`
              : "Step 5 尚未勾选首期通道（回到左侧 X 治理底座勾选）"
          }
          checked={fiveGets.dataKeysConfirmed && connectorLabels.length > 0}
          onToggle={() => onChange({ dataKeysConfirmed: !fiveGets.dataKeysConfirmed })}
        />

        {/* ⑤ 拿时间表 */}
        <SignoffItem
          index={5}
          icon={<CalendarClock className="size-3.5" />}
          title="拿「下次會議與立項時間表」"
          checked={Boolean(fiveGets.nextMeetingDate && fiveGets.kickoffDate)}
        >
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">下次会议日期</Label>
              <Input
                type="date"
                value={fiveGets.nextMeetingDate}
                onChange={(e) => onChange({ nextMeetingDate: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">立项启动日期</Label>
              <Input
                type="date"
                value={fiveGets.kickoffDate}
                onChange={(e) => onChange({ kickoffDate: e.target.value })}
              />
            </div>
          </div>
        </SignoffItem>

        {/* ⑥ 套餐 3 · 知识库样本移交承诺 */}
        {submission.packageMode === "knowledge_infra" && (
          <SignoffItem
            index={6}
            icon={<FileBox className="size-3.5" />}
            title="拿「知識庫測試集」移交承諾（套餐 3 專屬）"
            auto="首批 50 份高价值非结构化文档（含复杂表格/扫描件）移交测试：用于清洗管线调优与检索准确率验收"
            checked={fiveGets.knowledgeSampleHandoverConfirmed}
            onToggle={() => onChange({ knowledgeSampleHandoverConfirmed: !fiveGets.knowledgeSampleHandoverConfirmed })}
          />
        )}

        {/* 签核区 */}
        <div className="grid gap-2 border-t border-border pt-3 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label className="text-[11px] text-muted-foreground">客戶簽署人</Label>
            <Input
              value={fiveGets.clientSigner}
              onChange={(e) => onChange({ clientSigner: e.target.value })}
              placeholder="姓名"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[11px] text-muted-foreground">职位</Label>
            <Input
              value={fiveGets.clientTitle}
              onChange={(e) => onChange({ clientTitle: e.target.value })}
              placeholder="如：董事总经理"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[11px] text-muted-foreground">我方顧問</Label>
            <Input
              value={fiveGets.consultant}
              onChange={(e) => onChange({ consultant: e.target.value })}
              placeholder="姓名"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[11px] text-muted-foreground">簽署日期</Label>
            <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-sm text-muted-foreground print:bg-transparent">
              <PenLine className="size-3.5" />
              {today}
            </div>
          </div>
        </div>
      </div>

      {/* PDF 预览与下载 */}
      <Dialog open={pdf !== null} onOpenChange={(open) => !open && setPdf(null)}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>PDF 预览</DialogTitle>
            <DialogDescription>五拿确认单已生成完整 PDF，可直接下载留存</DialogDescription>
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
                  <Download className="size-3.5" />
                  下载 PDF
                </Button>
              </a>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SignoffItem({
  index,
  icon,
  title,
  auto,
  checked,
  onToggle,
  children,
}: {
  index: number;
  icon: React.ReactNode;
  title: string;
  /** 自动带入的确认文案（来自问卷） */
  auto?: string;
  checked: boolean;
  onToggle?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border p-3",
        checked ? "border-success/40 bg-success/5" : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "flex size-6 items-center justify-center rounded-md border text-[11px] font-semibold",
              checked ? "border-success/40 text-success" : "border-border text-muted-foreground",
            )}
          >
            {index}
          </span>
          {icon}
          <span className="text-sm font-medium text-foreground">{title}</span>
        </div>
        {onToggle && (
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            onClick={onToggle}
            className={cn(
              "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
              checked
                ? "border-success/50 bg-success/10 text-success"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {checked && <Check className="size-3" />}
            {checked ? "已確認" : "點擊確認"}
          </button>
        )}
      </div>
      {auto && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{auto}</p>}
      {children}
    </div>
  );
}
