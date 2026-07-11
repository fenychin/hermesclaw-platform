import CampaignDetailClient from "./page-client";

/**
 * Campaign Detail 页面（Stage 1 P1）
 *
 * 受控邀约测试 Campaign 详情：
 *   - 顶部：状态、BudgetPolicy、过期时间
 *   - Scenario 面板：ScenarioPack 解析状态、workflow/skill/agent 依赖
 *   - 邮件投递面板：PENDING/COMPLETED/FAILED/CANCELLED 状态 + receipt
 *   - Onboarding 进度：绑定 → WorkflowRun 状态
 *   - 审计 Trace：完整 AuditLog timeline
 *
 * 鉴权：VIEWER+
 */
export default async function CampaignDetailPage({
  params,
}: {
  params: Promise<{ campaignId: string }>;
}) {
  const { campaignId } = await params;
  return <CampaignDetailClient campaignId={campaignId} />;
}