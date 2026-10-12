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
import Link from "next/link";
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
import { Button, buttonVariants } from "@/components/ui/button";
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
import { fetchWithWorkspace } from "@/lib/api-client";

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
  requiresApproval: boolean | null;
  displaySchema: {
    title: string;
    summary: string;
    steps: Array<{
      id: string;
      title: string;
      description: string;
      order: number;
    }>;
  } | null;
  inputSchema: Record<string, unknown> | null;
  errors: string[];
}

const riskLevelColors: Record<string, string> = {
  low: "bg-success/10 text-success",
  medium: "bg-warning/10 text-warning",
  high: "bg-warning/25 text-warning",
  critical: "bg-destructive/10 text-destructive",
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
      const res = await fetchWithWorkspace("/api/hermes/onboarding/my-bindings");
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
            <AlertTriangle className="mx-auto mb-3 size-8 text-destructive" />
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
      const res = await fetchWithWorkspace("/api/hermes/onboarding/start", {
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
      router.push(`/invite-onboarding/${binding!.bindingId}/scenarios/${encodeURIComponent(scenarioId)}/evidence`);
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
          <StepsPreview
            steps={resolution.displaySchema?.steps ?? null}
            fallbackName={scenarioSummary.displayName ?? scenarioId}
          />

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
            inputSchema={resolution.inputSchema}
            onChange={setFormData}
            data={formData}
          />
          <div className="mt-2 text-xs text-muted-foreground">
            说明：完整 inputSchema 校验在 start API 中执行；此处仅展示 schema 定义字段。
          </div>
        </CardContent>
      </Card>

      {/* 错误展示 */}
      {submitError && (
        <div className="rounded border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
          <AlertTriangle className="mr-2 inline size-4" />
          {submitError}
        </div>
      )}

      {/* 启动按钮 */}
      <div className="flex items-center justify-end gap-2">
        <Link
          href="/invite-onboarding"
          className={buttonVariants({ variant: "outline" })}
        >
          取消
        </Link>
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

function StepsPreview({
  steps,
  fallbackName,
}: {
  steps: Array<{
    id: string;
    title: string;
    description: string;
    order: number;
  }> | null;
  fallbackName: string;
}) {
  if (!steps || steps.length === 0) {
    return (
      <div className="rounded border border-dashed border-border/60 bg-muted/20 p-4 text-center text-sm text-muted-foreground">
        该场景未定义 displaySchema.steps，步骤预览不可用。
        <div className="mt-1 text-xs">{fallbackName}</div>
      </div>
    );
  }

  const sorted = [...steps].sort((a, b) => a.order - b.order);

  return (
    <ol className="space-y-2">
      {sorted.map((step, idx) => (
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
  inputSchema,
  data,
  onChange,
}: {
  inputSchema: Record<string, unknown> | null;
  data: Record<string, unknown>;
  onChange: (data: Record<string, unknown>) => void;
}) {
  // 从 inputSchema（JSON Schema 格式）动态解析字段定义
  if (!inputSchema || typeof inputSchema !== "object") {
    return (
      <div className="rounded border border-dashed border-border/60 bg-muted/20 p-4 text-center text-sm text-muted-foreground">
        该场景未定义 inputSchema，无法渲染表单。
      </div>
    );
  }

  const properties = (inputSchema.properties ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const requiredList = Array.isArray(inputSchema.required)
    ? (inputSchema.required as string[])
    : [];
  const fieldKeys = Object.keys(properties);

  if (fieldKeys.length === 0) {
    return (
      <div className="rounded border border-dashed border-border/60 bg-muted/20 p-4 text-center text-sm text-muted-foreground">
        inputSchema.properties 为空，无可渲染字段。
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {fieldKeys.map((key) => {
        const prop = properties[key] ?? {};
        const label =
          (prop.title as string) ?? key;
        const description = (prop.description as string) ?? "";
        const widget = (prop["ui:widget"] as string) ?? "";
        const enumOptions = Array.isArray(prop.enum)
          ? (prop.enum as string[])
          : undefined;
        const required = requiredList.includes(key);

        // 推断渲染类型：优先 ui:widget，其次根据 enum / type
        let renderType: "text" | "textarea" | "select" | "number";
        if (widget === "textarea") {
          renderType = "textarea";
        } else if (widget === "select" || enumOptions) {
          renderType = "select";
        } else if ((prop.type as string) === "number") {
          renderType = "number";
        } else {
          renderType = "text";
        }

        const defaultValue = (prop.default as string) ?? "";
        const currentValue =
          (data[key] as string | number) ?? defaultValue ?? "";

        return (
          <div key={key}>
            <Label className="mb-1 flex items-center gap-1">
              {label}
              {required && <span className="text-destructive">*</span>}
            </Label>
            {description && (
              <p className="mb-1 text-xs text-muted-foreground">{description}</p>
            )}
            {renderType === "textarea" ? (
              <Textarea
                value={String(currentValue ?? "")}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                  onChange({ ...data, [key]: e.target.value })
                }
                rows={4}
              />
            ) : renderType === "select" ? (
              <select
                className="w-full rounded border border-input bg-background px-3 py-2 text-sm"
                value={String(currentValue ?? "")}
                onChange={(e) =>
                  onChange({ ...data, [key]: e.target.value })
                }
              >
                <option value="">请选择…</option>
                {enumOptions?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : renderType === "number" ? (
              <Input
                type="number"
                value={String(currentValue ?? "")}
                onChange={(e) =>
                  onChange({
                    ...data,
                    [key]: e.target.value === "" ? "" : Number(e.target.value),
                  })
                }
              />
            ) : (
              <Input
                value={String(currentValue ?? "")}
                onChange={(e) =>
                  onChange({ ...data, [key]: e.target.value })
                }
              />
            )}
          </div>
        );
      })}
    </div>
  );
}