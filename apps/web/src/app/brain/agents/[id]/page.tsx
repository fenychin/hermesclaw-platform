"use client";

import { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { AgentDetailClient } from "@/components/brain/agents/AgentDetailClient";
import { apiClient } from "@/lib/api-client";
import type { Agent } from "@/types";
import { GovernanceEvidencePanel } from "@/components/governance/GovernanceEvidencePanel";

/**
 * P1-10 修复：移除直接 prisma 导入，改为通过 API 调用获取数据
 * 原代码直接使用 prisma 并硬编码 workspaceId，违反 AGENTS.md 治理规则
 */
export default function BrainAgentDetailPage() {
  const params = useParams<{ id: string }>();
  const slug = params.id;
  const [agent, setAgent] = useState<Agent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function loadAgent() {
      try {
        setLoading(true);
        const data = await apiClient.getAgent(slug);
        if (data) {
          // API 返回 { agent: {...evidence} } 结构，取 agent 字段
          const agentData = (data as Record<string, unknown>).agent ?? data;
          setAgent(agentData as unknown as Agent);
        } else {
          setError("智能体不存在");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "加载失败");
      } finally {
        setLoading(false);
      }
    }
    if (slug) loadAgent();
  }, [slug]);

  if (loading) {
    return (
      <div className="space-y-4 p-6">
        <div className="h-32 rounded-lg bg-muted animate-pulse" />
        <div className="h-32 rounded-lg bg-muted animate-pulse" />
        <div className="h-32 rounded-lg bg-muted animate-pulse" />
      </div>
    );
  }

  if (error || !agent) {
    return (
      <div className="flex items-center justify-center p-12 text-muted-foreground">
        {error || "智能体不存在"}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <GovernanceEvidencePanel agentId={slug} compact />
      <AgentDetailClient initialAgent={agent} />
    </div>
  );
}
