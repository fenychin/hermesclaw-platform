"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Save, LayoutTemplate, SlidersHorizontal, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { HarnessConfig } from "@/types";

/** 岗位 Profile 预设（对应 Phase1 三档 harnessConfig Profile） */
const DEFAULT_CFG: HarnessConfig = {
  currentVersion: "2.2.0",
  evolutionEnabled: true,
  evaluationWindow: 15,
  evaluationWindowUnit: "tasks",
  kpiDeviationThresholds: { degradation: -0.12, breakthrough: 0.15 },
  autoMemoryPatch: { shortTerm: true, midTerm: true, longTerm: false },
  proposalTriggers: ["kpi_degradation", "failure_pattern", "human_override_spike", "kpi_breakthrough"],
  maxAutoLevelUpgrade: "L3",
  requireApprovalFor: ["upgrade_automation_level", "update_automationGate", "longTerm_memory_write"],
};

const PROFILES: Array<{ key: string; label: string; desc: string; cfg: HarnessConfig }> = [
  {
    key: "presale",
    label: "售前 · 快迭代",
    desc: "窗口 15 · 恶化 -12% · 突破 +15% · short+mid 自动 · 最大 L3",
    cfg: { ...DEFAULT_CFG, kpiDeviationThresholds: { degradation: -0.12, breakthrough: 0.15 } },
  },
  {
    key: "insale",
    label: "售中 · 稳阈值",
    desc: "窗口 20 · 恶化 -8% · 突破 +10% · 仅 short 自动 · 最大 L3",
    cfg: {
      ...DEFAULT_CFG,
      evaluationWindow: 20,
      kpiDeviationThresholds: { degradation: -0.08, breakthrough: 0.10 },
      autoMemoryPatch: { shortTerm: true, midTerm: false, longTerm: false },
    },
  },
  {
    key: "postsale",
    label: "售后 · 长周期",
    desc: "窗口 30 · 恶化 -10% · 突破 +20% · 仅 short 自动 · 最大 L2",
    cfg: {
      ...DEFAULT_CFG,
      evaluationWindow: 30,
      kpiDeviationThresholds: { degradation: -0.10, breakthrough: 0.20 },
      autoMemoryPatch: { shortTerm: true, midTerm: false, longTerm: false },
      maxAutoLevelUpgrade: "L2",
    },
  },
];

/** 深度合并 cfg（保留未改字段） */
function mergeCfg(base: HarnessConfig, over: Partial<HarnessConfig>): HarnessConfig {
  return {
    ...base,
    ...over,
    kpiDeviationThresholds: { ...base.kpiDeviationThresholds, ...(over.kpiDeviationThresholds || {}) },
    autoMemoryPatch: { ...base.autoMemoryPatch, ...(over.autoMemoryPatch || {}) },
  };
}

const TRIGGER_OPTIONS = ["kpi_degradation", "kpi_breakthrough", "failure_pattern", "human_override_spike"];
const APPROVAL_OPTIONS = [
  "upgrade_automation_level",
  "update_automationGate",
  "longTerm_memory_write",
  "update_canDo",
  "update_cannotDo",
  "remove_skill",
];

export function HarnessEnginePanel({ agentId, agentName, config }: { agentId: string; agentName: string; config?: HarnessConfig }) {
  const [cfg, setCfg] = useState<HarnessConfig>(() => mergeCfg(DEFAULT_CFG, config || {}));
  const [submitting, setSubmitting] = useState(false);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);

  const setNum = (key: "evaluationWindow", v: string) =>
    setCfg((p) => ({ ...p, [key]: Math.max(1, parseInt(v || "1", 10)) }));
  const setThreshold = (k: "degradation" | "breakthrough", v: string) =>
    setCfg((p) => ({ ...p, kpiDeviationThresholds: { ...p.kpiDeviationThresholds, [k]: parseFloat(v || "0") } }));
  const setMemory = (k: "shortTerm" | "midTerm" | "longTerm", v: boolean) =>
    setCfg((p) => ({ ...p, autoMemoryPatch: { ...p.autoMemoryPatch, [k]: v } }));
  const toggleArr = (field: "proposalTriggers" | "requireApprovalFor", opt: string) =>
    setCfg((p) => {
      const arr = p[field] || [];
      return { ...p, [field]: arr.includes(opt) ? arr.filter((x) => x !== opt) : [...arr, opt] };
    });
  const setGrade = (v: string) => setCfg((p) => ({ ...p, maxAutoLevelUpgrade: v }));

  const applyProfile = (idx: number) => {
    const p = PROFILES[idx];
    setCfg((prev) => mergeCfg(prev, p.cfg));
    setActiveProfile(p.key);
    toast.info(`已载入「${p.label}」岗位模板，核对后提交提案`);
  };

  const submit = async () => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/brain/agents/${agentId}/harness-config-propose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          harnessConfig: { before: config || DEFAULT_CFG, after: cfg },
          reason: activeProfile ? `一键应用 ${activeProfile} 岗位 Harness 模板` : "手动调整 Harness 运行时配置",
          confirm: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || `HTTP ${res.status}`);
      toast.success(`Harness 配置提案已创建：${json.data?.proposalId ?? ""}（请在审批流中确认后激活）`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  };

  const numInput = "w-20 rounded-md border border-border bg-background px-2 py-1 text-xs";
  const labelCls = "text-hint text-xs w-40 shrink-0";

  return (
    <div className="bg-card border-border rounded-2xl border p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-foreground text-sm font-semibold flex items-center gap-2">
          <SlidersHorizontal className="text-muted-foreground size-4" />
          Harness 工程 · 运行时配置（{agentName}）
        </h3>
        <span className="text-hint text-xs">变更经提案审批后整段写入，支持快照回滚</span>
      </div>

      {/* 岗位 Profile 一键应用 */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-5">
        {PROFILES.map((p, i) => (
          <button
            key={p.key}
            type="button"
            onClick={() => applyProfile(i)}
            className={cn(
              "rounded-xl border p-3 text-left transition-colors",
              activeProfile === p.key ? "border-primary/50 bg-primary/[0.04]" : "border-border bg-card hover:border-primary/30",
            )}
          >
            <div className="flex items-center gap-1.5">
              <LayoutTemplate className="text-muted-foreground size-3.5" />
              <span className="text-foreground text-xs font-medium">{p.label}</span>
              {activeProfile === p.key && <CheckCircle2 className="text-primary size-3.5" />}
            </div>
            <p className="text-hint text-[10px] mt-1">{p.desc}</p>
          </button>
        ))}
      </div>

      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <span className={labelCls}>评估窗口（tasks）</span>
          <input className={numInput} type="number" value={cfg.evaluationWindow ?? 15} onChange={(e) => setNum("evaluationWindow", e.target.value)} />
          <span className="text-hint text-xs">跌破基线后按窗口聚合评估</span>
        </div>

        <div className="flex items-center gap-3">
          <span className={labelCls}>KPI 恶化 / 突破阈值</span>
          <span className="text-hint text-xs">恶化</span>
          <input className={numInput} type="number" step="0.01" value={cfg.kpiDeviationThresholds?.degradation ?? -0.1} onChange={(e) => setThreshold("degradation", e.target.value)} />
          <span className="text-hint text-xs">突破</span>
          <input className={numInput} type="number" step="0.01" value={cfg.kpiDeviationThresholds?.breakthrough ?? 0.15} onChange={(e) => setThreshold("breakthrough", e.target.value)} />
        </div>

        <div className="flex items-center gap-3">
          <span className={labelCls}>记忆补丁（自动）</span>
          {(["shortTerm", "midTerm", "longTerm"] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={!!cfg.autoMemoryPatch?.[k]}
                onChange={(e) => setMemory(k, e.target.checked)}
              />
              {k === "shortTerm" ? "短期" : k === "midTerm" ? "中期" : "长期"}
            </label>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <span className={labelCls}>最大自动升级</span>
          <select className="w-24 rounded-md border border-border bg-background px-2 py-1 text-xs" value={cfg.maxAutoLevelUpgrade ?? "L2"} onChange={(e) => setGrade(e.target.value)}>
            {["L1", "L2", "L3", "L4"].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </div>

        <div className="flex items-start gap-3">
          <span className={cn(labelCls, "pt-1")}>提案触发器</span>
          <div className="flex flex-wrap gap-2">
            {TRIGGER_OPTIONS.map((t) => (
              <label key={t} className="text-[11px] text-muted-foreground flex items-center gap-1">
                <input type="checkbox" checked={(cfg.proposalTriggers || []).includes(t)} onChange={() => toggleArr("proposalTriggers", t)} />
                {t}
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-start gap-3">
          <span className={cn(labelCls, "pt-1")}>审批要求</span>
          <div className="flex flex-wrap gap-2">
            {APPROVAL_OPTIONS.map((o) => (
              <label key={o} className="text-[11px] text-muted-foreground flex items-center gap-1">
                <input type="checkbox" checked={(cfg.requireApprovalFor || []).includes(o)} onChange={() => toggleArr("requireApprovalFor", o)} />
                {o}
              </label>
            ))}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3 mt-5">
        <span className="text-hint text-xs">提交后需审批激活，可在「治理」Tab 查看提案状态</span>
        <Button size="sm" onClick={submit} disabled={submitting} className="h-8 text-xs">
          <Save className="size-3.5 mr-1" />
          {submitting ? "提交中…" : "保存并提交提案"}
        </Button>
      </div>
    </div>
  );
}