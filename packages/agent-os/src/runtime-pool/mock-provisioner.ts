/**
 * InMemoryMockProvisioner —— RuntimeProvisionerPort 内存态占位实现
 *
 * 模拟 Runtime 实例的创建、销毁和健康检查，不涉及任何真实的进程/容器管理。
 * 设计目标：
 * - 为测试和 MVP 阶段提供确定性的 Runtime 生命周期模拟
 * - 支持注入失败率与延迟，用于测试容错和超时路径
 * - 保持与 RuntimeProvisionerPort 接口的完全对齐
 *
 * M5 替换为真实 Provisioner（容器/进程管理）时，调用方（RuntimePoolManager）
 * 只需替换 DI 注入的实现类，无需修改任何业务逻辑。
 *
 * @module hermes-runtime-pool
 */

import type { RuntimeProvisionerPort, ResourceProfile, RuntimeInstanceHandle } from "./ports"

// ============================================================
// 配置选项
// ============================================================

export interface MockProvisionerOptions {
  /**
   * 模拟 provision 的延迟（毫秒）。默认 10ms。
   * 设 0 可消除延迟，便于单元测试。
   */
  provisionDelayMs?: number

  /**
   * 模拟 provision 的失败率（0–1）。默认 0（不失败）。
   * 设为 0.5 表示 50% 概率抛出错误。
   */
  failureRate?: number

  /**
   * 模拟 healthCheck 的默认返回值。默认 true。
   * 用于模拟不健康/不可达的实例。
   */
  defaultHealthy?: boolean
}

// ============================================================
// 实现
// ============================================================

/**
 * InMemoryMockProvisioner —— Runtime 实例供应的内存态模拟实现。
 *
 * 当前为 MVP 占位实现，不涉及任何真实系统调用。所有 provision 创建的实例
 * 仅记录在内存 Map 中，terminate 即移除。健康检查默认返回 true（可通过
 * setHealthStatus 方法按 runtimeId 单独控制）。
 *
 * 使用方式：
 * ```ts
 * const provisioner = new InMemoryMockProvisioner({ provisionDelayMs: 50 })
 * const { runtimeId } = await provisioner.provision({ cpu: 1, memoryMb: 512, ... })
 * ```
 */
export class InMemoryMockProvisioner implements RuntimeProvisionerPort {
  private readonly delay: number
  private readonly failRate: number
  private readonly healthy: boolean
  private instanceCount = 0

  /** 按 runtimeId 覆盖健康状态（用于测试心跳异常路径）。 */
  private readonly healthOverrides = new Map<string, boolean>()

  constructor(options: MockProvisionerOptions = {}) {
    this.delay = options.provisionDelayMs ?? 10
    this.failRate = options.failureRate ?? 0
    this.healthy = options.defaultHealthy ?? true
  }

  /**
   * 模拟创建一个 Runtime 实例。
   *
   * - 若 failureRate > 0，按概率随机抛出错误模拟 provisioning 失败
   * - 若 provisionDelayMs > 0，延迟指定毫秒模拟创建耗时
   * - runtimeId 格式为 "mock-rt-{自增序号}"
   */
  async provision(spec: ResourceProfile): Promise<RuntimeInstanceHandle> {
    // 模拟延迟
    if (this.delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delay))
    }

    // 模拟随机失败
    if (this.failRate > 0 && Math.random() < this.failRate) {
      throw new Error(
        `[InMemoryMockProvisioner] 模拟 provision 失败 ` +
        `(cpu=${spec.cpu}, mem=${spec.memoryMb}MB)`
      )
    }

    this.instanceCount++
    const runtimeId = `mock-rt-${this.instanceCount}`

    // MVP：handle 仅为一个空对象占位，M5 替换为真实的容器/进程引用
    return { runtimeId, handle: {} }
  }

  /**
   * 模拟终止一个 Runtime 实例。
   * 移除该实例的健康状态覆盖记录。
   */
  async terminate(runtimeId: string): Promise<void> {
    this.healthOverrides.delete(runtimeId)
  }

  /**
   * 模拟健康检查。
   * 返回该 runtimeId 的覆盖健康状态（若有），否则返回构造函数设定的默认值。
   */
  async healthCheck(runtimeId: string): Promise<boolean> {
    return this.healthOverrides.get(runtimeId) ?? this.healthy
  }

  // ============================================================
  // 测试辅助方法（非接口方法，仅供测试使用）
  // ============================================================

  /**
   * 设置指定实例的健康状态（覆盖默认值）。
   * 用于模拟心跳异常场景。
   */
  setHealthStatus(runtimeId: string, healthy: boolean): void {
    this.healthOverrides.set(runtimeId, healthy)
  }

  /** 获取已创建的实例总数。 */
  getInstanceCount(): number {
    return this.instanceCount
  }
}
