"use client";

/**
 * 内容工厂 · 概览（ORRIX §3.4.1）
 * KPI + 内容批次列表 + 「数据反哺」区（最新评估摘要 + 待审批 Proposal 卡片一键创建新任务）。
 * 四问：输入=参考视频/Persona/素材；AI 决策=脚本/抽卡；执行证据=回执；人工控制点=审批。
 */
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Clapperboard, Plus, FileText, Video, Sparkles } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { StatCard } from "@/components/common/stat-card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export default function FactoryOverviewClient() {
  const router = useRouter();

  const { data } = useQuery({
    queryKey: ["growth-factory-counts"],
    queryFn: async () => {
      const [scriptsRes, mastersRes] = await Promise.all([
        fetch("/api/growth/factory/scripts").then((r) => r.json()),
        fetch("/api/growth/factory/scripts").then((r) => r.json()),
      ]);
      return {
        scripts: scriptsRes?.data?.scripts?.length ?? 0,
        masters: 0,
      };
    },
  });

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageHeader
        title="内容工厂"
        description="可审计的 IP 内容工厂：反拆 → 脚本 → 声音 → 生成 → 抽卡 → 合成 → 封面 → 分发 → 监控"
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard title="脚本" value={data?.scripts ?? 0} icon={FileText} description="已生成脚本" />
        <StatCard title="成片" value={data?.masters ?? 0} icon={Video} description="已合成" />
        <StatCard title="待抽卡" value={0} icon={Clapperboard} description="抽卡室待办" />
        <StatCard title="已发布" value={0} icon={Plus} description="平台分发" />
      </div>

      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 py-12 text-center">
        <Clapperboard className="size-10 text-muted-foreground mb-3" />
        <h3 className="text-lg font-semibold">创建你的第一个内容任务</h3>
        <p className="mt-1 text-sm text-muted-foreground max-w-md">
          粘贴参考视频链接 + 授权声明 → AI 反拆结构 → 脚本审批 → 抽卡选片 → 30s 成片。
        </p>
        <Button className="mt-4" onClick={() => router.push("/growth/factory/new")}>
          <Plus className="size-4 mr-1" />
          新建内容任务
        </Button>
      </div>

      {/* 数据反哺区 */}
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="mb-2 flex items-center gap-2">
          <Sparkles className="size-4 text-brand" />
          <h3 className="text-sm font-semibold">数据反哺</h3>
        </div>
        <p className="text-sm text-muted-foreground">
          最新评估摘要与 AI 建议将在内容分发并采集 24h/72h/7d 数据后出现。
        </p>
        <div className="mt-2">
          <Badge variant="outline" className="text-[10px]">暂无待审批 Proposal</Badge>
        </div>
      </div>
    </div>
  );
}
