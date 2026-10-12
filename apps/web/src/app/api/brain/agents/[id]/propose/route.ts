/**
 * /api/brain/agents/[id]/propose — 智慧大脑 · 自动化等级升级提案管道（§8.2 三域 Store 隔离薄门卫）
 *
 * P0 修复（2026-07-26）：
 *   审查报告指出 GovernanceTab 直接 fetch /api/agents/[id]/propose，绕过 §8.2 三域 Store 隔离原则。
 *   本路由作为薄门卫，re-export /api/agents/[id]/propose POST 处理函数 —— 该函数已用
 *   withRBAC('MEMBER') 强制工作空间隔离，所有写入均基于 ctx.workspaceId，无跨域污染风险。
 *   未来如需为 brain 域增加更严格约束（如速率限制、额外审计标记），可在此独立扩展。
 *
 * 设计原则：
 *   1. POST 复用 /api/agents 完整治理链路（checkAutomationGate + HarnessProposal + ApprovalCheckpoint + 二阶段审计）
 *   2. RBAC 与 workspaceId 由 withRBAC 强制注入，禁止跨工作区污染
 *   3. 与 /api/agents/[id]/propose 保持响应结构一致，便于前端无缝切换
 */
export { POST } from "@/app/api/agents/[id]/propose/route";
