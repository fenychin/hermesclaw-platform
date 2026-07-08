"use client";

import { useSession } from "next-auth/react";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { AgentsRulesView } from "@/app/(workspace)/settings/_components/agents-rules-view";
import { EmptyState } from "@/components/common/empty-state";
import { ShieldAlert } from "lucide-react";
import type { WorkspaceRole } from "@/lib/workspace-roles";

/**
 * AGENTS 规则页面（OWNER 专属）
 *
 * 路由：/settings/agents
 * 权限：仅 Workspace OWNER 可访问；其他角色展示空状态
 */
export default function AgentsRulesPage() {
  const { data: session } = useSession();
  const { members } = useWorkspaceData();

  const currentRole: WorkspaceRole | undefined = members.find(
    (m) => m.email === session?.user?.email,
  )?.role as WorkspaceRole | undefined;

  const isOwner = currentRole === "OWNER";

  if (!isOwner) {
    return (
      <div className="flex h-full items-center justify-center py-20">
        <EmptyState
          icon={ShieldAlert}
          title="访问受限"
          description="AGENTS 规则仅 Workspace OWNER 可查看。"
        />
      </div>
    );
  }

  return <AgentsRulesView />;
}
