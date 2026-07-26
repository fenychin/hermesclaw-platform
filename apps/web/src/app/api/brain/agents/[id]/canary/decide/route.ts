/**
 * /api/brain/agents/[id]/canary/decide — 智慧大脑 · Canary 灰度决策管道（§8.2 三域 Store 隔离薄门卫）
 *
 * P0 修复（2026-07-26）：
 *   审查报告指出 GovernanceTab 直接 fetch /api/agents/[id]/canary/decide，绕过 §8.2 三域 Store 隔离原则。
 *   本路由作为薄门卫，re-export /api/agents/[id]/canary/decide POST 处理函数 —— 该函数已用
 *   withRBAC('ADMIN') 强制工作空间隔离，且双重校验 canary.workspaceId === ctx.workspaceId，无跨域污染风险。
 *
 * 设计原则：
 *   1. POST 复用 /api/agents 完整治理链路（checkAutomationGate + promoteCanary/abortCanary + 二阶段审计 + Agent 治理字段同步）
 *   2. RBAC 与 workspaceId 由 withRBAC 强制注入，禁止跨工作区污染
 *   3. 与 /api/agents/[id]/canary/decide 保持响应结构一致，便于前端无缝切换
 */
export { POST } from "@/app/api/agents/[id]/canary/decide/route";
