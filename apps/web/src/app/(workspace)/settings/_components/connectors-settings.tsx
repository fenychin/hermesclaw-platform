"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Mail,
  MessageSquare,
  Database,
  LayoutGrid,
  FileSpreadsheet,
  ShoppingCart,
  Globe,
  RefreshCw,
  Activity,
  Loader2,
  Plug,
  ArrowRight,
  Plus,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiClient, fetchWithWorkspace } from "@/lib/api-client";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import type { Connector } from "@/types";
import {
  buildBrainConnectorsPath,
  buildConnectorCredentialDeepLink,
  buildCreateDeepLinkPath,
} from "@/lib/connector-deep-link";

/** P1-2：健康检查结果（GET /api/connectors/[id]/health 返回结构） */
interface HealthResult {
  status: "healthy" | "degraded" | "unreachable" | "unconfigured";
  latency: number | null;
  errorMessage: string | null;
  testedAt: string;
}

// 对应分类的 Lucide 图标
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  email: Mail,
  im: MessageSquare,
  crm: Database,
  erp: LayoutGrid,
  sheets: FileSpreadsheet,
  office: FileSpreadsheet,
  custom: Globe,
  alibaba: ShoppingCart,
};

// 格式化 lastSync
function formatLastSync(iso: string | null | undefined): string {
  if (!iso) return "从未同步";
  const d = new Date(iso);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return "刚刚";
  if (diffMins < 60) return `${diffMins}分钟前`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}小时前`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function ConnectorsSettings() {
  const router = useRouter();
  const {
    data: connectors = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["connectors"],
    queryFn: async () => {
      const res = await apiClient.getConnectors();
      return (res.connectors || []) as Connector[];
    },
    staleTime: 10_000,
  });

  // P1-2：健康检查状态（per-connector）
  const [healthChecking, setHealthChecking] = useState<string | null>(null);
  const [healthResults, setHealthResults] = useState<Record<string, HealthResult>>({});

  const updateMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      return apiClient.updateConnector(id, { status });
    },
    onSuccess: (_, variables) => {
      refetch();
      toast.success(
        variables.status === "connected" ? "连接器已启用" : "已断开连接"
      );
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "连接操作失败");
    },
  });

  const toggleConnection = (id: string, currentlyConnected: boolean) => {
    const nextStatus = currentlyConnected ? "available" : "connected";
    updateMutation.mutate({ id, status: nextStatus });
  };

  const handleSync = async (id: string) => {
    try {
      // 触发同步（也是 PATCH connected 状态来刷新 lastSync）
      await apiClient.updateConnector(id, { status: "connected" });
      refetch();
      toast.success("同步成功");
    } catch {
      toast.error("同步失败");
    }
  };

  /** P1-2：健康检查（GET /api/connectors/[id]/health，VIEWER 权限只读） */
  const handleHealthCheck = async (id: string) => {
    setHealthChecking(id);
    try {
      const res = await fetchWithWorkspace(`/api/connectors/${encodeURIComponent(id)}/health`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error ?? body.error?.message ?? `HTTP ${res.status}`);
      }
      const result: HealthResult = {
        status: body.status,
        latency: body.latency,
        errorMessage: body.errorMessage,
        testedAt: body.testedAt,
      };
      setHealthResults((prev) => ({ ...prev, [id]: result }));
      const statusLabel: Record<HealthResult["status"], string> = {
        healthy: "健康",
        degraded: "降级",
        unreachable: "不可达",
        unconfigured: "未配置",
      };
      toast.success(`健康检查完成：${statusLabel[result.status]}${result.latency ? ` (${result.latency}ms)` : ""}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "健康检查失败");
    } finally {
      setHealthChecking(null);
    }
  };

  if (isLoading) {
    return (
      <div className="max-w-4xl pb-10">
        <div className="mb-6">
          <h2 className="text-lg font-semibold text-foreground">连接器授权</h2>
          <p className="text-sm text-muted-foreground mt-1">
            正在加载连接器配置…
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[...Array(6)].map((_, i) => (
            <div
              key={i}
              className="bg-card rounded-2xl border border-border p-5 flex flex-col justify-between min-h-[140px] animate-pulse"
            >
              <div className="flex gap-3">
                <Skeleton className="size-10 rounded-lg" />
                <div className="space-y-2 flex-1">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-48" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="max-w-4xl pb-10 text-center py-20">
        <p className="text-sm text-danger">加载连接器配置失败</p>
        <button
          onClick={() => refetch()}
          className="mt-4 bg-primary text-primary-foreground rounded-lg px-4 py-2 text-xs font-medium"
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-4xl pb-10">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">连接器授权</h2>
          <p className="text-sm text-muted-foreground mt-1">
            管理第三方平台与工具的授权连接，赋予系统更多能力
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-3">
          <button
            type="button"
            onClick={() => router.push(buildBrainConnectorsPath())}
            className="text-muted-foreground hover:text-foreground text-xs font-medium transition-colors inline-flex items-center gap-1"
            title="新建连接器、配置凭据与完整治理均在智慧大脑"
          >
            智慧大脑完整配置
            <ArrowRight className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => router.push(buildCreateDeepLinkPath())}
            className="bg-primary text-primary-foreground rounded-lg px-3 py-1.5 text-xs font-medium hover:bg-primary/90 transition-colors inline-flex items-center gap-1.5"
          >
            <Plus className="size-3.5" />
            添加连接器
          </button>
        </div>
      </div>

      {connectors.length === 0 ? (
        /* P1-2 修复：补充 empty 状态（审查报告中断点 #4） */
        <div className="border border-dashed border-border rounded-2xl p-12 text-center bg-card/10">
          <Plug className="size-10 text-muted-foreground opacity-50 mb-3 mx-auto" />
          <h3 className="text-sm font-semibold">暂无已配置的连接器</h3>
          <p className="text-xs text-muted-foreground mt-1">
            当前工作区未注册任何连接器。创建连接器后可在此管理授权与健康状态。
          </p>
          <button
            type="button"
            onClick={() => router.push(buildCreateDeepLinkPath())}
            className="bg-primary text-primary-foreground mt-4 rounded-lg px-4 py-2 text-xs font-medium hover:bg-primary/90 transition-colors inline-flex items-center gap-1.5"
          >
            <Plus className="size-3.5" />
            前往添加连接器
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {connectors.map((c) => {
            const isConnected = c.status === "connected";
            const Icon = CATEGORY_ICONS[c.category] || CATEGORY_ICONS[c.id] || Globe;
            const isPending = updateMutation.isPending && updateMutation.variables?.id === c.id;
            const isHealthChecking = healthChecking === c.id;
            const health = healthResults[c.id];

            return (
              <div
                key={c.id}
                className="bg-card rounded-2xl border border-border p-5 flex flex-col justify-between min-h-[140px]"
              >
                <div className="flex items-start justify-between">
                  <div className="flex gap-3">
                    <div className="shrink-0 bg-accent size-10 rounded-lg flex items-center justify-center relative">
                      <Icon className="size-[18px] text-foreground" />
                      {c.iconEmoji && (
                        <span className="absolute -bottom-1 -right-1 text-xs select-none">
                          {c.iconEmoji}
                        </span>
                      )}
                    </div>
                    <div>
                      <h3 className="text-foreground font-medium text-sm">
                        {c.name}
                      </h3>
                      <p className="text-muted-foreground text-xs mt-1 leading-relaxed line-clamp-2 pr-2">
                        {c.description}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 ml-2 flex flex-col items-end gap-2">
                    {isConnected ? (
                      <>
                        <div className="flex items-center gap-1.5">
                          <span className="size-2 rounded-full bg-success"></span>
                          <span className="text-success text-xs font-medium">
                            已连接
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => toggleConnection(c.id, true)}
                          className="text-xs text-muted-foreground hover:bg-accent hover:text-foreground px-2 py-1 rounded-lg transition-colors disabled:opacity-50"
                        >
                          断开
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() => toggleConnection(c.id, false)}
                        className="bg-primary text-primary-foreground rounded-lg px-3 py-1.5 text-xs font-medium hover:bg-primary/90 transition-colors disabled:opacity-50"
                      >
                        {isPending ? "连接中…" : "连接"}
                      </button>
                    )}
                  </div>
                </div>

                {isConnected && (
                  <div className="mt-4 pt-3 border-t border-border flex items-center justify-between gap-2">
                    <span className="text-hint text-xs">
                      最后同步时间：{formatLastSync(c.lastSync)}
                    </span>
                    <div className="flex items-center gap-2">
                      {/* P1-2：健康检查按钮（GET /api/connectors/[id]/health） */}
                      <button
                        type="button"
                        onClick={() => handleHealthCheck(c.id)}
                        disabled={isHealthChecking}
                        title="健康检查（检测连通性与延迟）"
                        className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                      >
                        {isHealthChecking ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Activity className="size-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSync(c.id)}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <RefreshCw className="size-4" />
                      </button>
                    </div>
                  </div>
                )}

                {/* P1-2：健康检查结果展示 */}
                {health && (
                  <div className="mt-2 text-[11px] flex items-center gap-2">
                    <span className="text-muted-foreground">健康检查:</span>
                    <span
                      className={
                        health.status === "healthy"
                          ? "text-success font-medium"
                          : health.status === "degraded"
                            ? "text-warning font-medium"
                            : "text-danger font-medium"
                      }
                    >
                      {health.status === "healthy" ? "健康" : health.status === "degraded" ? "降级" : health.status === "unreachable" ? "不可达" : "未配置"}
                      {health.latency != null && ` · ${health.latency}ms`}
                    </span>
                    {health.errorMessage && (
                      <span className="text-danger/70 truncate" title={health.errorMessage}>
                        {health.errorMessage}
                      </span>
                    )}
                    {health.status === "unconfigured" && (
                      <button
                        type="button"
                        onClick={() => router.push(buildConnectorCredentialDeepLink(c.id))}
                        className="text-brand hover:underline shrink-0 font-medium"
                      >
                        去配置凭据
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* P1-2：治理路由消费方说明 */}
      <div className="text-[10px] text-muted-foreground/60 italic pt-4 border-t border-border/30 mt-6">
        数据源：GET /api/connectors · PATCH /api/connectors/[id] · GET /api/connectors/[id]/health。
        授权（authorize）、租约（leases）、执行（execute）、回执（receipts）等治理路由在工作流执行与 wizard-create 流程中自动消费，含 traceId / approvalSnapshotId / policySnapshotVersion 治理字段。
      </div>
    </div>
  );
}
