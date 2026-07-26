/**
 * /api/brain/agents/[id]/execute — 智慧大脑 · 智能体快速执行管道（§8.2 三域 Store 隔离薄门卫）
 *
 * P0 修复（2026-07-26）：
 *   审查报告指出 AgentDetailClient 概览 Tab 的「快速执行」入口直接 fetch /api/agents/[id]/execute，
 *   绕过 §8.2 三域 Store 隔离原则。本路由作为薄门卫，re-export /api/agents/[id]/execute POST 处理函数 ——
 *   该函数已用 withRBAC('MEMBER') 强制工作空间隔离，executeAgentAction 内部基于 workspaceId 查询 Agent
 *   并写入 §3.5 四层日志链，无跨域污染风险。
 *
 * 设计原则：
 *   1. POST 复用 /api/agents 完整执行链路（executeAgentAction: assertWithinBoundary + LLM 调用 + 四层日志链）
 *   2. RBAC 与 workspaceId 由 withRBAC 强制注入，禁止跨工作区污染
 *   3. 与 /api/agents/[id]/execute 保持响应结构一致，便于前端无缝切换
 */
export { POST } from "@/app/api/agents/[id]/execute/route";
