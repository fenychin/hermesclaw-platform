"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Puzzle, Trash2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Agent, ExternalPluginHook } from "@/types";

/**
 * 插件外挂引擎面板
 * —— 展示智能体的外挂插件能力（externalPluginHooks 推荐 + 已绑定插件型技能 ext-*），
 *    解除走既有 Agent 技能绑定通路（PUT /api/brain/agents/[id]/skill-bindings）。
 *    新增外挂插件：插件安装为 Skill（external:*）后在此/技能 Tab 挂载 —— 复用既有插件→技能→绑定链路。
 */
export function PluginEnginePanel({ agent }: { agent: Agent }) {
  const [busyId, setBusyId] = useState<string | null>(null);

  const hooks: ExternalPluginHook[] = agent.externalPluginHooks ?? [];
  const boundPluginSkills = (agent.bindSkills ?? []).filter((id) => id.startsWith("ext-"));
  const hookBound = (id: string) => (agent.bindSkills ?? []).includes(id);

  async function unbind(skillId: string) {
    setBusyId(skillId);
    try {
      const next = (agent.bindSkills ?? []).filter((s) => s !== skillId);
      const res = await fetch(`/api/brain/agents/${agent.id}/skill-bindings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skillBindings: next }),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error || `HTTP ${res.status}`);
      toast.success("已解除外挂插件，刷新生效");
      window.location.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "解除失败");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="bg-card border-border rounded-2xl border p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-foreground text-sm font-semibold flex items-center gap-2">
          <Puzzle className="text-muted-foreground size-4" />
          插件外挂引擎 · {agent.name}
        </h3>
        <span className="text-hint text-xs">外挂插件 = 安装为技能后挂载（复用插件→技能→绑定通路）</span>
      </div>

      <div className="space-y-2 mb-5">
        <p className="text-hint text-xs font-medium">推荐外挂插件（externalPluginHooks）</p>
        {hooks.length === 0 ? (
          <p className="text-hint text-xs">暂无预置推荐插件</p>
        ) : (
          hooks.map((h) => (
            <div key={h.id} className="flex items-center justify-between rounded-lg border border-border p-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-foreground text-xs font-medium">{h.name}</span>
                  <span
                    className={cn(
                      "text-[10px] rounded px-1.5 py-0.5 shrink-0",
                      h.autonomyLevel === "approve"
                        ? "bg-warning/10 text-warning"
                        : h.autonomyLevel === "suggest"
                          ? "bg-primary/10 text-primary"
                          : "bg-success/10 text-success",
                    )}
                  >
                    {h.autonomyLevel}
                  </span>
                </div>
                <p className="text-hint text-[11px] mt-0.5">{h.description}</p>
              </div>
              {hookBound(h.id) ? (
                <span className="text-[10px] text-primary shrink-0">已挂载</span>
              ) : (
                <span className="text-[10px] text-hint shrink-0">未挂载</span>
              )}
            </div>
          ))
        )}
      </div>

      <div>
        <p className="text-hint text-xs font-medium mb-2">已绑定插件型技能（ext-*）</p>
        {boundPluginSkills.length === 0 ? (
          <p className="text-hint text-xs">
            （在「技能」Tab 或插件市场中安装插件为技能后，在此即可看到并管理）
          </p>
        ) : (
          boundPluginSkills.map((sid) => (
            <div key={sid} className="flex items-center justify-between rounded-lg border border-border p-2.5 mb-2">
              <span className="text-xs text-foreground font-mono">{sid}</span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs text-danger hover:bg-danger/5"
                onClick={() => unbind(sid)}
                disabled={busyId === sid}
              >
                <Trash2 className="size-3 mr-1" />
                解除
              </Button>
            </div>
          ))
        )}
      </div>

      <div className="flex items-center justify-end gap-3 mt-5">
        <span className="text-hint text-xs">新增外挂插件：先在插件市场安装为技能，再到「技能」Tab 勾选挂载</span>
        <a href="/plugins" className="shrink-0">
          <Button size="sm" className="h-8 text-xs">
            <Plus className="size-3.5 mr-1" />
            前往插件市场
          </Button>
        </a>
      </div>
    </div>
  );
}