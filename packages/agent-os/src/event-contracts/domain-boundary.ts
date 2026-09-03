/**
 * 三域边界声明
 * 此文件声明每种契约类型归属哪个域
 * 违反此规则将在 code review 中被拒绝
 */
export const DOMAIN_OWNERSHIP = {
  // Hermes Control Kernel 拥有的契约（仅 hermes-kernel 包可写入）
  HERMES_OWNED: [
    'TaskEnvelope',      // 任务分发
    'EvaluationReport',  // Harness 评估
    'EvolutionProposal', // 进化提案
    'MemoryEntry',       // 记忆条目
    'IndustryIntelSnapshot', // 行业情报总快照（Hermes 缓存层）
    'SandboxScenarioRequest', // 沙盘推演请求（Hermes 任务编排）
    'ScenarioResult',    // 沙盘推演结果（Hermes WorkflowRun 汇总裁定）
    'MemoryCapture',     // 记忆捕获（M11 Phase 1 记忆域五契约）
    'MemorySearch',      // 记忆检索（M11 Phase 1 记忆域五契约）
    'MemoryDistill',     // 梦境提炼（M11 Phase 1 记忆域五契约）
    'SkillForge',        // 技能锻造（M11 Phase 1 记忆域五契约）
    'CronContinuity',    // Cron 记忆连续性（M11 Phase 1 记忆域五契约）
  ],
  // OpenClaw Execution Runtime 拥有的契约（仅 openclaw-adapter 包可写入）
  OPENCLAW_OWNED: [
    'ExecutionEvent',    // 执行回传
    'ActionReceipt',     // 动作回执
    'ConnectorLease',    // 连接器租约
    'CapabilityRegistration', // 能力注册
    'IntelSSEEvent',     // intel.* SSE 事件流（OpenClaw SSE 发射器）
  ],
  // Industry Pack Layer 可读的契约（只读，不可写入两核心域）
  INDUSTRY_PACK_READABLE: [
    'TaskEnvelope',
    'ExecutionEvent',
    'ActionReceipt',
    'IndustryIntelSnapshot', // A1 产出
    'SandboxScenarioRequest', // A4 消费
    'ScenarioResult',        // A4 产出
    'IntelSSEEvent',         // A1-A5 产出
  ],
} as const

/**
 * 三域边界违反错误。
 */
export class DomainBoundaryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DomainBoundaryError'
  }
}

/**
 * Capability 注册/选择写路径边界断言（契约 §1.16 / §7）。
 *
 * Capability 的注册、选择、评估、晋升均属 Core 控制面决策；执行权唯一属于 Edge。
 * 写路径 actor.domain 必须为 "governance" | "core"，其余（"pack" | "edge" | "ui"）抛
 * DomainBoundaryError。
 */
export function assertCapabilityRegistryWritePath(actor: { domain: string }): void {
  const allowed = ['governance', 'core']
  if (!allowed.includes(actor.domain)) {
    throw new DomainBoundaryError(
      `Capability Registry 写路径仅允许 governance|core 域，收到: ${actor.domain}`,
    )
  }
}

/**
 * Selector 不得持有任何 Edge 执行能力（契约 §7 / §16.3 #15 治理门禁）。
 *
 * Selector 只做「读预览」路由决策，不触发任何 Edge 调用；其模块 import 中一旦出现
 * openclaw-adapter / orrix-edge-adapter 即抛 DomainBoundaryError。
 */
export function assertSelectorHasNoEdgeCapability(selectorModule: { imports: string[] }): void {
  // Phase 5 伞包收敛：edge 执行层 = @orrix/agent-os 的 adapter 模块。
  // 既匹配外部包引用（@orrix/agent-os/adapter），也匹配伞包内相对引用（/adapter），
  // 并兼容历史 openclaw-adapter / orrix-edge-adapter 命名。
  const forbidden = ['@orrix/agent-os/adapter', '/adapter', 'openclaw-adapter', 'orrix-edge-adapter']
  for (const imp of selectorModule.imports) {
    if (forbidden.some((f) => imp.includes(f))) {
      throw new DomainBoundaryError(
        `Selector 模块不得 import Edge 执行层（openclaw-adapter / orrix-edge-adapter），收到: ${imp}`,
      )
    }
  }
}
