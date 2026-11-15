/**
 * 配置故障事件写入器（PR-0 故障可见化）
 *
 * 目标：让"能力悄悄失效"变成"可查询的事实"。
 * 每个静默降级点在原有 logger 之外补一条结构化 AgentLog，带 faultCode /
 * 顶层 traceId / workflowRunId，供后续诊断探针与反馈聚合按码归组。
 *
 * 硬约束：
 * 1. **绝不抛错、绝不阻断主链路**——与既有"不阻断 chat"策略一致；
 * 2. **同一轮对话同一故障码最多一条**——由 recorder 实例去重，避免重试放大；
 * 3. 写库是 fire-and-forget，不进入响应路径的 await 链，不拖慢首 token；
 * 4. detail 经 redactContext 脱敏后再落库，且截断超长错误消息。
 */
import { logger, redactContext } from "@/lib/logger";
import { writeAgentLog, type WriteAgentLogInput } from "@/lib/server/agent-log";
import { CONFIG_FAULT_META, type ConfigFaultCode } from "./fault-codes";

/** 单轮对话的追踪上下文（与 §3.5 四层日志链顶层字段对齐） */
export interface ConfigFaultContext {
  workspaceId: string;
  taskId?: string;
  workflowRunId?: string | null;
  traceId?: string;
  agentId?: string | null;
}

/** 可在对话内展示的降级提示（不含技术标识） */
export interface ConfigFaultNotice {
  faultCode: ConfigFaultCode;
  message: string;
}

type AgentLogWriter = (input: WriteAgentLogInput) => Promise<void>;

export interface ConfigFaultRecorderDeps {
  /** 测试注入点：默认使用 writeAgentLog */
  writeLog?: AgentLogWriter;
}

export interface ConfigFaultRecorder {
  /** 记录一次故障。同步返回，内部异步落库；同码在同轮内只记一次。 */
  record(faultCode: ConfigFaultCode, error?: unknown): void;
  /** 本轮已记录的可展示提示（供 SSE 阶段帧下发） */
  notices(): ConfigFaultNotice[];
}

/** 错误消息截断上限：防止把整段堆栈/长 SQL 写进 AgentLog.detail */
const MAX_ERROR_MESSAGE_LEN = 300;

function describeError(error: unknown): string | null {
  if (error === undefined || error === null) return null;
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === "string"
        ? error
        : "unknown";
  return raw.length > MAX_ERROR_MESSAGE_LEN ? `${raw.slice(0, MAX_ERROR_MESSAGE_LEN)}…` : raw;
}

/**
 * 写入一条配置故障事件。**永不抛错**。
 *
 * 独立导出（而非只藏在 recorder 内）是为了让测试可以直接 await 落库结果，
 * 并让未来非对话链路（cron / 诊断探针）也能复用同一写入口径。
 */
export async function recordConfigFault(
  ctx: ConfigFaultContext,
  faultCode: ConfigFaultCode,
  error?: unknown,
  deps?: ConfigFaultRecorderDeps,
): Promise<void> {
  const meta = CONFIG_FAULT_META[faultCode];
  if (!meta) {
    // 类型层已保证不可达；运行期防御防止历史脏数据传入未知码
    logger.warn("[config-fault] 未知故障码，已忽略", { faultCode });
    return;
  }

  const detail = redactContext({
    faultCode,
    domain: meta.domain,
    taskId: ctx.taskId ?? null,
    message: meta.opMessage,
    reason: describeError(error),
  });

  try {
    const write = deps?.writeLog ?? writeAgentLog;
    await write({
      workspaceId: ctx.workspaceId,
      agentId: ctx.agentId ?? null,
      source: "hermes-chat",
      // taskName 带故障码便于按码前缀检索（AgentLog 无 JSON 索引）
      taskName: `config_fault:${faultCode}`,
      status: "error",
      duration: "0s",
      detail: JSON.stringify(detail),
      riskLevel: "low",
      workflowRunId: ctx.workflowRunId ?? null,
      traceId: ctx.traceId ?? null,
    });
  } catch (writeErr) {
    // 二次兜底：writer 自身已 try/catch，此处防止注入的测试 writer 抛错外溢
    logger.warn("[config-fault] 故障事件写入失败（已忽略）", {
      faultCode,
      workspaceId: ctx.workspaceId,
      errorMessage: writeErr instanceof Error ? writeErr.message : "未知错误",
    });
  }
}

/**
 * 创建单轮对话作用域的故障记录器。
 *
 * 去重语义：同一 `faultCode` 在一轮对话内只落一条 AgentLog / 只产出一条提示，
 * 避免工具重试或同一能力的多次调用造成写放大（PR-0 验收：每轮最多 1 条/码）。
 */
export function createConfigFaultRecorder(
  ctx: ConfigFaultContext,
  deps?: ConfigFaultRecorderDeps,
): ConfigFaultRecorder {
  const seen = new Set<ConfigFaultCode>();
  const collected: ConfigFaultNotice[] = [];

  return {
    record(faultCode: ConfigFaultCode, error?: unknown): void {
      if (seen.has(faultCode)) return;
      seen.add(faultCode);
      const meta = CONFIG_FAULT_META[faultCode];
      if (!meta) return;
      collected.push({ faultCode, message: meta.userMessage });
      // fire-and-forget：不进入响应路径 await 链
      void recordConfigFault(ctx, faultCode, error, deps);
    },
    notices(): ConfigFaultNotice[] {
      return [...collected];
    },
  };
}
