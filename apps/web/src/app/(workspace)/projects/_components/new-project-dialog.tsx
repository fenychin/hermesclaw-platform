"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectList,
  SelectItem,
} from "@/components/ui/select";
import {
  COUNTRY_BASELINES,
  industriesForCountry,
} from "@/lib/compass/country-industry-const";
import type { CompassCountry } from "@orrix/agent-os/event-contracts";

/** 可绑定智能体（/api/agents?scope=visible：demo 与未安装包智能体不出现） */
interface SelectableAgent {
  id: string;
  name: string;
  role?: string | null;
}

const PROJECT_TYPE_OPTIONS: { value: string; label: string }[] = [
  { value: "customer", label: "客户" },
  { value: "order", label: "订单" },
  { value: "exhibition", label: "展会" },
  { value: "product-line", label: "产品线" },
];

export interface NewProjectPayload {
  name: string;
  description: string;
  country: CompassCountry;
  /** 诊断罗盘行业业态 ID；null = 暂不指定行业 */
  industryId: string | null;
  type: string;
  /** 真实智能体 ID 列表（/api/agents?scope=visible） */
  activeAgents: string[];
}

interface NewProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (project: NewProjectPayload) => void;
}

/**
 * 新建项目空间 Dialog 组件
 *
 * 2026-10-29 审查修复批次（P0-1 / P1-5 / P1-7）：
 * - 所属行业：数据源切换为诊断罗盘调研报告行业业态字典（按国家分组），移除
 *   原「外贸/其他」二值硬编码；industryId 由后端 ProjectCreateSchema 独立字段落库
 * - 绑定智能体：从 /api/agents?scope=visible 拉取真实列表按 ID 绑定，
 *   移除原 "Quincy"/"Leon" 名字串硬编码（修复前按 ID 匹配永远落空、AGENT 成员为 0）
 * - 项目类型：放开选择（此前硬编码 product-line，其余分类筛选名存实亡）
 */
export function NewProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: NewProjectDialogProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [country, setCountry] = useState<CompassCountry>("cn");
  const [industryId, setIndustryId] = useState<string>("");
  const [type, setType] = useState<string>("customer");
  const [agents, setAgents] = useState<SelectableAgent[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [selectedAgentIds, setSelectedAgentIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");

  const countryIndustries = industriesForCountry(country);

  // 智能体候选：打开弹窗时拉取本工作空间可见智能体（真实 Agent 记录，非名字串）
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    setAgentsLoading(true);
    fetchWithWorkspace("/api/agents?scope=visible&limit=100")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("获取智能体失败"))))
      .then((json) => {
        if (disposed) return;
        setAgents(((json?.data?.agents ?? json?.agents ?? []) as SelectableAgent[])
          .filter((a) => a?.id && a?.name));
      })
      .catch(() => {
        // 拉取失败不阻断创建（智能体可稍后在项目内补充）
        if (!disposed) setAgents([]);
      })
      .finally(() => {
        if (!disposed) setAgentsLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, [open]);

  const toggleAgent = (id: string) => {
    setSelectedAgentIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetForm = () => {
    setName("");
    setDescription("");
    setCountry("cn");
    setIndustryId("");
    setType("customer");
    setSelectedAgentIds(new Set());
    setError("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("项目名称不能为空");
      return;
    }
    setError("");
    onCreate({
      name: name.trim(),
      description: description.trim(),
      country,
      industryId: industryId || null,
      type,
      activeAgents: Array.from(selectedAgentIds),
    });
    resetForm();
    onOpenChange(false);
  };

  const handleCancel = () => {
    resetForm();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] sm:max-w-[520px] rounded-lg border border-border bg-popover p-6 overflow-hidden">
        <DialogHeader className="mb-4">
          <DialogTitle className="text-foreground text-lg font-semibold">
            新建项目空间
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs mt-1">
            创建一个独立的协作空间，包含独立的中期记忆、智能体分配和文档管理。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* 项目名称 */}
          <div className="space-y-1.5">
            <label className="text-foreground text-sm font-medium">
              项目名称 <span className="text-danger">*</span>
            </label>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (e.target.value.trim()) setError("");
              }}
              placeholder="请输入项目空间名称，例如：BrightPath 户外灯具出口"
              className={error ? "border-danger focus-visible:ring-danger/20" : ""}
            />
            {error && <p className="text-danger text-xs mt-1">{error}</p>}
          </div>

          {/* 国家/地区 + 行业（诊断罗盘调研报告行业业态字典） */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-foreground text-sm font-medium">国家/地区</label>
              <Select
                value={country}
                onValueChange={(v) => {
                  if (!v) return;
                  setCountry(v as CompassCountry);
                  setIndustryId("");
                }}
              >
                <SelectTrigger className="w-full h-[38px] text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectList>
                    {(Object.keys(COUNTRY_BASELINES) as CompassCountry[]).map((c) => (
                      <SelectItem key={c} value={c} className="text-sm">
                        {COUNTRY_BASELINES[c].flag} {COUNTRY_BASELINES[c].label}
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-foreground text-sm font-medium">
                所属行业
              </label>
              <Select
                value={industryId || "none"}
                onValueChange={(v) => setIndustryId(v === "none" || !v ? "" : v)}
              >
                <SelectTrigger className="w-full h-[38px] text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-[300px]">
                  <SelectList>
                    <SelectItem value="none" className="text-sm">暂不指定行业</SelectItem>
                    {countryIndustries.map((ind) => (
                      <SelectItem key={ind.id} value={ind.id} className="text-sm">
                        {ind.name}
                      </SelectItem>
                    ))}
                  </SelectList>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 项目类型 */}
          <div className="space-y-1.5">
            <label className="text-foreground text-sm font-medium">项目类型</label>
            <Select value={type} onValueChange={(v) => v && setType(v)}>
              <SelectTrigger className="w-full h-[38px] text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectList>
                  {PROJECT_TYPE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-sm">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectList>
              </SelectContent>
            </Select>
          </div>

          {/* 绑定智能体（真实 /api/agents，按 ID 绑定） */}
          <div className="space-y-1.5">
            <label className="text-foreground text-sm font-medium">
              绑定智能体
              <span className="text-hint text-xs font-normal ml-2">
                {agentsLoading ? "加载中…" : `已选 ${selectedAgentIds.size} 个（可留空稍后添加）`}
              </span>
            </label>
            {!agentsLoading && agents.length === 0 ? (
              <p className="text-hint text-xs py-1.5">
                工作空间暂无可用智能体；创建后可在「团队成员」中添加。
              </p>
            ) : (
              <div className="max-h-[96px] overflow-y-auto flex flex-wrap gap-1.5 p-1">
                {agents.map((a) => {
                  const selected = selectedAgentIds.has(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => toggleAgent(a.id)}
                      className={cn(
                        "px-2 py-1 rounded-lg text-xs border transition-colors cursor-pointer select-none",
                        selected
                          ? "bg-primary/15 text-primary border-primary/40 font-medium"
                          : "bg-card text-muted-foreground border-border hover:text-foreground hover:border-border/80",
                      )}
                      title={a.role || a.name}
                    >
                      {a.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 项目描述 */}
          <div className="space-y-1.5">
            <label className="text-foreground text-sm font-medium">
              项目描述
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="请描述该项目空间的目标、关联客户或具体交付要求（可选）"
              rows={3}
              className="flex min-h-[80px] w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-hint focus-visible:outline-none focus-visible:border-primary transition-all resize-none"
            />
          </div>

          {/* 底部按钮 */}
          <DialogFooter className="mt-6 gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleCancel}
              className="rounded-lg"
            >
              取消
            </Button>
            <Button type="submit" className="bg-primary text-primary-foreground rounded-lg">
              创建
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
