"use client";

/**
 * 内容工厂配置（ORRIX §3.2）——Persona / RenderProfile / 分发渠道
 */
import { PageHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";

export default function SettingsClient() {
  return (
    <div className="flex flex-col gap-6 p-6">
      <PageHeader title="内容工厂配置" description="Persona / RenderProfile / 分发渠道" />
      <div className="space-y-3 text-sm">
        <div className="rounded-lg border border-border p-3">
          <div className="font-medium">RenderProfile（视频模型路由）</div>
          <p className="text-xs text-muted-foreground">全配置化：provider/model/tier/endpoint/fallbackChain/maxCostPerRun，禁止硬编码模型。</p>
          <Badge variant="outline" className="mt-2 text-[10px]">Seedance 2.5（BytePlus 官方通道）</Badge>
        </div>
        <div className="rounded-lg border border-border p-3">
          <div className="font-medium">分发渠道</div>
          <p className="text-xs text-muted-foreground">默认 DRAFT_ONLY；SEMI_AUTO 需 approve-publish 审批。</p>
        </div>
      </div>
    </div>
  );
}
