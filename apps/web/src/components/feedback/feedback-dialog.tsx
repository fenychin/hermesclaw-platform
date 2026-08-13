"use client";

import { useState, useCallback } from "react";
import { MessageSquare, Loader2, CheckCircle2, AlertCircle, Lightbulb } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/** LLM 分析结果 */
interface FeedbackAnalysis {
  intent: string;
  clarifiedContent: string;
  isClear: boolean;
  clarifyingQuestions: string[];
  intentLabel: string;
}

type Step = "input" | "analyzing" | "review" | "submitting" | "done" | "error";

interface FeedbackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function FeedbackDialog({ open, onOpenChange }: FeedbackDialogProps) {
  const [step, setStep] = useState<Step>("input");
  const [rawContent, setRawContent] = useState("");
  const [analysis, setAnalysis] = useState<FeedbackAnalysis | null>(null);
  const [clarifiedContent, setClarifiedContent] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const reset = useCallback(() => {
    setStep("input");
    setRawContent("");
    setAnalysis(null);
    setClarifiedContent("");
    setErrorMsg("");
  }, []);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) {
        // 关闭时延迟重置，避免动画期间内容闪烁
        setTimeout(reset, 200);
      }
      onOpenChange(next);
    },
    [onOpenChange, reset],
  );

  /** 调用 LLM 分析反馈 */
  const handleAnalyze = useCallback(async () => {
    if (!rawContent.trim()) return;
    setStep("analyzing");
    setErrorMsg("");
    try {
      const res = await fetch("/api/feedback/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: rawContent }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || "分析失败");
      const data = json.data as FeedbackAnalysis;
      setAnalysis(data);
      setClarifiedContent(data.clarifiedContent);
      setStep("review");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "分析失败");
      setStep("error");
    }
  }, [rawContent]);

  /** 提交反馈到数据库 */
  const handleSubmit = useCallback(async () => {
    if (!analysis) return;
    setStep("submitting");
    setErrorMsg("");
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawContent,
          clarifiedContent,
          intent: analysis.intent,
          llmAnalysis: analysis,
        }),
      });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || "提交失败");
      setStep("done");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "提交失败");
      setStep("error");
    }
  }, [analysis, clarifiedContent, rawContent]);

  /** 重新编辑 */
  const handleReEdit = useCallback(() => {
    setStep("input");
    setAnalysis(null);
  }, []);

  const intentColorMap: Record<string, string> = {
    bug: "bg-red-500/10 text-red-600 border-red-500/20",
    feature: "bg-blue-500/10 text-blue-600 border-blue-500/20",
    question: "bg-amber-500/10 text-amber-600 border-amber-500/20",
    complaint: "bg-orange-500/10 text-orange-600 border-orange-500/20",
    other: "bg-gray-500/10 text-gray-600 border-gray-500/20",
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="size-4" />
            意见反馈
          </DialogTitle>
          <DialogDescription render={<div />}>
            {step === "input" && "请描述你遇到的问题或建议。仅接收文本，暂不支持截图。"}
            {step === "analyzing" && "正在分析你的反馈内容..."}
            {step === "review" && "请确认以下分析是否符合你的意思，可直接修改。"}
            {step === "submitting" && "正在提交..."}
            {step === "done" && "反馈已提交。"}
            {step === "error" && "操作出现问题。"}
          </DialogDescription>
        </DialogHeader>

        {/* Step: 输入 */}
        {step === "input" && (
          <div className="space-y-3">
            <Textarea
              placeholder="例如：在项目页面点击「运行智能体」后，对话框没有响应，刷新页面后才恢复正常。请尽量说明：发生了什么、在哪个页面、期望的结果是什么。"
              value={rawContent}
              onChange={(e) => setRawContent(e.target.value)}
              rows={6}
              maxLength={2000}
              autoFocus
            />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{rawContent.length}/2000</span>
              <span>仅文本，暂不支持截图</span>
            </div>
          </div>
        )}

        {/* Step: 分析中 */}
        {step === "analyzing" && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
            <span className="ml-2 text-sm text-muted-foreground">AI 正在理解你的反馈...</span>
          </div>
        )}

        {/* Step: 确认 */}
        {step === "review" && analysis && (
          <div className="space-y-3">
            {/* 意图标签 */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">识别意图：</span>
              <span
                className={cn(
                  "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                  intentColorMap[analysis.intent] || intentColorMap.other,
                )}
              >
                {analysis.intentLabel}
              </span>
              {!analysis.isClear && (
                <span className="inline-flex items-center gap-1 text-xs text-amber-600">
                  <AlertCircle className="size-3" />
                  描述需补充
                </span>
              )}
            </div>

            {/* 待补充问题 */}
            {analysis.clarifyingQuestions.length > 0 && (
              <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-amber-700">
                  <Lightbulb className="size-3.5" />
                  建议补充以下信息：
                </div>
                <ul className="space-y-1">
                  {analysis.clarifyingQuestions.map((q, i) => (
                    <li key={i} className="text-xs text-amber-700/90">
                      {i + 1}. {q}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* 可编辑的澄清后内容 */}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                确认描述（可直接编辑）：
              </label>
              <Textarea
                value={clarifiedContent}
                onChange={(e) => setClarifiedContent(e.target.value)}
                rows={5}
                maxLength={2000}
              />
            </div>
          </div>
        )}

        {/* Step: 提交中 */}
        {step === "submitting" && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
            <span className="ml-2 text-sm text-muted-foreground">正在保存...</span>
          </div>
        )}

        {/* Step: 完成 */}
        {step === "done" && (
          <div className="flex flex-col items-center justify-center py-6 space-y-2">
            <CheckCircle2 className="size-10 text-green-500" />
            <p className="text-sm text-muted-foreground">反馈已记录，管理员将跟进处理。</p>
          </div>
        )}

        {/* Step: 错误 */}
        {step === "error" && (
          <div className="flex flex-col items-center justify-center py-6 space-y-2">
            <AlertCircle className="size-10 text-red-500" />
            <p className="text-sm text-red-600">{errorMsg}</p>
          </div>
        )}

        <DialogFooter>
          {step === "input" && (
            <>
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                取消
              </Button>
              <Button onClick={handleAnalyze} disabled={!rawContent.trim()}>
                分析反馈
              </Button>
            </>
          )}
          {step === "review" && (
            <>
              <Button variant="outline" onClick={handleReEdit}>
                重新编辑
              </Button>
              <Button onClick={handleSubmit} disabled={!clarifiedContent.trim()}>
                确认提交
              </Button>
            </>
          )}
          {step === "done" && (
            <Button onClick={() => handleOpenChange(false)}>关闭</Button>
          )}
          {step === "error" && (
            <>
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                关闭
              </Button>
              <Button onClick={handleReEdit}>重新填写</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
