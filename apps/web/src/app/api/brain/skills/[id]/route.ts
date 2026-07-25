/**
 * /api/brain/skills/[id] — 智慧大脑 · 技能详情管道（§8.2 薄门卫）
 *
 * P0-2 修复（2026-07-24）：re-export /api/skills/[id] 的 GET/PUT/DELETE。
 *   原路由已用 withRBAC 强制工作空间隔离，re-export 后行为一致。
 *
 *   - GET    /api/brain/skills/[id]：技能详情（含 fileTree）
 *   - PUT    /api/brain/skills/[id]：更新技能
 *   - DELETE /api/brain/skills/[id]：删除技能
 */
export { GET, PUT, DELETE } from "@/app/api/skills/[id]/route";
