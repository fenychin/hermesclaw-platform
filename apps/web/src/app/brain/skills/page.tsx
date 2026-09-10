"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, RefreshCw, Loader2, ListChecks } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { SkillsCatalog } from "@/components/pages/brain/skills-catalog";
import { CreateSkillModal } from "@/components/brain/skills/CreateSkillModal";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useSkillStore } from "@/stores/skill-store";
import { apiClient } from "@/lib/api-client";

/** 沙盒探测缓存中的技能条目（Runtime skills list --json 映射，见 runtime-heartbeat-emitter） */
interface SandboxSkill {
  name: string;
  bundled: boolean;
  disabled: boolean;
}

interface SandboxSkillsView {
  skills: SandboxSkill[] | null;
  cliCached: boolean;
  cliLatencyMs: number | null;
  error: string | null;
}

/** 轮询参数：全量同步实测约 7 分钟（54 技能 × ~15s ÷ 并发 2），上限留足余量 */
const SYNC_POLL_INTERVAL_MS = 12_000;
const SYNC_POLL_TIMEOUT_MS = 15 * 60_000;

type SyncResultPayload = {
  total?: number;
  created?: number;
  updated?: number;
  deactivated?: number;
  conflict?: number;
  skipped?: number;
  failures?: Array<{ name: string; error: string }>;
};

function resultToast(payload: SyncResultPayload, prefix: string): string {
  const parts = [`新增 ${payload.created ?? 0}`, `更新 ${payload.updated ?? 0}`];
  if ((payload.deactivated ?? 0) > 0) parts.push(`下线 ${payload.deactivated}`);
  if ((payload.conflict ?? 0) > 0) parts.push(`冲突跳过 ${payload.conflict}`);
  if ((payload.skipped ?? 0) > 0) parts.push(`停用跳过 ${payload.skipped}`);
  if ((payload.failures?.length ?? 0) > 0) parts.push(`失败 ${payload.failures?.length}`);
  return `${prefix}（扫描 ${payload.total ?? 0}）：${parts.join(" · ")}`;
}

/**
 * 智慧大脑 → 技能库页
 *
 * v3.45.x：取消「文件树 / 目录与绑定」双视图切换，统一为卡片视图（SkillsCatalog）。
 * - 技能详情在卡片内点击技能名弹出 Modal（上=基本介绍，下=SKILL.md 文档）。
 * - 输入/输出规格、编辑/删除、配置校验等管理能力收敛进详情弹窗的"管理"区。
 *
 * 2026-09-10：同步改为后台任务模式。旧「双击 5 秒内确认」交互因回弹窗口过短
 * 实际无法完成（服务端日志证实 includeBundled 请求从未发出），改用 AlertDialog
 * 显式确认 + 轮询进度；页面刷新时若任务仍在执行则自动恢复轮询。
 */
export default function SkillsPage() {
  const loadSkills = useSkillStore((s) => s.loadSkills);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sandbox, setSandbox] = useState<SandboxSkillsView | null>(null);
  const [confirmBundledOpen, setConfirmBundledOpen] = useState(false);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startPolling = useCallback(() => {
    stopPolling();
    setSyncing(true);
    const startedAt = Date.now();
    pollTimerRef.current = setInterval(async () => {
      if (Date.now() - startedAt > SYNC_POLL_TIMEOUT_MS) {
        stopPolling();
        setSyncing(false);
        toast.error("同步耗时过长，已停止等待；任务仍在后台执行，稍后刷新页面查看");
        return;
      }
      try {
        const st = await apiClient.getSkillsSyncStatus();
        if (!st.running) {
          stopPolling();
          setSyncing(false);
          if (st.lastError) {
            toast.error(`同步失败：${st.lastError}`);
          } else if (st.lastResult) {
            toast.success(resultToast(st.lastResult, "同步完成"));
          }
          loadSkills();
        }
      } catch {
        // 单次轮询失败忽略，下轮再试
      }
    }, SYNC_POLL_INTERVAL_MS);
  }, [loadSkills, stopPolling]);

  useEffect(() => {
    loadSkills();
  }, [loadSkills]);

  // 沙盒技能全景：复用 CLI 探测缓存（与同步服务共用同一份 skills list 数据源），零额外探测开销
  useEffect(() => {
    let cancelled = false;
    apiClient
      .getSandboxStatus()
      .then((status) => {
        if (cancelled) return;
        setSandbox({
          skills: status.openclaw.skills,
          cliCached: status.openclaw.cliCached,
          cliLatencyMs: status.openclaw.cliLatencyMs,
          error: status.openclaw.skills
            ? null
            : (status.openclaw.error ?? "沙盒技能清单不可用"),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setSandbox({
          skills: null,
          cliCached: false,
          cliLatencyMs: null,
          error: err instanceof Error ? err.message : "沙盒状态探测失败",
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 页面加载时检查是否有进行中的后台同步（刷新页面不丢进度）
  useEffect(() => {
    let cancelled = false;
    apiClient
      .getSkillsSyncStatus()
      .then((st) => {
        if (cancelled || !st.running) return;
        toast.info(
          st.includeBundled
            ? "全量同步正在后台执行，完成后自动刷新（约数分钟）"
            : "同步正在后台执行，完成后自动刷新"
        );
        startPolling();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [startPolling]);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  // v3.45.x：从 Edge Runtime（clawhub 技能目录）同步技能到 Skill 表
  //   默认只导入用户技能；内置技能（bundled）按 clawhub-sync.ts 设计要点 6 跳过，
  //   全量导入由「含内置同步」经 AlertDialog 显式确认后传 includeBundled
  const handleSync = async (options: { includeBundled?: boolean } = {}) => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await apiClient.syncSkills(options);
      if (r.accepted) {
        // 受理即返：服务端后台执行，轮询进度直至完成
        toast.info(
          options.includeBundled
            ? "全量同步已在后台启动（约 5-10 分钟），完成后自动刷新"
            : "同步已在后台启动，完成后自动刷新"
        );
        startPolling();
      } else {
        // 防御分支：服务端直接返回结果（未开启后台模式时）
        setSyncing(false);
        toast.success(resultToast(r, "同步完成"));
        loadSkills();
      }
    } catch (err) {
      setSyncing(false);
      toast.error(err instanceof Error ? err.message : "同步技能失败");
    }
  };

  const sandboxSkills = sandbox?.skills ?? null;
  const total = sandboxSkills?.length ?? 0;
  const bundledSkills = sandboxSkills?.filter((s) => s.bundled) ?? [];
  const userSkills = sandboxSkills?.filter((s) => !s.bundled && !s.disabled) ?? [];

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="技能库"
          description="行业 / 岗位 / 自定义技能，版本化、可测试、可绑定至智能体"
          actions={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleSync()}
                disabled={syncing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-4 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
                title="从 ORRIX Edge Runtime 同步用户技能目录到技能库"
              >
                {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                {syncing ? "同步中…" : "从 Runtime 同步"}
              </button>
              {bundledSkills.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirmBundledOpen(true)}
                  disabled={syncing}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-4 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
                  title="将系统内置技能一并导入（全量，幂等，后台执行）"
                >
                  <ListChecks className="size-3.5" />
                  含内置同步（{bundledSkills.length}）
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-medium text-brand-foreground transition-colors hover:bg-brand/90"
                title="新建技能"
              >
                <Plus className="size-3.5" />
                创建技能
              </button>
            </div>
          }
        />

        {sandbox && (
          <div className="rounded-lg border border-border bg-card px-4 py-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap text-xs">
              <ListChecks className="size-4 text-primary" />
              <span className="text-sm font-semibold">沙盒技能全景</span>
              {sandbox.error ? (
                <span className="text-warning">{sandbox.error}</span>
              ) : (
                <span className="text-muted-foreground">
                  共 {total} 个 · 内置 {bundledSkills.length} 个 · 用户可同步 {userSkills.length} 个
                </span>
              )}
              {!sandbox.error && sandbox.cliLatencyMs !== null && (
                <span className="text-[10px] px-2 py-0.5 rounded-full border border-border bg-muted text-muted-foreground">
                  CLI 探测 {sandbox.cliLatencyMs}ms{sandbox.cliCached ? "（缓存命中）" : ""}
                </span>
              )}
            </div>
            {!sandbox.error && sandboxSkills && sandboxSkills.length > 0 && (
              <details open>
                <summary className="text-[11px] text-brand cursor-pointer select-none hover:underline">
                  查看全部 {total} 个技能名单
                </summary>
                <div className="mt-2 flex flex-wrap gap-1.5 max-h-48 overflow-y-auto pr-1">
                  {sandboxSkills.map((s) => (
                    <span
                      key={s.name}
                      title={
                        s.disabled
                          ? `${s.name}（已停用）`
                          : s.bundled
                            ? `${s.name}（系统内置技能，默认不导入）`
                            : `${s.name}（用户技能，同步可导入）`
                      }
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] ${
                        s.disabled
                          ? "border-border bg-muted text-muted-foreground/60 line-through"
                          : s.bundled
                            ? "border-border bg-muted text-muted-foreground"
                            : "border-brand/30 bg-brand/10 text-brand"
                      }`}
                    >
                      {s.name}
                    </span>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  高亮 = 用户技能（同步可导入）· 灰色 = 系统内置技能（自带能力，如 1password、apple-notes，
                  多数依赖缺失或仅限特定系统，默认不导入）· 删除线 = 已停用。
                  「从 Runtime 同步」只导入用户技能，全量导入请用「含内置同步」。
                </p>
              </details>
            )}
          </div>
        )}

        <SkillsCatalog />
      </div>

      <CreateSkillModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreated={() => {
          loadSkills();
        }}
      />

      <AlertDialog open={confirmBundledOpen} onOpenChange={setConfirmBundledOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>导入全部 {bundledSkills.length} 个内置技能？</AlertDialogTitle>
            <AlertDialogDescription>
              内置技能为运行时自带能力，多数依赖缺失或仅限特定系统，导入后出现在「内置」分类。
              全量同步为后台执行（约 5-10 分钟），期间可离开页面，完成后自动刷新列表。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => handleSync({ includeBundled: true })}>
              确认导入
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageTransition>
  );
}
