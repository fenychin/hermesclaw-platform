/**
 * /api/brain/skills/[id]/file-content — 智慧大脑 · 技能文件内容管道（§8.2 薄门卫）
 *
 * P0-2 修复（2026-07-24）：re-export /api/skills/[id]/file-content 的 GET。
 * v3.45.x：追加 re-export PUT，用于 SKILL.md 源码编辑保存。
 */
export { GET, PUT } from "@/app/api/skills/[id]/file-content/route";
