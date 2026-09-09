"use client";

import { useEffect, useRef, useState } from "react";
import { Plus, RefreshCw, Loader2, ListChecks } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { SkillsCatalog } from "@/components/pages/brain/skills-catalog";
import { CreateSkillModal } from "@/components/brain/skills/CreateSkillModal";
import { useSkillStore } from "@/stores/skill-store";
import { apiClient } from "@/lib/api-client";

/** 沙盒探测缓存中的技能条目（openclaw skills list --json 映射，见 runtime-heartbeat-emitter） */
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

/**
 * 智慧大脑 → 技能库页
 *
 * v3.45.x：取消「文件树 / 目录与绑定」双视图切换，统一为卡片视图（SkillsCatalog）。
 * - 技能详情在卡片内点击技能名弹出 Modal（上=基本介绍，下=SKILL.md 文档）。
 * - 输入/输出规格、编辑/删除、配置校验等管理能力收敛进详情弹窗的"管理"区。
 */
export default function SkillsPage() {
  const loadSkills = useSkillStore((s) => s.loadSkills);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sandbox, setSandbox] = useState<SandboxSkillsView | null>(null);
  const [bundledArmed, setBundledArmed] = useState(false);
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  useEffect(() => {
    return () => {
      if (armTimerRef.current) clearTimeout(armTimerRef.current);
    };
  }, []);

  // v3.45.x：从 OpenClaw Runtime（clawhub 技能目录）同步技能到 Skill 表
  //   默认只导入用户技能；内置技能（bundled）按 clawhub-sync.ts 设计要点 6 跳过，
  //   全量导入由「含内置同步」显式传 includeBundled（二次确认防误触）
  const handleSync = async (options: { includeBundled?: boolean } = {}) => {
    if (syncing) return;
    setSyncing(true);
    setBundledArmed(false);
    try {
      const r = await apiClient.syncSkills(options);
      const parts = [`新增 ${r.created}`, `更新 ${r.updated}`];
      if (r.deactivated > 0) parts.push(`下线 ${r.deactivated}`);
      if (r.conflict > 0) parts.push(`冲突跳过 ${r.conflict}`);
      if (r.skipped > 0) parts.push(`停用跳过 ${r.skipped}`);
      if (r.failures.length > 0) parts.push(`失败 ${r.failures.length}`);
      toast.success(`同步完成（扫描 ${r.total}）：${parts.join(" · ")}`);
      loadSkills();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "同步技能失败");
    } finally {
      setSyncing(false);
    }
  };

  const armBundledSync = () => {
    if (syncing) return;
    if (armTimerRef.current) clearTimeout(armTimerRef.current);
    setBundledArmed(true);
    armTimerRef.current = setTimeout(() => setBundledArmed(false), 5000);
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
                  onClick={() => (bundledArmed ? handleSync({ includeBundled: true }) : armBundledSync())}
                  disabled={syncing}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-4 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                    bundledArmed
                      ? "border-warning bg-warning/10 text-warning"
                      : "border-border bg-card text-muted-foreground hover:bg-accent"
                  }`}
                  title={bundledArmed ? "再次点击确认，将内置技能一并导入技能库" : "将 OpenClaw 内置技能一并导入（全量，幂等）"}
                >
                  <ListChecks className="size-3.5" />
                  {bundledArmed ? `确认导入内置 ${bundledSkills.length} 个？` : `含内置同步（${bundledSkills.length}）`}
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
              <details>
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
                            ? `${s.name}（OpenClaw 内置技能，默认不导入）`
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
                  高亮 = 用户技能（同步可导入）· 灰色 = OpenClaw 内置技能（自带能力，如 1password、apple-notes，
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
    </PageTransition>
  );
}
