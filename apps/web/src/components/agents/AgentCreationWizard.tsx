"use client";

/**
 * AgentCreationWizard —— 孤岛版 Wizard（行业包驱动）
 *
 * ⚠️ B19 技术债标记（2026-07-19，审查报告 §六 P3-B19）：
 *   本组件是 v3.5 早期实现的「行业包 + 技能选择」Wizard，调用
 *   POST /api/agents/wizard-create 路由（agent-wizard-service.ts），
 *   在 B1 修复前是孤岛版服务层的唯一调用方。
 *
 *   B1 修复后状态：
 *     - 落地版 NewAgentDialog（/components/brain/agents/NewAgentDialog.tsx）
 *       通过 POST /api/agents 复用了 createAgentFromWizard 服务层
 *     - 本组件保留为「行业包驱动」UX 路线，但目前无任何业务页面引用
 *     - 仅 AgentCreationWizard.test.tsx 测试用例依赖此组件
 *
 *   后续重构方向（二选一）：
 *     A. 在 /brain/agents 列表页增加「行业包驱动创建」次级入口，
 *        引用本组件作为 NewAgentDialog 的补充（适合多行业包场景）
 *     B. 待行业包 UX 路线确认废弃后，删除本组件 + 测试 + wizard-create 路由
 *        （落地版 NewAgentDialog 已覆盖单行业包创建需求）
 *
 *   当前选择保留本组件 + 测试，等业务决策后再选 A 或 B。
 *   详见 docs/code-wiki-brain-agents.md §六 P3-B19。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAgentConfigStore, type AgentTemplateSummary } from "@/stores/agent-config-store";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type VariantProps } from "class-variance-authority";
import {
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  AlertTriangle,
  Target,
  Zap,
  Copy,
  Lock,
} from "lucide-react";

// ============================================================
// 类型
// ============================================================

interface IndustrySkill {
  id: string;
  name: string;
  description: string;
}

interface CapabilitySkillResponse {
  id?: unknown;
  name?: unknown;
  description?: unknown;
}

interface WizardResult {
  agentId: string;
  harnessId?: string;
  taskId?: string;
  automationLevel: "L1" | "L2" | "L3" | "L4";
  riskLevel: "low" | "medium" | "high" | "critical";
  harnessStatus: "draft" | "active";
  approvalRequired: boolean;
  approvalCheckpointId?: string | null;
  canaryStatus: "started" | "pending_approval" | "promoted";
  auditTraceId: string;
  executionSummary: null;
}

interface AgentCreationWizardProps {
  /** 当前工作区 ID */
  workspaceId: string;
  /** 行业包 ID（如 foreign-trade） */
  industryId: string;
  /** 当前操作者 ID（RBAC 审计） */
  requestedBy: string;
  /** 是否打开 */
  open: boolean;
  /** 打开状态变化回调 */
  onOpenChange: (open: boolean) => void;
}

// ============================================================
// 常量
// ============================================================

const HUMAN_GATE_OPTIONS = [
  { id: "send-email", label: "发送邮件", description: "任何外发邮件需你最终确认" },
  { id: "modify-quote", label: "修改报价", description: "报价折扣或条款变更需你审批" },
  { id: "create-order", label: "创建订单", description: "生成正式订单前需你拍板" },
  { id: "trigger-workflow", label: "触发工作流", description: "执行关键工作流前需你授权" },
];

const STEPS = [
  { index: 1, label: "核心任务" },
  { index: 2, label: "自动动作" },
  { index: 3, label: "人工控制" },
];

// ============================================================
// 组件
// ============================================================

export function AgentCreationWizard({
  workspaceId,
  industryId,
  requestedBy,
  open,
  onOpenChange,
}: AgentCreationWizardProps) {
  // ---- 局部 Wizard 状态 ----
  const [step, setStep] = useState(1);
  const [goal, setGoal] = useState("");
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [selectedGates, setSelectedGates] = useState<string[]>([]);

  // ---- 技能加载 ----
  const [skills, setSkills] = useState<IndustrySkill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);

  // ---- 提交 ----
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<WizardResult | null>(null);

  // ---- Store / Router ----
  const patchNewAgent = useAgentConfigStore((s) => s.actions.patchNewAgent);
  const router = useRouter();

  // ---- SSE 订阅状态 ----
  const sseRef = useRef<EventSource | null>(null);
  const isMountedRef = useRef(true);

  // 重置状态（每次打开时）
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setGoal("");
    setSelectedSkillIds([]);
    setSelectedGates([]);
    setSkills([]);
    setSkillsError(null);
    setSubmitError(null);
    setResult(null);
    setSubmitting(false);

    async function loadSkills() {
      setSkillsLoading(true);
      try {
        const res = await fetch(`/api/industry-packs/${encodeURIComponent(industryId)}/capabilities`);
        if (!res.ok) throw new Error(`加载行业技能失败 (${res.status})`);
        const data = await res.json();
        const list = Array.isArray(data?.skills) ? data.skills : [];
        const mapped: IndustrySkill[] = list.map((s: CapabilitySkillResponse) => ({
          id: String(s.id ?? ""),
          name: String(s.name ?? s.id ?? ""),
          description: String(s.description ?? ""),
        }));
        setSkills(mapped.filter((s) => s.id));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "加载技能列表失败";
        setSkillsError(msg);
      } finally {
        setSkillsLoading(false);
      }
    }

    loadSkills();
  }, [open, industryId]);

  const progressValue = useMemo(() => {
    if (result) return 100;
    return ((step - 1) / STEPS.length) * 100;
  }, [step, result]);

  const canGoNext = useMemo(() => {
    if (step === 1) return goal.trim().length > 0;
    if (step === 2) return selectedSkillIds.length > 0;
    if (step === 3) return true;
    return false;
  }, [step, goal, selectedSkillIds]);

  const toggleSkill = (id: string) => {
    setSelectedSkillIds((prev) =>
      prev.includes(id) ? prev.filter((a) => a !== id) : [...prev, id]
    );
  };

  const toggleGate = (id: string) => {
    setSelectedGates((prev) =>
      prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]
    );
  };

  const handleNext = () => {
    if (step < 3) setStep((s) => s + 1);
  };

  const handleBack = () => {
    if (step > 1) setStep((s) => s - 1);
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const humanGates = HUMAN_GATE_OPTIONS.filter((g) => selectedGates.includes(g.id)).map(
        (g) => g.label
      );

      const res = await fetch("/api/agents/wizard-create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: goal.trim(),
          selectedSkillIds,
          humanGates,
          workspaceId,
          industryId,
          requestedBy,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? json.error ?? `创建失败 (${res.status})`);
      }

      const data = json.data as WizardResult;
      setResult(data);

      // 将新 Agent patch 进 agentConfigStore
      const newAgent: AgentTemplateSummary = {
        id: data.agentId,
        name: goal.trim().slice(0, 50),
        role: "AI 数字员工",
        description: goal.trim(),
        tags: selectedSkillIds,
      };
      patchNewAgent(newAgent);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "创建智能体时发生未知错误";
      setSubmitError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    onOpenChange(false);
  };

  const handleChatNow = () => {
    if (!result?.agentId) return;
    router.push(`/chat?agentId=${encodeURIComponent(result.agentId)}`);
  };

  // SSE 订阅：实时更新 harness / canary 状态
  useEffect(() => {
    if (!result?.agentId) return;
    isMountedRef.current = true;

    const url = new URL("/api/openclaw/events", window.location.origin);
    url.searchParams.set("agentId", result.agentId);
    const es = new EventSource(url.toString());
    sseRef.current = es;

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.eventType === "harness.snapshot.created") {
          if (isMountedRef.current) {
            setResult((prev) =>
              prev ? { ...prev, harnessStatus: "active" } : prev
            );
          }
        } else if (data.eventType === "canary.started") {
          if (isMountedRef.current) {
            setResult((prev) =>
              prev ? { ...prev, canaryStatus: "started" } : prev
            );
          }
        } else if (data.eventType === "canary.promoted") {
          if (isMountedRef.current) {
            setResult((prev) =>
              prev
                ? { ...prev, harnessStatus: "active", canaryStatus: "promoted" }
                : prev
            );
          }
        }
      } catch (err) {
        console.error("SSE message parse error:", err);
      }
    };

    es.onerror = () => {
      es.close();
    };

    return () => {
      isMountedRef.current = false;
      es.close();
      sseRef.current = null;
    };
  }, [result?.agentId]);

  // ============================================================
  // 渲染
  // ============================================================

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Bot className="size-4" />
            </div>
            <DialogTitle>创建 AI 数字员工</DialogTitle>
          </div>
          <DialogDescription>
            {result
              ? "智能体已构建完成，以下是关键信息摘要"
              : `步骤 ${step}/${STEPS.length}：${STEPS[step - 1]?.label ?? ""}`}
          </DialogDescription>
        </DialogHeader>

        {/* 进度指示器 */}
        <div className="space-y-2 pt-1">
          <Progress value={progressValue} />
          <div className="flex justify-between text-[10px] text-muted-foreground uppercase tracking-wider">
            {STEPS.map((s) => (
              <span
                key={s.index}
                className={cn(
                  "transition-colors",
                  s.index <= step || result ? "text-primary font-medium" : ""
                )}
              >
                {s.label}
              </span>
            ))}
          </div>
        </div>

        {/* 内容区 */}
        <div className="min-h-[260px] py-2">
          {result ? (
            <AgentCreatedSummary
              result={result}
              goal={goal}
              selectedSkillIds={selectedSkillIds}
              selectedGates={selectedGates}
            />
          ) : (
            <>
              {step === 1 && (
                <StepGoal value={goal} onChange={setGoal} />
              )}
              {step === 2 && (
                <StepActions
                  skills={skills}
                  loading={skillsLoading}
                  error={skillsError}
                  selected={selectedSkillIds}
                  onToggle={toggleSkill}
                />
              )}
              {step === 3 && (
                <StepHumanGates
                  selected={selectedGates}
                  onToggle={toggleGate}
                  goal={goal}
                  selectedSkillIds={selectedSkillIds}
                />
              )}
            </>
          )}
        </div>

        {/* 错误提示 */}
        {submitError && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
            <AlertTriangle className="size-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-medium">创建失败</p>
              <p className="opacity-90">{submitError}</p>
            </div>
          </div>
        )}

        {/* 底部操作 */}
        <div className="flex justify-between gap-3 pt-2">
          {result ? (
            <div className="flex gap-3 ml-auto">
              {result.approvalRequired ? (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger
                      render={<Button disabled>立即对话</Button>}
                    />
                    <TooltipContent>
                      需管理员审批通过并激活 Harness 后方可使用
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              ) : (
                <Button onClick={handleChatNow}>立即对话</Button>
              )}
              <Button variant="outline" onClick={handleClose}>
                完成
              </Button>
            </div>
          ) : (
            <>
              <Button
                variant="outline"
                onClick={step === 1 ? handleClose : handleBack}
                disabled={submitting}
              >
                {step === 1 ? "取消" : (
                  <>
                    <ChevronLeft className="size-4" />
                    上一步
                  </>
                )}
              </Button>

              {step < 3 ? (
                <Button onClick={handleNext} disabled={!canGoNext}>
                  下一步
                  <ChevronRight className="size-4" />
                </Button>
              ) : (
                <Button
                  onClick={handleSubmit}
                  disabled={submitting || !canGoNext}
                >
                  {submitting ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      ORRIX Core 正在生成 Harness 草案并进行安全校验...
                    </>
                  ) : (
                    <>
                      <Zap className="size-4" />
                      创建智能体
                    </>
                  )}
                </Button>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Step 1：核心任务
// ============================================================

function StepGoal({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label htmlFor="wizard-goal" className="text-sm font-medium text-foreground">
          你希望这个智能体完成什么核心任务？
        </label>
        <p className="text-xs text-muted-foreground">
          用一句话描述它的工作目标，越具体越好。
        </p>
      </div>
      <textarea
        id="wizard-goal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="每天自动整理展会询盘，生成跟进优先级报告"
        className={cn(
          "w-full min-h-[140px] resize-none rounded-lg border border-input bg-background px-3 py-2 text-sm",
          "placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "outline-none transition-all"
        )}
        maxLength={2000}
      />
      <div className="flex justify-end text-[10px] text-muted-foreground">
        {value.length}/2000
      </div>
    </div>
  );
}

// ============================================================
// Step 2：自动动作
// ============================================================

function StepActions({
  skills,
  loading,
  error,
  selected,
  onToggle,
}: {
  skills: IndustrySkill[];
  loading: boolean;
  error: string | null;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  if (loading) {
    return (
      <div className="flex h-[200px] flex-col items-center justify-center gap-2 text-muted-foreground">
        <Loader2 className="size-5 animate-spin" />
        <span className="text-xs">加载行业技能中...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-[200px] flex-col items-center justify-center gap-2 text-destructive text-center">
        <AlertTriangle className="size-5" />
        <span className="text-xs">{error}</span>
        <span className="text-[10px] text-muted-foreground">请刷新页面或联系管理员</span>
      </div>
    );
  }

  if (skills.length === 0) {
    return (
      <div className="flex h-[200px] flex-col items-center justify-center gap-2 text-muted-foreground text-center">
        <Target className="size-5" />
        <span className="text-xs">当前行业包暂无可用技能</span>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">它需要自动执行哪些动作？</h3>
        <p className="text-xs text-muted-foreground">选择该智能体需要具备的能力。</p>
      </div>
      <div className="grid gap-2">
        {skills.map((skill) => {
          const checked = selected.includes(skill.id);
          return (
            <label
              key={skill.id}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                checked
                  ? "border-primary bg-primary/5"
                  : "border-border bg-card hover:bg-accent/50"
              )}
            >
              <Checkbox
                checked={checked}
                onCheckedChange={() => onToggle(skill.id)}
                className="mt-0.5"
              />
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-foreground">{skill.name}</p>
                {skill.description && (
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {skill.description}
                  </p>
                )}
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================
// Step 3：人工控制点
// ============================================================

function StepHumanGates({
  selected,
  onToggle,
  goal,
  selectedSkillIds,
}: {
  selected: string[];
  onToggle: (id: string) => void;
  goal: string;
  selectedSkillIds: string[];
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-foreground">哪些决定需要你最终拍板？</h3>
        <p className="text-xs text-muted-foreground">
          选中的节点将成为工作流中的人工审批检查点。
        </p>
      </div>

      <div className="grid gap-2">
        {HUMAN_GATE_OPTIONS.map((gate) => {
          const checked = selected.includes(gate.id);
          return (
            <label
              key={gate.id}
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                checked
                  ? "border-primary bg-primary/5"
                  : "border-border bg-card hover:bg-accent/50"
              )}
            >
              <Checkbox
                checked={checked}
                onCheckedChange={() => onToggle(gate.id)}
                className="mt-0.5"
              />
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-foreground">{gate.label}</p>
                <p className="text-xs text-muted-foreground">{gate.description}</p>
              </div>
            </label>
          );
        })}
      </div>

      {/* 四问摘要预览 */}
      <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2">
        <p className="text-[11px] font-medium text-foreground">创建前确认</p>
        <div className="grid gap-1 text-[11px] text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">输入：</span>
            {goal.trim() || "未填写"}
          </p>
          <p>
            <span className="font-medium text-foreground">AI 决策：</span>
            {selectedSkillIds.length > 0
              ? `自动执行 ${selectedSkillIds.length} 项动作`
              : "未选择动作"}
          </p>
          <p>
            <span className="font-medium text-foreground">执行证据：</span>
            创建后将生成 Agent ID 与 Harness 快照
          </p>
          <p>
            <span className="font-medium text-foreground">人工控制点：</span>
            {selected.length > 0
              ? selected.map((id) => HUMAN_GATE_OPTIONS.find((g) => g.id === id)?.label).join("、")
              : "无（L3 自动执行）"}
          </p>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 成功摘要
// ============================================================

function AgentCreatedSummary({
  result,
  goal,
  selectedSkillIds,
  selectedGates,
}: {
  result: WizardResult;
  goal: string;
  selectedSkillIds: string[];
  selectedGates: string[];
}) {
  const levelColor: Record<string, NonNullable<VariantProps<typeof badgeVariants>["variant"]>> = {
    L1: "secondary",
    L2: "secondary",
    L3: "default",
    L4: "destructive",
  };

  const riskColor: Record<string, NonNullable<VariantProps<typeof badgeVariants>["variant"]>> = {
    low: "secondary",
    medium: "default",
    high: "destructive",
    critical: "destructive",
  };

  const [copied, setCopied] = useState(false);

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 复制失败静默处理，不影响主链路
    }
  };

  const harnessBadgeText =
    result.harnessStatus === "draft"
      ? "草案审核中（24h Canary 观察期）"
      : "已激活";

  return (
    <div className="space-y-4">
      {/* 成功头部 */}
      <div className="flex flex-col items-center gap-2 py-2 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-success/10 text-success">
          <CheckCircle2 className="size-6" />
        </div>
        <h3 className="text-base font-semibold text-foreground">智能体构建成功</h3>
        <p className="text-xs text-muted-foreground">ORRIX Core 已生成 AgentPolicy、Workflow 与 HarnessSnapshot</p>
      </div>

      {/* 审批警告 */}
      {result.approvalRequired && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-medium">需管理员审批后才能激活，等待审批</p>
            {result.approvalCheckpointId && (
              <p className="opacity-90">审批检查点：{result.approvalCheckpointId}</p>
            )}
          </div>
        </div>
      )}

      {/* 核心信息 */}
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">Agent ID</span>
          <code className="text-[11px] font-mono bg-muted px-1.5 py-0.5 rounded">{result.agentId}</code>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">自动化等级</span>
          <Badge variant={levelColor[result.automationLevel]}>{result.automationLevel}</Badge>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">风险等级</span>
          <Badge variant={riskColor[result.riskLevel]}>{result.riskLevel}</Badge>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">Harness 状态</span>
          {result.harnessStatus === "draft" ? (
            <Badge
              variant="outline"
              className="bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-900"
            >
              {harnessBadgeText}
            </Badge>
          ) : (
            <Badge variant="default">{harnessBadgeText}</Badge>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">Canary 状态</span>
          <div className="flex items-center gap-1.5">
            {result.canaryStatus === "started" ? (
              <>
                <Progress value={33} className="h-1.5 w-16 animate-pulse" />
                <span className="text-[10px] text-muted-foreground">观察中</span>
              </>
            ) : result.canaryStatus === "pending_approval" ? (
              <>
                <Lock className="size-3 text-muted-foreground" />
                <span className="text-[10px] text-muted-foreground">待审批</span>
              </>
            ) : (
              <span className="text-[10px] text-muted-foreground">已晋级</span>
            )}
          </div>
        </div>
        {result.harnessId && (
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Harness 快照</span>
            <code className="text-[10px] font-mono bg-muted px-1.5 py-0.5 rounded truncate max-w-[180px]">
              {result.harnessId}
            </code>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">审计追踪 ID</span>
          <div className="flex items-center gap-1">
            <a
              href={`/audit-logs?traceId=${encodeURIComponent(result.auditTraceId)}`}
              className="text-[10px] font-mono bg-muted px-1.5 py-0.5 rounded truncate max-w-[140px] hover:underline"
            >
              {result.auditTraceId}
            </a>
            <Button
              variant="ghost"
              size="icon"
              className="h-5 w-5"
              onClick={() => handleCopy(result.auditTraceId)}
              aria-label="复制审计追踪 ID"
            >
              {copied ? <CheckCircle2 className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">执行记录</span>
          <span className="text-xs text-muted-foreground">
            {result.executionSummary === null
              ? "暂无执行记录，将在首次任务完成后生成"
              : "已生成"}
          </span>
        </div>
      </div>

      {/* 四问答案 */}
      <div className="space-y-2">
        <p className="text-[11px] font-medium text-foreground">运行摘要</p>
        <div className="grid gap-2 rounded-lg border border-border bg-muted/30 p-3 text-[11px] text-muted-foreground">
          <div className="flex gap-2">
            <span className="shrink-0 font-medium text-foreground w-20">输入是什么</span>
            <span className="line-clamp-2">{goal.trim()}</span>
          </div>
          <div className="flex gap-2">
            <span className="shrink-0 font-medium text-foreground w-20">AI 决策是什么</span>
            <span>
              自动化等级 {result.automationLevel}，风险等级 {result.riskLevel}；
              绑定 {selectedSkillIds.length} 个技能执行动作。
            </span>
          </div>
          <div className="flex gap-2">
            <span className="shrink-0 font-medium text-foreground w-20">执行证据是什么</span>
            <span>
              Agent ID {result.agentId}，Harness 快照 {result.harnessId ?? "—"}，
              审计日志已记录 agent.created。
            </span>
          </div>
          <div className="flex gap-2">
            <span className="shrink-0 font-medium text-foreground w-20">人工控制点是什么</span>
            <span>
              {selectedGates.length > 0
                ? selectedGates
                    .map((id) => HUMAN_GATE_OPTIONS.find((g) => g.id === id)?.label)
                    .join("、")
                : "无（自动执行）"}
              {result.approvalRequired ? "；需管理员审批后激活" : ""}
            </span>
          </div>
        </div>
      </div>

      {/* 技能绑定列表 */}
      {selectedSkillIds.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-medium text-foreground">已绑定技能</p>
          <div className="flex flex-wrap gap-1.5">
            {selectedSkillIds.map((id) => (
              <Badge key={id} variant="outline" className="text-[10px]">
                {id}
              </Badge>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
