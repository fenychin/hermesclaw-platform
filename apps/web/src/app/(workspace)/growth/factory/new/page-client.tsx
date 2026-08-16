"use client";

/**
 * 新建内容任务向导（5 步，ORRIX §3.4.2）
 * ① 参考视频（授权声明必填）→ ② 选 IP/声音 → ③ 选素材 → ④ 生产参数 → ⑤ 确认提交
 */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronLeft, ChevronRight, Check } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const STEPS = ["参考视频", "选 IP", "选素材", "生产参数", "确认提交"];

export default function NewFactoryClient() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [licenseNote, setLicenseNote] = useState("");
  const [referenceUrl, setReferenceUrl] = useState("");
  const [personaId, setPersonaId] = useState("");
  const [targetDurationSec, setTargetDurationSec] = useState(30);
  const [distributionMode, setDistributionMode] = useState("DRAFT_ONLY");

  const canNext =
    (step === 0 && !!licenseNote) ||
    (step === 1 && !!personaId) ||
    step === 2 ||
    step === 3 ||
    step === 4;

  const personas = [
    { id: "persona-demo-1", name: "老板 IP", type: "founder" },
  ];

  return (
    <div className="flex flex-col gap-6 p-6 max-w-2xl">
      <PageHeader title="新建内容任务" description="参考视频链接 + 授权声明 → AI 反拆结构 → 脚本 → 抽卡 → 成片" />

      <div className="flex items-center gap-2">
        {STEPS.map((label, i) => (
          <div key={label} className="flex items-center gap-2">
            <div className={cn("flex size-7 items-center justify-center rounded-full text-xs font-medium", i <= step ? "bg-brand text-white" : "bg-muted text-muted-foreground")}>
              {i < step ? <Check className="size-4" /> : i + 1}
            </div>
            <span className={cn("text-sm", i === step ? "text-foreground font-medium" : "text-muted-foreground")}>{label}</span>
            {i < STEPS.length - 1 && <div className="h-px w-6 bg-border" />}
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card p-6">
        {step === 0 && (
          <div className="space-y-3">
            <h3 className="font-medium">参考视频（授权声明必填）</h3>
            <input className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="粘贴爆款视频链接" value={referenceUrl} onChange={(e) => setReferenceUrl(e.target.value)} />
            <input className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" placeholder="授权声明（不填不可下一步）" value={licenseNote} onChange={(e) => setLicenseNote(e.target.value)} />
          </div>
        )}
        {step === 1 && (
          <div className="space-y-2">
            <h3 className="font-medium">选择 IP（Persona）</h3>
            {personas.map((p) => (
              <button key={p.id} type="button" onClick={() => setPersonaId(p.id)} className={cn("w-full rounded-lg border p-3 text-left", personaId === p.id ? "border-brand bg-brand/5" : "border-border")}>
                <div className="font-medium">{p.name}</div>
                <div className="text-xs text-muted-foreground">{p.type}</div>
              </button>
            ))}
          </div>
        )}
        {step === 2 && (
          <div className="space-y-2">
            <h3 className="font-medium">选择素材（产品图 + 知识证据）</h3>
            <p className="text-sm text-muted-foreground">产品图（图生视频输入）+ 知识证据引用（事实依据至少 1 条）。</p>
          </div>
        )}
        {step === 3 && (
          <div className="space-y-3">
            <h3 className="font-medium">生产参数</h3>
            <div className="flex items-center gap-2">
              <span className="text-sm">时长（秒）</span>
              <input type="number" className="w-24 rounded-md border border-border bg-background px-3 py-2 text-sm" value={targetDurationSec} onChange={(e) => setTargetDurationSec(Number(e.target.value))} />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm">分发模式</span>
              <select className="rounded-md border border-border bg-background px-3 py-2 text-sm" value={distributionMode} onChange={(e) => setDistributionMode(e.target.value)}>
                <option value="DRAFT_ONLY">DRAFT_ONLY（上传草稿）</option>
                <option value="SEMI_AUTO">SEMI_AUTO（需审批）</option>
              </select>
            </div>
            <Badge variant="outline" className="text-[10px]">每镜候选默认 3；成本熔断 maxCostPerRun</Badge>
          </div>
        )}
        {step === 4 && (
          <div className="space-y-2 text-sm">
            <h3 className="font-medium">确认任务摘要</h3>
            <p>参考视频：{referenceUrl || "—"}</p>
            <p>授权声明：{licenseNote}</p>
            <p>IP：{personas.find((p) => p.id === personaId)?.name ?? "—"}</p>
            <p>时长：{targetDurationSec}s；分发：{distributionMode}</p>
            <p className="text-muted-foreground">提交后进入 Pipeline Console，AI 反拆结构 → 脚本审批 → 抽卡选片 → 成片。</p>
          </div>
        )}
      </div>

      <div className="flex justify-between">
        <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
          <ChevronLeft className="size-4 mr-1" /> 上一步
        </Button>
        {step < 4 ? (
          <Button disabled={!canNext} onClick={() => setStep((s) => s + 1)}>下一步 <ChevronRight className="size-4 ml-1" /></Button>
        ) : (
          <Button onClick={() => router.push("/growth/factory")}>确认并提交</Button>
        )}
      </div>
    </div>
  );
}
