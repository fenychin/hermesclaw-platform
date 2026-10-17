/**
 * 审批中心深链工具（Approval Deep Link）
 *
 * 2026-10-17 审批流简化升级：统一全仓跳转 /approvals 的 URL 构造与回流参数。
 *   - buildApprovalCenterPath：深链定位单条审批（?checkpoint=）+ 决策后回流（?returnTo=）
 *     + 任务过滤（?taskId=，供项目看板卡片）
 *   - sanitizeReturnTo：回流路径白名单校验 —— 仅允许站内相对路径（/ 开头、非 //、
 *     非协议相对），杜绝 open redirect。
 *
 * 纯函数：创建审批的触发点（toast/弹窗）、审批中心（消费与回跳）共用。
 */

export const APPROVAL_CENTER_PATH = "/approvals";

export interface ApprovalCenterPathOptions {
  /** 深链定位单条审批（checkpointId，acp- 前缀） */
  checkpoint?: string | null;
  /** 决策完成后回流的站内路径（如 /brain/connectors） */
  returnTo?: string | null;
  /** 按工作流任务过滤（项目看板卡片入口） */
  taskId?: string | null;
}

/** 构造审批中心深链路径（returnTo 会先过 sanitizeReturnTo 白名单） */
export function buildApprovalCenterPath(options: ApprovalCenterPathOptions = {}): string {
  const params = new URLSearchParams();
  if (options.checkpoint) params.set("checkpoint", options.checkpoint);
  if (options.taskId) params.set("taskId", options.taskId);
  const safeReturn = options.returnTo ? sanitizeReturnTo(options.returnTo) : null;
  if (safeReturn) params.set("returnTo", safeReturn);
  const qs = params.toString();
  return qs ? `${APPROVAL_CENTER_PATH}?${qs}` : APPROVAL_CENTER_PATH;
}

/**
 * 回流路径白名单校验：仅接受站内相对路径。
 *   合法："/brain/connectors"、"/workspace/chat?a=1"
 *   拒绝："//evil.com"（协议相对）、"https://evil.com"、"javascript:..."、相对片段、"app://..."
 * 返回 null 表示不回流（调用方按默认行为处理）。
 */
export function sanitizeReturnTo(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // 必须以单个 / 开头（排除 //协议相对 与 非/开头的外域/伪协议）
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return null;
  }
  // 排除控制字符与换行注入
  if (/[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}
