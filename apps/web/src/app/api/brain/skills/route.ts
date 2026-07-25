/**
 * /api/brain/skills — 智慧大脑 · 技能管道（§8.2 三域 Store 隔离薄门卫）
 *
 * P0-2 修复（2026-07-24）：
 *   审查报告指出 /brain/skills 子页面通过 useSkillStore → /api/skills 获取数据，
 *   违反 AGENTS.md §8.2「脑中枢的所有数据必须通过独立的 api/brain/* 管道获取」。
 *   本路由作为薄门卫，re-export /api/skills 的 GET/POST 处理函数。
 *
 *   原路由已用 withRBAC('MEMBER') 强制工作空间隔离 + RBAC 校验，
 *   re-export 后行为一致，仅路径前缀变为 /api/brain/skills 满足 §8.2 边界要求。
 *
 *   - GET  /api/brain/skills：列出当前工作空间下的技能
 *   - POST /api/brain/skills：创建自定义技能
 */
export { GET, POST } from "@/app/api/skills/route";
