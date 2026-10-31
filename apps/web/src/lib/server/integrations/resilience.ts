/**
 * ORRIX OS 第三方集成韧性层（B11-2）
 *
 * 目标：让「智慧大脑」接入第三方 Skill / Connector / MCP / Plugin 时具备统一稳定性：
 *   - 超时：任何外部调用必须有上限，禁止永久 pending；
 *   - 重试：仅对可重试错误做指数退避 + 抖动；
 *   - 熔断：连续失败达到阈值后短路一段时间，避免故障扩散；
 *   - 指标：统一记录调用次数/失败/熔断状态，供健康页与运维使用；
 *   - 描述符校验：第三方 manifest/descriptor 先结构校验再接入。
 *
 * 设计约束：零外部依赖；进程内状态（单实例）；可由健康 API 读取。
 */

export type IntegrationKind = "skill" | "connector" | "mcp" | "plugin" | "llm" | "other"

export interface IntegrationDescriptor {
  id?: string
  name?: string
  version?: string
  kind?: string
  endpoint?: string
  command?: string
}

export interface IntegrationDescriptorValidation {
  ok: boolean
  errors: string[]
}

/** 统一的集成错误：区分可重试与不可重试，便于上层回退/提示 */
export class IntegrationError extends Error {
  readonly code: string
  readonly integration: string
  readonly retryable: boolean
  readonly cause?: unknown

  constructor(input: { code: string; message: string; integration: string; retryable?: boolean; cause?: unknown }) {
    super(input.message)
    this.name = "IntegrationError"
    this.code = input.code
    this.integration = input.integration
    this.retryable = input.retryable ?? false
    this.cause = input.cause
  }
}

export interface CircuitState {
  key: string
  failures: number
  openedAt: number | null
  lastError: string | null
  successes: number
  calls: number
}

const circuits = new Map<string, CircuitState>()

export function getCircuitState(key: string): CircuitState {
  const existing = circuits.get(key)
  if (existing) return { ...existing }
  return { key, failures: 0, openedAt: null, lastError: null, successes: 0, calls: 0 }
}

export function listCircuitStates(): CircuitState[] {
  return Array.from(circuits.values()).map((c) => ({ ...c }))
}

/** 测试/运维用：重置进程内熔断状态 */
export function resetCircuitState(key?: string): void {
  if (key) circuits.delete(key)
  else circuits.clear()
}

function ensure(key: string): CircuitState {
  const existing = circuits.get(key)
  if (existing) return existing
  const created: CircuitState = { key, failures: 0, openedAt: null, lastError: null, successes: 0, calls: 0 }
  circuits.set(key, created)
  return created
}

export interface CircuitOptions {
  key: string
  failureThreshold?: number
  cooldownMs?: number
}

export interface IntegrationCallOptions extends CircuitOptions {
  timeoutMs?: number
  retries?: number
  backoffMs?: number
  maxBackoffMs?: number
  isRetryable?: (error: unknown) => boolean
}

const DEFAULT_THRESHOLD = 5
const DEFAULT_COOLDOWN_MS = 30_000
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_RETRIES = 1
const DEFAULT_BACKOFF_MS = 200
const DEFAULT_MAX_BACKOFF_MS = 2_000

function defaultRetryable(error: unknown): boolean {
  if (error instanceof IntegrationError) return error.retryable
  if (error instanceof Error) {
    const msg = error.message.toLowerCase()
    if (error.name === "AbortError" || msg.includes("timeout") || msg.includes("timed out")) return true
    if (msg.includes("econnreset") || msg.includes("etimedout") || msg.includes("econnrefused")) return true
    if (msg.includes("429") || msg.includes("503") || msg.includes("502")) return true
  }
  return false
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = "integration"): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new IntegrationError({
          code: "INTEGRATION_TIMEOUT",
          message: `${label} 超时（${timeoutMs}ms）`,
          integration: label,
          retryable: true,
        }),
      )
    }, timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

function isCircuitOpen(state: CircuitState, cooldownMs: number): boolean {
  if (!state.openedAt) return false
  if (Date.now() - state.openedAt >= cooldownMs) {
    // 冷却结束 → half-open：允许一次探测
    state.openedAt = null
    state.failures = 0
    return false
  }
  return true
}

/**
 * 统一执行一次第三方集成调用：熔断检查 → 超时/重试 → 记录熔断状态。
 * 熔断打开时直接抛 IntegrationError(INTEGRATION_CIRCUIT_OPEN)，避免拖垮调用方。
 */
export async function runIntegrationCall<T>(
  integration: string,
  fn: () => Promise<T>,
  options: IntegrationCallOptions,
): Promise<T> {
  const key = options.key ?? integration
  const failureThreshold = options.failureThreshold ?? DEFAULT_THRESHOLD
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const retries = options.retries ?? DEFAULT_RETRIES
  const backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS
  const isRetryable = options.isRetryable ?? defaultRetryable

  const state = ensure(key)
  if (isCircuitOpen(state, cooldownMs)) {
    throw new IntegrationError({
      code: "INTEGRATION_CIRCUIT_OPEN",
      message: `${integration} 熔断中（冷却 ${cooldownMs}ms），请稍后重试`,
      integration,
      retryable: true,
    })
  }

  state.calls += 1
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result = await withTimeout(fn(), timeoutMs, integration)
      state.failures = 0
      state.successes += 1
      return result
    } catch (error) {
      lastError = error
      if (!isRetryable(error) || attempt === retries) break
      const delay = Math.min(maxBackoffMs, backoffMs * 2 ** attempt)
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(delay / 2)))
      await new Promise((resolve) => setTimeout(resolve, delay + jitter))
    }
  }

  state.failures += 1
  state.lastError = lastError instanceof Error ? lastError.message : String(lastError)
  if (state.failures >= failureThreshold) state.openedAt = Date.now()
  throw lastError
}

/** 第三方描述符结构校验（manifest/descriptor 接入前必做） */
export function validateIntegrationDescriptor(input: unknown): IntegrationDescriptorValidation {
  const errors: string[] = []
  if (!input || typeof input !== "object") {
    return { ok: false, errors: ["descriptor must be an object"] }
  }
  const d = input as IntegrationDescriptor
  const id = typeof d.id === "string" ? d.id.trim() : ""
  if (!id) errors.push("id is required")
  else if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) errors.push("id has invalid characters")
  if (!d.name || typeof d.name !== "string") errors.push("name is required")
  if (!d.version || typeof d.version !== "string" || !/^\d+\.\d+\.\d+/.test(d.version)) {
    errors.push("version must be semver")
  }
  if (!d.kind || !["skill", "connector", "mcp", "plugin"].includes(String(d.kind))) {
    errors.push("kind must be skill|connector|mcp|plugin")
  }
  if (d.kind === "mcp" && !d.command && !d.endpoint) errors.push("mcp requires command or endpoint")
  if (d.kind === "connector" && !d.endpoint) errors.push("connector requires endpoint")
  return { ok: errors.length === 0, errors }
}
