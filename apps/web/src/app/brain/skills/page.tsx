"use client";

import { useEffect, useState } from "react";
import { Plus, RefreshCw, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { SkillsCatalog } from "@/components/pages/brain/skills-catalog";
import { CreateSkillModal } from "@/components/brain/skills/CreateSkillModal";
import { useSkillStore } from "@/stores/skill-store";
import { apiClient } from "@/lib/api-client";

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

  useEffect(() => {
    loadSkills();
  }, [loadSkills]);

  // v3.45.x：从 OpenClaw Runtime（clawhub 技能目录）同步技能到 Skill 表
  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await apiClient.syncSkills();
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
                onClick={handleSync}
                disabled={syncing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card px-4 py-1.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
                title="从 OpenClaw Runtime 同步 clawhub 技能到技能库"
              >
                {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                {syncing ? "同步中…" : "从 Runtime 同步"}
              </button>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-medium text-white shadow-sm transition-colors hover:bg-brand/90"
                title="新建技能"
              >
                <Plus className="size-3.5" />
                创建技能
              </button>
            </div>
          }
        />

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