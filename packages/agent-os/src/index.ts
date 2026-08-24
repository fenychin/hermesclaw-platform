// @orrix/agent-os 主入口（便捷聚合面）
// 说明：kernel 与 sdk/adapter 间存在同名导出歧义（如 updateConnector、clearResearchProfileCache），
// 故根入口只聚合无歧义的 sdk + adapter；kernel 能力请经 @orrix/agent-os/kernel 子入口访问。
// 全仓消费者经重命名后一律走子入口，根入口仅供快速体验。
export * from "./sdk"
export * from "./adapter"