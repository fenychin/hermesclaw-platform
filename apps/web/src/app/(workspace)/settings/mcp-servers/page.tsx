import { redirect } from "next/navigation";

/**
 * /settings/mcp-servers —— 已废弃
 *
 * 2026-08-28 重构：MCP 连接器管理从 Settings 子页迁移为独立页 /brain/mcp，
 * 本路由保留仅为旧书签/外链可访问，统一跳转到新独立页。
 */
export default function McpServersSettingsPage() {
  redirect("/brain/mcp");
}
