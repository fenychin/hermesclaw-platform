import { redirect } from "next/navigation";

/**
 * /knowledge — 已统一到 /brain/memory(§8.2 /brain 独立管道)
 *
 * P1-4 统一路由: /knowledge 是 (workspace) route group 下的历史遗留路由,
 * 与 /brain/memory 功能完全重合。参考 brain/long-memory 等旧路由的统一模式,
 * 改为 redirect 到 /brain/memory 主路由。
 *
 * 保留路由壳避免外部书签/链接 404;page-client.tsx 暂保留为死代码,
 * 待确认无外部引用后可在后续清理中删除。
 */
export default function KnowledgePage() {
  redirect("/brain/memory");
}
