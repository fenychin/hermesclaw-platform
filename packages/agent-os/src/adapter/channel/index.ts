/**
 * Channel 模块 barrel — 多渠道消息适配器
 *
 * v3.44.11-dev：从 apps/web/src/lib/server/adapters/openclaw/channels/ 下沉
 * （详见 upstream-decisions.md UIRR 决策记录）
 *
 * 纯逻辑实现，不依赖 Prisma / Gateway CLI。
 * 唯一外部依赖：../../event-contracts（validateChannelMetadata）。
 */

export type { IncomingMessage, SendOpts, MessageChannel } from './types'
export { FeishuChannelAdapter } from './feishu'
export type { FeishuCredentials } from './feishu'
export { WecomChannelAdapter } from './wecom'
export type { WecomCredentials } from './wecom'
export { TelegramChannelAdapter } from './telegram'
export type { TelegramCredentials } from './telegram'
export { DiscordChannelAdapter } from './discord'
export type { DiscordCredentials } from './discord'
