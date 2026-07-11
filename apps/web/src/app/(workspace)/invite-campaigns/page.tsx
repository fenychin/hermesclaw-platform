import InviteCampaignsClient from "./page-client";

/**
 * 受控邀约 Campaign 列表页（Stage 1 P1）
 *
 * 显示所有 InviteCampaign 列表，按状态筛选，含 scenario 解析状态、邮件
 * 投递指标、Onboarding 进度等汇总。
 *
 * 鉴权：VIEWER+（仅查看）
 */
export default function InviteCampaignsPage() {
  return <InviteCampaignsClient />;
}