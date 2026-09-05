"use client";

/**
 * Scenario 证据页客户端（Stage 1 P1）
 *
 * 必显示（plan §10）：
 *   1. 当前输入：user 提交的受控字段
 *   2. AI 决策：displaySchema steps + 风险/自动化等级 + 审批点
 *   3. 执行证据：ExecutionEvent 流、ActionReceipt、ExecutionSummary
 *   4. 人工控制点：approvalStatus
 *
 * 关键状态字段：
 *   - automationLevel / riskLevel
 *   - approvalStatus（pending/approved/rejected/not_required）
 *   - event stream status
 *   - receipt completeness
 *   - audit trace id
 *   - budget status
 *   - scenario / pack version
 *
 * 数据流：
 *   - WorkflowRun 由 cron onboarding-consumer 异步派发（P0 模式）
 *   - 用户可在此查看 WorkflowRun 状态、事件流、ActionReceipt
 *   - 失败/重试提示清晰展示
 */

import Link from "next/link";
import { useEffect, useState } from "react";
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
import {
  Loader2,
  ArrowLeft,
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  Activity,
  Database,
  FileText,
  Lock,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { fetchWithWorkspace } from "@/lib/api-client";

interface WorkflowRun {
  runId: string;
  status: string;
  mode: string;
  startedAt: string;
  completedAt: string | null;
  errorSummary?: string;
  eventCount: number;
}

interface ScenarioStatus {
  scenarioRef: string;
  resolved: boolean;
  displayName: string | null;
  riskLevel: string | null;
  automationLevel: string | null;
  requiresApproval: boolean | null;
  errors: string[];
}

interface ExecutionEvent {
  eventId: string;
  taskId: string;
  workflowRunId: string;
  eventType: string;
  status: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

interface ExecutionSummary {
  summaryId: string;
  taskId: string;
  workflowRunId: string;
  finalStatus: string;
  startedAt: string;
  completedAt: string;
  eventCount: number;
  receiptHashes: string[];
  error?: string;
}

const riskLevelColors: Record<string, string> = {
  low: "bg-success/10 text-success",
  medium: "bg-warning/10 text-warning",
  high: "bg-warning/25 text-warning",
  critical: "bg-destructive/10 text-destructive",
};

export default function ScenarioEvidenceClient({
  bindingId,
  scenarioId,
}: {
  bindingId: string;
  scenarioId: string;
}) {
  const [workflowRunId, setWorkflowRunId] = useState<string | null>(null);

  // 获取 binding + workflowRun 信息
  const { data: bindings } = useQuery<{
    bindings: Array<{
      bindingId: string;
      campaignId: string;
      workspaceId: string;
      workspaceName: string;
      campaignName: string;
    }>;
  }>({
    queryKey: ["my-onboarding-bindings"],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/hermes/onboarding/my-bindings");
      if (!res.ok) throw new Error("加载失败");
      return res.json();
    },
  });

  const binding = bindings?.bindings.find((b) => b.bindingId === bindingId);

  // 获取 scenario resolution（automationLevel / riskLevel / requiresApproval）
  const { data: scenarioData } = useQuery<{
    scenarioStatuses: ScenarioStatus[];
  }>({
    queryKey: ["scenario-resolution-evidence", binding?.campaignId],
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

  const resolution = scenarioData?.scenarioStatuses.find(
    (s) => s.scenarioRef === scenarioId,
  );

  // 获取 campaign 详情以推导 budgetPolicyId
  const { data: campaignDetail } = useQuery<{
    campaigns: Array<{
      campaignId: string;
      budgetPolicyId: string;
    }>;
  }>({
    queryKey: ["invite-campaigns-for-budget", binding?.campaignId],
    queryFn: async () => {
      const res = await fetchWithWorkspace("/api/governance/invite-campaigns");
      if (!res.ok) throw new Error("加载 Campaign 失败");
      return res.json();
    },
    enabled: !!binding,
  });

  const budgetPolicyId = campaignDetail?.campaigns?.find(
    (c) => c.campaignId === binding?.campaignId,
  )?.budgetPolicyId;

  // 获取预算用量
  const { data: budgetUsage } = useQuery<{
    policy: {
      dailyTaskQuota: number;
      dailyRealLlmCallQuota: number;
      connectorCallQuota: number;
    };
    usage: {
      taskCount: number;
      realLlmCallCount: number;
      connectorCallCount: number;
    };
    remaining: {
      task: number;
      realLlmCall: number;
      connectorCall: number;
    };
    degraded: boolean;
  }>({
    queryKey: ["budget-usage", budgetPolicyId],
    queryFn: async () => {
      if (!budgetPolicyId) throw new Error("no policy");
      const res = await fetch(
        `/api/governance/budget-policies/${budgetPolicyId}/usage`,
      );
      if (!res.ok) throw new Error("加载预算失败");
      return res.json();
    },
    enabled: !!budgetPolicyId,
  });

  const { data: workflowRuns } = useQuery<{ runs: WorkflowRun[] }>({
    queryKey: ["workflow-runs-by-binding", bindingId],
    queryFn: async () => {
      const res = await fetchWithWorkspace(`/api/workflows?bindingId=${bindingId}`);
      if (!res.ok) return { runs: [] };
      return res.json();
    },
    enabled: !!bindingId,
    refetchInterval: 3000,
  });

  useEffect(() => {
    const run = workflowRuns?.runs?.[0];
    if (run?.runId) {
      setWorkflowRunId((prev) => prev ?? run.runId);
    }
  }, [workflowRuns]);

  const { data: eventsData } = useQuery<{ events: ExecutionEvent[] }>({
    queryKey: ["execution-events", workflowRunId],
    queryFn: async () => {
      if (!workflowRunId) throw new Error("no run");
      const res = await fetchWithWorkspace(`/api/workflow-runs/${workflowRunId}/events`);
      if (!res.ok) throw new Error("加载事件失败");
      return res.json();
    },
    enabled: !!workflowRunId,
    refetchInterval: 3000,
  });

  const { data: summaryData } = useQuery<{ summary: ExecutionSummary }>({
    queryKey: ["execution-summary", workflowRunId],
    queryFn: async () => {
      if (!workflowRunId) throw new Error("no run");
      const res = await fetchWithWorkspace(`/api/workflow-runs/${workflowRunId}/summary`);
      if (!res.ok) throw new Error("加载摘要失败");
      return res.json();
    },
    enabled: !!workflowRunId,
    refetchInterval: 3000,
  });

  if (!binding) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // 推导 approvalStatus：结合 requiresApproval 与 WorkflowRun 状态
  const latestRun = workflowRuns?.runs?.[0];
  const requiresApproval = resolution?.requiresApproval ?? false;
  let approvalStatusNode: React.ReactNode;
  if (!latestRun) {
    approvalStatusNode = (
      <span className="text-xs text-muted-foreground">未派发</span>
    );
  } else if (!requiresApproval) {
    approvalStatusNode = (
      <Badge variant="outline" className="gap-1">
        <CheckCircle2 className="size-3" />
        无需审批
      </Badge>
    );
  } else if (latestRun.status === "waiting") {
    approvalStatusNode = (
      <Badge variant="secondary" className="gap-1">
        <Clock className="size-3" />
        待审批
      </Badge>
    );
  } else if (latestRun.status === "completed") {
    approvalStatusNode = (
      <Badge variant="secondary" className="gap-1">
        <CheckCircle2 className="size-3" />
        已审批
      </Badge>
    );
  } else if (latestRun.status === "failed" || latestRun.status === "cancelled") {
    approvalStatusNode = (
      <Badge variant="destructive" className="gap-1">
        <XCircle className="size-3" />
        已拒绝
      </Badge>
    );
  } else {
    approvalStatusNode = (
      <span className="text-xs text-muted-foreground">—</span>
    );
  }

  // 推导 budgetStatus：从预算用量 API 获取
  let budgetStatusNode: React.ReactNode;
  if (!budgetPolicyId) {
    budgetStatusNode = (
      <span className="text-xs text-muted-foreground">未配置</span>
    );
  } else if (!budgetUsage) {
    budgetStatusNode = (
      <Loader2 className="size-3 animate-spin text-muted-foreground" />
    );
  } else {
    budgetStatusNode = (
      <Badge
        variant={budgetUsage.degraded ? "destructive" : "outline"}
        className="gap-1"
      >
        <Database className="size-3" />
        任务 {budgetUsage.remaining.task}/{budgetUsage.policy.dailyTaskQuota}
      </Badge>
    );
  }

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-6">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <Link
            href={`/invite-onboarding/${bindingId}`}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ArrowLeft className="size-3" />
            返回
          </Link>
          <h1 className="mt-2 text-2xl font-semibold">执行证据</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {scenarioId} · {binding.campaignName}（{binding.workspaceName}）
          </p>
        </div>
        <Button variant="outline" size="sm">
          <RefreshCw className="size-4" />
          刷新
        </Button>
      </div>

      {/* 关键状态卡片 */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatusCard
          icon={Activity}
          label="automationLevel"
          value={
            resolution?.automationLevel ? (
              <Badge variant="outline">{resolution.automationLevel}</Badge>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )
          }
        />
        <StatusCard
          icon={AlertTriangle}
          label="riskLevel"
          value={
            resolution?.riskLevel ? (
              <span
                className={`rounded px-2 py-0.5 text-xs ${riskLevelColors[resolution.riskLevel] ?? "bg-muted/60 text-muted-foreground"}`}
              >
                {resolution.riskLevel}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">—</span>
            )
          }
        />
        <StatusCard
          icon={Lock}
          label="approvalStatus"
          value={approvalStatusNode}
        />
        <StatusCard
          icon={Database}
          label="budgetStatus"
          value={budgetStatusNode}
        />
      </div>

      {/* WorkflowRun 状态 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">WorkflowRun 状态</CardTitle>
          <CardDescription>
            runId: <span className="font-mono">{workflowRunId ?? "未派发"}</span>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {workflowRuns?.runs?.[0] ? (
            <WorkflowRunSummary run={workflowRuns.runs[0]} />
          ) : (
            <div className="text-sm text-muted-foreground">
              <Loader2 className="mr-2 inline size-3 animate-spin" />
              等待派发（cron 周期约 30s）
            </div>
          )}
        </CardContent>
      </Card>

      {/* ExecutionEvent Timeline */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">ExecutionEvent Timeline</CardTitle>
          <CardDescription>
            OpenClaw dispatchTask 发射的标准事件流（run.started / connector.execute / run.completed）
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!workflowRunId ? (
            <div className="text-sm text-muted-foreground">
              WorkflowRun 未派发，暂无事件
            </div>
          ) : (eventsData?.events ?? []).length === 0 ? (
            <div className="text-sm text-muted-foreground">
              <Loader2 className="mr-2 inline size-3 animate-spin" />
              加载事件流…
            </div>
          ) : (
            <div className="space-y-1">
              {(eventsData?.events ?? []).map((e) => (
                <div
                  key={e.eventId}
                  className="flex items-start gap-2 rounded border border-border/40 bg-muted/30 p-2 text-xs"
                >
                  <div className="mt-0.5">
                    {e.status === "completed" ? (
                      <CheckCircle2 className="size-3 text-success" />
                    ) : e.status === "failed" ? (
                      <XCircle className="size-3 text-destructive" />
                    ) : (
                      <Clock className="size-3 text-info" />
                    )}
                  </div>
                  <div className="flex-1">
                    <div className="font-medium">
                      {e.eventType}{" "}
                      <span className="text-muted-foreground">
                        [{e.status}]
                      </span>
                    </div>
                    <div className="text-muted-foreground">
                      {new Date(e.timestamp).toLocaleTimeString("zh-CN")}{" "}
                      · taskId: {e.taskId}
                    </div>
                    {Object.keys(e.payload).length > 0 && (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                          payload
                        </summary>
                        <pre className="mt-1 overflow-x-auto rounded bg-background p-2 text-[10px]">
                          {JSON.stringify(e.payload, null, 2)}
                        </pre>
                      </details>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ExecutionSummary */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">ExecutionSummary</CardTitle>
          <CardDescription>
            最终状态 + Receipt Hashes（完整性证据）
          </CardDescription>
        </CardHeader>
        <CardContent>
          {summaryData?.summary ? (
            <SummaryView summary={summaryData.summary} />
          ) : (
            <div className="text-sm text-muted-foreground">暂无（待 WorkflowRun 完成）</div>
          )}
        </CardContent>
      </Card>

      {/* Audit Log 链接 */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">审计 Trace</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-sm text-muted-foreground">
            <FileText className="mr-1 inline size-3" />
            完整 AuditLog 见审计中心
            <a
              href={`/workspace/settings/audit/receipts`}
              target="_blank"
              className={buttonVariants({ variant: "outline", size: "sm", className: "ml-3" })}
            >
              <ExternalLink className="size-3" />
              打开
            </a>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function StatusCard({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ElementType;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="pt-4">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon className="size-3.5" />
          <span>{label}</span>
        </div>
        <div className="mt-2">{value}</div>
      </CardContent>
    </Card>
  );
}

function WorkflowRunSummary({ run }: { run: WorkflowRun }) {
  const statusIcon =
    run.status === "completed" ? (
      <CheckCircle2 className="size-4 text-success" />
    ) : run.status === "failed" ? (
      <XCircle className="size-4 text-destructive" />
    ) : (
      <Clock className="size-4 text-info" />
    );

  return (
    <div>
      <div className="flex items-center gap-2">
        {statusIcon}
        <span className="font-medium">{run.status}</span>
        <Badge variant="outline">{run.mode}</Badge>
      </div>
      <div className="mt-2 text-xs text-muted-foreground">
        开始：{new Date(run.startedAt).toLocaleString("zh-CN")}
        {run.completedAt && (
          <span className="ml-2">
            完成：{new Date(run.completedAt).toLocaleString("zh-CN")}
          </span>
        )}
      </div>
      {run.errorSummary && (
        <div className="mt-2 rounded border border-destructive/20 bg-destructive/5 p-2 text-xs text-destructive">
          {run.errorSummary}
        </div>
      )}
    </div>
  );
}

function SummaryView({ summary }: { summary: ExecutionSummary }) {
  return (
    <div className="space-y-2 text-sm">
      <div className="flex items-center gap-2">
        {summary.finalStatus === "completed" ? (
          <CheckCircle2 className="size-4 text-success" />
        ) : (
          <XCircle className="size-4 text-destructive" />
        )}
        <span>最终状态：{summary.finalStatus}</span>
      </div>
      <div className="text-xs text-muted-foreground">
        事件数：{summary.eventCount} · receiptHashes:{" "}
        {summary.receiptHashes.length}
      </div>
      {summary.receiptHashes.length > 0 && (
        <div className="font-mono text-xs">
          {summary.receiptHashes.map((h, i) => (
            <div key={i}>· {h}</div>
          ))}
        </div>
      )}
      {summary.error && (
        <div className="rounded border border-destructive/20 bg-destructive/5 p-2 text-xs text-destructive">
          {summary.error}
        </div>
      )}
    </div>
  );
}