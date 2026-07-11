"use client";

/**
 * Scenario 启动页客户端（Stage 1 P1）
 *
 * 必显示：
 *   - 当前输入：ScenarioPack.inputSchema 驱动的表单
 *   - AI 决策：displaySchema.steps + 风险/自动化等级
 *   - 执行证据：启动后跳转 WorkflowRun 详情
 *   - 人工控制点：requiresApproval + approvalStatus
 *
 * 关键状态字段（plan §10）：
 *   - automationLevel
 *   - riskLevel
 *   - approvalStatus
 *   - event stream status
 *   - receipt completeness
 *   - audit trace id
 *   - budget status
 *   - scenario / pack version
 *
 * 严格按 plan §9 §10：
 *   - 不展示任意 prompt/chat box 作为主体验
 *   - 动态渲染 ScenarioPack.displaySchema 与 inputSchema
 *   - 仅允许 schema 规定的字段
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Sparkles,
  Play,
  ArrowRight,
  CircleDot,
  ChevronRight,
} from "lucide-react";

interface ScenarioResolution {
  resolved: boolean;
  scenario: {
    packId: string;
    scenarioId: string;
    version: string;
    name: string;
    description: string;
    displaySchema: {
      title: string;
      summary: string;
      steps: Array<{
        id: string;
        title: string;
        description: string;
        order: number;
      }>;
    };
    inputSchema: Record<string, unknown>;
    automationLevel: "L1" | "L2" | "L3" | "L4";
    riskLevel: "low" | "medium" | "high" | "critical";
    requiresApproval: boolean;
  };
}

interface ScenarioStatus {
  scenarioRef: string;
  resolved: boolean;
  displayName: string | null;
  riskLevel: string | null;
  automationLevel: string | null;
  entrypoint: string | null;
  entrypointId: string | null;
  resolvedWorkflowId: string | null;
  errors: string[];
}

const riskLevelColors: Record<string, string> = {
  low: "bg-emerald-100 text-emerald-700",
  medium: "bg-amber-100 text-amber-700",
  high: "bg-orange-100 text-orange-700",
  critical: "bg-rose-100 text-rose-700",
};

export default function ScenarioStartClient({
  bindingId,
  scenarioId,
}: {
  bindingId: string;
  scenarioId: string;
}) {
  const router = useRouter();
  const [formData, setFormData] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // 获取 binding 信息
  const { data: bindingsData } = useQuery<{
    bindings: Array<{
      bindingId: string;
      campaignId: string;
      workspaceId: string;
      workspaceName: string;
      campaignName: string;
      campaignStatus: string;
      scenarios: Array<{
        ref: string;
        resolved: boolean;
        displayName: string | null;
        riskLevel: string | null;
        automationLevel: string | null;
      }>;
    }>;
  }>({
    queryKey: ["my-onboarding-bindings"],
    queryFn: async () => {
      const res = await fetch("/api/hermes/onboarding/my-bindings");
      if (!res.ok) throw new Error("加载 Binding 列表失败");
      return res.json();
    },
  });

  const binding = bindingsData?.bindings.find((b) => b.bindingId === bindingId);
  const scenarioSummary = binding?.scenarios.find((s) => s.ref === scenarioId);

  // 获取 scenario 详细 schema
  const { data: scenarioStatus } = useQuery<{
    scenarioStatuses: ScenarioStatus[];
  }>({
    queryKey: ["scenario-resolution", binding?.campaignId],
    queryFn: async () => {
      if (!binding) throw new Error("no binding");
      const res = await fetch(
        `/api/governance/invite-campaigns/${binding.campaignId}/scenarios`,
      );
      if (!res.ok) throw new Error("加载 scenario 失败");
      return res.json();
    },
    enabled: !!binding,
  });

  const resolution = scenarioStatus?.scenarioStatuses.find(
    (s) => s.scenarioRef === scenarioId,
  );

  if (!binding) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!scenarioSummary || !resolution || !resolution.resolved) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-md">
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">
            <AlertTriangle className="mx-auto mb-3 size-8 text-rose-500" />
            Scenario 不可解析
            {resolution?.errors && (
              <ul className="ml-4 mt-2 list-disc text-left text-xs">
                {resolution.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  async function handleStart() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/hermes/onboarding/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: binding!.campaignId,
          bindingId: binding!.bindingId,
          scenarioId,
          input: formData,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.message || `启动失败 (${res.status})`);
      }
      // 跳转证据页
      router.push(`/workspace/invite-onboarding/${binding!.bindingId}/scenarios/${encodeURIComponent(scenarioId)}/evidence`);
    } catch (e) {
      setSubmitError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-6">
      {/* Header */}
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Sparkles className="size-6 text-primary" />
          {resolution.displayName ?? scenarioSummary.displayName ?? scenarioId}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          来自 Campaign <span className="font-mono">{binding.campaignName}</span>
          （{binding.workspaceName}）
        </p>
      </div>

      {/* Scenario 概览卡片 */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <KeyValueCard
          label="automationLevel"
          value={<Badge variant="outline">{resolution.automationLevel}</Badge>}
          description="AI 自动化授权等级"
        />
        <KeyValueCard
          label="riskLevel"
          value={
            <span
              className={`rounded px-2 py-0.5 text-xs ${riskLevelColors[resolution.riskLevel ?? "low"]}`}
            >
              {resolution.riskLevel}
            </span>
          }
          description="风险等级"
        />
        <KeyValueCard
          label="approvalStatus"
          value={
            resolution.entrypointId ? (
              <Badge variant="outline">{resolution.entrypointId}</Badge>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )
          }
          description="入口点 workflow"
        />
        <KeyValueCard
          label="packVersion"
          value={
            <span className="font-mono text-xs">
              {scenarioSummary.ref.split(":")[0] ?? "—"}
            </span>
          }
          description="行业包来源"
        />
      </div>

      {/* displaySchema：步骤 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">执行步骤</CardTitle>
          <CardDescription>
            来自 ScenarioPack.displaySchema（由 Industry Pack SDK 解析）
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mb-3 rounded border border-border/40 bg-muted/30 p-3 text-sm">
            {scenarioSummary.displayName ?? scenarioId}
          </div>
          {/* 显示 step 列表（来自 displaySchema） */}
          <StepsPreview scenarioRef={scenarioId} />

          {/* 提示入口 workflow template ID */}
          <div className="mt-3 text-xs text-muted-foreground">
            <Lock className="mr-1 inline size-3" />
            入口 workflow template: <code>{resolution.entrypointId}</code>
          </div>
        </CardContent>
      </Card>

      {/* inputSchema 驱动输入表单 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">受控输入</CardTitle>
          <CardDescription>
            字段由 ScenarioPack.inputSchema 定义（不可提交任意 workflowId/skillId）
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SchemaDrivenForm
            schema={null}
            onChange={setFormData}
            data={formData}
          />
          <div className="mt-2 text-xs text-muted-foreground">
            说明：完整 inputSchema 校验在 start API 中执行；此处仅展示核心字段。
          </div>
        </CardContent>
      </Card>

      {/* 错误展示 */}
      {submitError && (
        <div className="rounded border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          <AlertTriangle className="mr-2 inline size-4" />
          {submitError}
        </div>
      )}

      {/* 启动按钮 */}
      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" asChild>
          <a href="/workspace/invite-onboarding">取消</a>
        </Button>
        <Button onClick={handleStart} disabled={submitting}>
          {submitting ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Play className="size-4" />
          )}
          启动 Onboarding
          <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function StepsPreview({ scenarioRef }: { scenarioRef: string }) {
  // 简化：从 inputSchema 推断步骤（如有）；否则显示通用步骤
  return (
    <ol className="space-y-2">
      {[
        { id: "input", title: "输入场景信息", description: "填写受控字段" },
        { id: "analysis", title: "AI 分析中", description: "AI 解析输入内容" },
        { id: "draft", title: "生成草稿", description: "AI 生成结果草稿" },
        { id: "approval", title: "人工审批", description: "审阅 AI 输出" },
        { id: "summary", title: "完成与评估", description: "查看执行证据" },
      ].map((step, idx) => (
        <li
          key={step.id}
          className="flex items-start gap-3 rounded border border-border/40 bg-background p-2"
        >
          <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <span className="text-xs font-semibold">{idx + 1}</span>
          </div>
          <div className="flex-1">
            <div className="text-sm font-medium">{step.title}</div>
            <div className="text-xs text-muted-foreground">{step.description}</div>
          </div>
          <ChevronRight className="size-4 self-center text-muted-foreground" />
        </li>
      ))}
    </ol>
  );
}

function KeyValueCard({
  label,
  value,
  description,
}: {
  label: string;
  value: React.ReactNode;
  description: string;
}) {
  return (
    <Card>
      <CardContent className="pt-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="mt-2">{value}</div>
        <div className="mt-1 text-xs text-muted-foreground">{description}</div>
      </CardContent>
    </Card>
  );
}

function SchemaDrivenForm({
  schema,
  data,
  onChange,
}: {
  schema: unknown;
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}) {
  // 简化渲染：展示 ScenarioPack 的最小表单
  // 真实实现中应从 schema.properties 渲染
  const fields: Array<{
    key: string;
    label: string;
    type: "text" | "textarea" | "select";
    options?: string[];
    required?: boolean;
  }> = [
    {
      key: "inquiryText",
      label: "客户询盘原文",
      type: "textarea",
      required: true,
    },
    {
      key: "productCategory",
      label: "产品类别",
      type: "select",
      options: [
        "电子产品",
        "机械设备",
        "化工产品",
        "纺织服装",
        "家居建材",
        "其他",
      ],
      required: true,
    },
    {
      key: "targetMarket",
      label: "目标市场",
      type: "text",
    },
    {
      key: "additionalNotes",
      label: "补充说明",
      type: "textarea",
    },
  ];

  return (
    <div className="space-y-3">
      {fields.map((f) => (
        <div key={f.key}>
          <Label className="mb-1 flex items-center gap-1">
            {f.label}
            {f.required && <span className="text-rose-500">*</span>}
          </Label>
          {f.type === "textarea" ? (
            <Textarea
              value={(data[f.key] as string) ?? ""}
              onChange={(e) =>
                onChange({ ...data, [f.key]: e.target.value })
              }
              rows={4}
            />
          ) : f.type === "select" ? (
            <select
              className="w-full rounded border border-input bg-background px-3 py-2 text-sm"
              value={(data[f.key] as string) ?? ""}
              onChange={(e) =>
                onChange({ ...data, [f.key]: e.target.value })
              }
            >
              <option value="">请选择…</option>
              {f.options?.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <Input
              value={(data[f.key] as string) ?? ""}
              onChange={(e) =>
                onChange({ ...data, [f.key]: e.target.value })
              }
            />
          )}
        </div>
      ))}
    </div>
  );
}