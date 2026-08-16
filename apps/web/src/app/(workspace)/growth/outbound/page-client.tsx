"use client";

/**
 * 获客工作台 · 概览（ORRIX §3.3.1）
 * 四问：输入=已批准数据源/ICP；AI 决策=可解释评分；执行证据=回执/审计；人工控制点=审批。
 */
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Rocket, Plus, Users, FileText, Inbox, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { StatCard } from "@/components/common/stat-card";
import { Button } from "@/components/ui/button";

function useCounts() {
  return useQuery({
    queryKey: ["growth-outbound-counts"],
    queryFn: async () => {
      const [icpRes, prospectRes, draftRes] = await Promise.all([
        fetch("/api/growth/icp").then((r) => r.json()),
        fetch("/api/growth/outbound/prospects").then((r) => r.json()),
        fetch("/api/growth/outbound/drafts").then((r) => r.json()),
      ]);
      return {
        icp: icpRes?.data?.profiles?.length ?? 0,
        prospects: prospectRes?.data?.prospects?.length ?? 0,
        drafts: draftRes?.data?.drafts?.length ?? 0,
      };
    },
  });
}

export default function OutboundOverviewClient() {
  const { data } = useCounts();
  const router = useRouter();

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageHeader
        title="获客工作台"
        description="可治理的 AI 获客引擎：合规线索导入 → 可解释评分 → 证据锚定草稿 → 人工审批 → 测试邮件"
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard title="ICP 画像" value={data?.icp ?? 0} icon={ShieldCheck} description="理想客户画像配置" />
        <StatCard title="线索" value={data?.prospects ?? 0} icon={Users} description="已导入并去重" />
        <StatCard title="外展草稿" value={data?.drafts ?? 0} icon={FileText} description="证据锚定草稿" />
        <StatCard title="待审批" value={0} icon={Inbox} description="审批中心待办" />
      </div>

      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 py-16 text-center">
        <Rocket className="size-10 text-muted-foreground mb-3" />
        <h3 className="text-lg font-semibold">创建你的第一个合规获客任务</h3>
        <p className="mt-1 text-sm text-muted-foreground max-w-md">
          从已批准数据源导入线索，AI 评分带证据，人工审批后才发送测试邮件。前端永不直连连接器。
        </p>
        <Button className="mt-4" onClick={() => router.push("/growth/outbound/new")}>
          <Plus className="size-4 mr-1" />
          新建获客任务
        </Button>
      </div>
    </div>
  );
}
