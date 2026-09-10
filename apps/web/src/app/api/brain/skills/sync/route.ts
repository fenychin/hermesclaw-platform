/**
 * /api/brain/skills/sync — 智慧大脑 · 技能同步（§8.2 三域 Store 隔离薄门卫）
 *
 * 与 /api/brain/skills 同理：/brain/skills 页面的所有数据必须通过
 * api/brain/* 管道获取（AGENTS.md §8.2）。本路由作为薄门卫，
 * re-export /api/skills/sync 的 POST 处理函数。
 *
 * 语义：将 OpenClaw Runtime（clawhub）技能物化进 Skill 表，
 * 使 /brain/skills 页面与对话技能选择器（/api/skills/list）共用同一数据源。
 * re-export 后行为一致（withRBAC('MEMBER') + L2 门禁 + AuditLog）。
 *
 * - POST /api/brain/skills/sync：触发一次 clawhub → Skill 表同步（受理即返，后台执行）
 * - GET  /api/brain/skills/sync：轮询后台同步进度
 */
export { POST, GET } from "@/app/api/skills/sync/route";
