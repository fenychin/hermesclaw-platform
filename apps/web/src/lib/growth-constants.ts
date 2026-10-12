/**
 * Growth 内容工厂客户端共享常量
 *
 * 一键复刻交接（阶段 2.4）：爆款参考库（/growth/library）卡片 → 内容工厂（/growth）
 * 经 sessionStorage 交接预填数据（参考链接 + 对标信息），工厂页消费后即清除。
 * 注意：授权声明（licenseNote）不随交接自动填充——无授权禁止反拆属合规红线。
 */
export const REPLICA_PREFILL_KEY = "hermes-replica-prefill";

export interface ReplicaPrefillPayload {
  platform: string;
  videoId: string;
  sourceUrl: string;
  title: string;
  hookType?: string | null;
  category?: string;
  region?: string;
  trendScore?: number | null;
}
