/**
 * B12 修复（2026-07-19）：NewAgentDialog 已迁移到 brain 域
 *
 * 审查报告 §六 P1-B12 指出 NewAgentDialog 位于 /app/workspace/agents/_components
 * 但主要消费方为 /brain/agents 子页面，跨域引用违反 §8.2 三域 Store 隔离原则。
 *
 * 物理迁移后保留此文件作为 re-export shim，避免破坏既有 workspace/chat 引用。
 * 新代码应直接从 @/components/brain/agents/NewAgentDialog 导入。
 */
export { NewAgentDialog } from "@/components/brain/agents/NewAgentDialog";
