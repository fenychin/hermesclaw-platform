"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { SkillsCatalog } from "@/components/pages/brain/skills-catalog";
import { CreateSkillModal } from "@/components/brain/skills/CreateSkillModal";
import { useSkillStore } from "@/stores/skill-store";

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

  useEffect(() => {
    loadSkills();
  }, [loadSkills]);

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="技能库"
          description="行业 / 岗位 / 自定义技能，版本化、可测试、可绑定至智能体"
          actions={
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-medium text-white shadow-sm transition-colors hover:bg-brand/90"
              title="新建技能"
            >
              <Plus className="size-3.5" />
              创建技能
            </button>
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