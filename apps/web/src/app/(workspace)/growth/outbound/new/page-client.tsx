"use client";

/**
 * 新建获客任务向导（4 步，ORRIX §3.3.2）
 * 步骤：① 选 ICP → ② 选数据源（仅已批准）→ ③ 选证据与合规 → ④ 确认提交
 * 四问：输入=ICP/数据源/证据；AI 决策=评分；执行证据=回执；人工控制点=审批。
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Check, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const STEPS = ["选 ICP", "选数据源", "选证据与合规", "确认提交"];
const APPROVED_SOURCES = [
  { id: "csv-upload", label: "CSV 上传", desc: "用户自有 CSV 文件" },
  { id: "test-source", label: "测试数据源", desc: "MVP 测试通道" },
];

export default function NewOutboundClient() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [icpId, setIcpId] = useState("");
  const [source, setSource] = useState("");
  const [evidence, setEvidence] = useState("");
  const [prospectsText, setProspectsText] = useState("");

  const { data: icpList } = useQuery({
    queryKey: ["growth-icp"],
    queryFn: async () => {
      const res = await fetch("/api/growth/icp");
      return (await res.json())?.data?.profiles as Array<{ id: string; name: string; industry: string }>;
    },
  });

  const importMutation = useMutation({
    mutationFn: async () => {
      const prospects = prospectsText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((name) => ({ companyName: name, source, sourceEvidenceRefs: [evidence].filter(Boolean) }));
      const res = await fetch("/api/growth/outbound/prospects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source, sourcePolicyId: "sp-1", evidenceRefs: [evidence].filter(Boolean), prospects }),
      });
      return res.json();
    },
    onSuccess: (r) => {
      if (r.success) {
        router.push("/growth/outbound/prospects");
      }
    },
  });

  const canNext =
    (step === 0 && !!icpId) ||
    (step === 1 && !!source) ||
    (step === 2 && !!evidence) ||
    step === 3;

  return (
    <div className="flex flex-col gap-6 p-6 max-w-2xl">
      <PageHeader title="新建获客任务" description="合规向导：只展示已批准数据源，无证据不提交" />

      {/* 步骤指示 */}
      <div className="flex items-center gap-2">
        {STEPS.map((label, i) => (
          <div key={label} className="flex items-center gap-2">
            <div
              className={cn(
                "flex size-7 items-center justify-center rounded-full text-xs font-medium",
                i <= step ? "bg-brand text-white" : "bg-muted text-muted-foreground",
              )}
            >
              {i < step ? <Check className="size-4" /> : i + 1}
            </div>
            <span className={cn("text-sm", i === step ? "text-foreground font-medium" : "text-muted-foreground")}>
              {label}
            </span>
            {i < STEPS.length - 1 && <div className="h-px w-6 bg-border" />}
          </div>
        ))}
      </div>

      {/* 步骤内容 */}
      <div className="rounded-xl border border-border bg-card p-6">
        {step === 0 && (
          <div className="space-y-2">
            <h3 className="font-medium">选择目标 ICP 画像</h3>
            {(icpList ?? []).map((icp) => (
              <button
                key={icp.id}
                type="button"
                onClick={() => setIcpId(icp.id)}
                className={cn(
                  "w-full rounded-lg border p-3 text-left transition-colors",
                  icpId === icp.id ? "border-brand bg-brand/5" : "border-border hover:border-brand/40",
                )}
              >
                <div className="font-medium">{icp.name}</div>
                <div className="text-xs text-muted-foreground">{icp.industry}</div>
              </button>
            ))}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-2">
            <h3 className="font-medium">选择数据源（仅已批准）</h3>
            {APPROVED_SOURCES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSource(s.id)}
                className={cn(
                  "w-full rounded-lg border p-3 text-left transition-colors",
                  source === s.id ? "border-brand bg-brand/5" : "border-border hover:border-brand/40",
                )}
              >
                <div className="font-medium">{s.label}</div>
                <div className="text-xs text-muted-foreground">{s.desc}</div>
              </button>
            ))}
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <ShieldCheck className="size-3" /> 未批准数据源（爬虫/批量加好友）不在此列。
            </p>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <h3 className="font-medium">证据引用与合规确认</h3>
            <input
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              placeholder="知识证据引用 ID（至少 1 条）"
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
            />
            <textarea
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              rows={5}
              placeholder={"每行一个公司名（≤20）\nBrightPath Trading LLC\nACME Corp"}
              value={prospectsText}
              onChange={(e) => setProspectsText(e.target.value)}
            />
            <Badge variant="outline" className="text-[10px]">MVP 上限 20 条</Badge>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-2 text-sm">
            <h3 className="font-medium">确认任务摘要</h3>
            <p>ICP：{icpList?.find((i) => i.id === icpId)?.name ?? "—"}</p>
            <p>数据源：{source}</p>
            <p>证据引用：{evidence}</p>
            <p className="text-muted-foreground">提交后跳转线索库，AI 评分带证据，人工审批后才发送测试邮件。</p>
            {importMutation.isError && (
              <p className="text-danger">{(importMutation.error as Error)?.message}</p>
            )}
          </div>
        )}
      </div>

      {/* 导航 */}
      <div className="flex justify-between">
        <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
          <ChevronLeft className="size-4 mr-1" /> 上一步
        </Button>
        {step < 3 ? (
          <Button disabled={!canNext} onClick={() => setStep((s) => s + 1)}>
            下一步 <ChevronRight className="size-4 ml-1" />
          </Button>
        ) : (
          <Button disabled={importMutation.isPending} onClick={() => importMutation.mutate()}>
            {importMutation.isPending ? "提交中…" : "确认并提交"}
          </Button>
        )}
      </div>
    </div>
  );
}
