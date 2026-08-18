/**
 * Growth 内容工厂客户端共享常量
 *
 * 一键复刻交接（阶段 2.4）：爆款参考库（/growth/library）卡片 → 内容工厂（/growth）
 * 经 sessionStorage 交接预填数据（参考链接 + 对标信息），工厂页消费后即清除。
 * 注意：授权声明（licenseNote）不随交接自动填充——无授权禁止反拆属合规红线。
 */
export const REPLICA_PREFILL_KEY = "hermes-replica-prefill";

/**
 * 双模入口（阶段 3.1）：内容工厂支持「向导模式」（3 步工作台，降低门槛）
 * 与「对话模式」（命令框直发，熟练用户）两种入口，选择持久化到 localStorage。
 */
export const FACTORY_MODE_KEY = "hermes-factory-mode";
export type FactoryMode = "wizard" | "chat";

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
