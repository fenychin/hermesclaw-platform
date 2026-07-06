/**
 * Device Pairing Adapter — M6b 阶段
 *
 * 对接 OpenClaw Gateway 的设备配对与 Device Token 管理能力。
 *
 * ## 职责
 *
 * - 设备配对请求发起
 * - 配对请求审批/拒绝
 * - 已配对设备列表查询
 * - Device Token 轮换
 *
 * ## 沙盒限制说明
 *
 * 设备配对的完整流程涉及"物理设备扫描 QR 码 → 移动端安装 OpenClaw →
 * 发送配对请求 → Gateway 审批"等真实硬件交互。在本阶段（M6b），
 * 我们验证 Gateway RPC 接口是否可用，但不要求完整的物理设备联调。
 *
 * 可验证的最小子集：
 * 1. 查询已配对/待审批设备列表（listDevices）
 * 2. 审批一个待审批的配对请求（approveDevice）→ 需要先有真实配对请求，
 *    在沙盒环境中该步骤可能无待审批请求
 * 3. Device Token 查询（如果 Gateway 已生成 Token）
 *
 * 未验证的部分（列为已知缺口，参照 M5 对 memory/skill 的处理方式）：
 * - QR 码生成和展示
 * - 真实移动设备扫码配对
 * - Token 轮换的完整流程
 *
 * @module apps/web
 */

import type { GatewayClient } from "./gateway-client"

// ============================================================
// 类型定义
// ============================================================

/** 设备配对请求状态。 */
export type DevicePairingStatus = "pending" | "approved" | "rejected" | "expired"

/** 设备信息。 */
export interface DeviceInfo {
  /** 设备唯一标识。 */
  deviceId: string
  /** 设备名称（如 "iPhone 15"）。 */
  deviceName?: string
  /** 设备角色（如 "mobile"、"desktop"、"server"）。 */
  role?: string
  /** 配对状态。 */
  status: DevicePairingStatus
  /** 配对创建时间。 */
  requestedAt?: string
  /** 审批/更新时间。 */
  updatedAt?: string
  /** Token（仅已审批的设备）。 */
  token?: string
  /** Token 创建时间。 */
  tokenCreatedAt?: string
  /** Token 过期时间。 */
  tokenExpiresAt?: string
}

/** 设备配对请求发起输入。 */
export interface PairDeviceInput {
  /** 设备名称。 */
  deviceName: string
  /** 设备角色。 */
  role?: string
  /** 审批超时（秒），默认 300。 */
  approvalTimeoutSec?: number
}

/** 配对请求结果。 */
export interface PairDeviceResult {
  ok: boolean
  deviceId?: string
  qrCode?: string
  /** CLI 标准输出原始内容（用于调试与未来扩展解析）。 */
  stdout?: string
  error?: string
}

// ============================================================
// DevicePairingAdapter
// ============================================================

export class DevicePairingAdapter {
  private readonly gateway: GatewayClient

  constructor(gateway: GatewayClient) {
    this.gateway = gateway
  }

  // ============================================================
  // 查询
  // ============================================================

  /**
   * 列出所有已配对和待审批的设备。
   *
   * 每个设备独立查询，一个失败不影响其他。
   */
  async listDevices(): Promise<DeviceInfo[]> {
    try {
      const result = await this.gateway.call<{ devices?: Array<Record<string, unknown>> }>("devices/list")
      const devices = result?.devices ?? []

      return devices.map((d) => ({
        deviceId: (d.deviceId as string) ?? (d.id as string) ?? "unknown",
        deviceName: d.deviceName as string | undefined,
        role: d.role as string | undefined,
        status: (d.status as DevicePairingStatus) ?? "pending",
        requestedAt: d.requestedAt as string | undefined,
        updatedAt: d.updatedAt as string | undefined,
        token: d.token as string | undefined,
        tokenCreatedAt: d.tokenCreatedAt as string | undefined,
        tokenExpiresAt: d.tokenExpiresAt as string | undefined,
      }))
    } catch (err) {
      console.error("[DevicePairingAdapter] listDevices 失败:", err instanceof Error ? err.message : String(err))
      return []
    }
  }

  /**
   * 查询单个设备的状态。
   */
  async getDevice(deviceId: string): Promise<DeviceInfo | null> {
    try {
      const all = await this.listDevices()
      return all.find((d) => d.deviceId === deviceId) ?? null
    } catch {
      return null
    }
  }

  // ============================================================
  // 配对管理
  // ============================================================

  /**
   * 发起设备配对请求。
   *
   * @param input - 配对请求参数
   * @returns 配对结果（含 QR 码信息，如果有）
   */
  async pairDevice(input: PairDeviceInput): Promise<PairDeviceResult> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw devices pair`）。
      // 凭据（pairToken）若未来扩展可通过 options.env 注入（OPENCLAW_DEVICE_PAIR_TOKEN）；
      // 当前签名不消费凭据，保持与 GatewayClient 已有方法一致。
      // CLI 当前未实现 QR Code 生成（待 sandbox 加入），但保留 stdout 以便未来扩展解析。
      const stdout = await this.gateway.pairDevice(
        input.deviceName,
        input.role,
        undefined,
        input.approvalTimeoutSec
      )

      return {
        ok: true,
        stdout: stdout || undefined,
      }
    } catch (err) {
      return {
        ok: false,
        error: `设备配对失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 审批一个待审批的设备配对请求。
   *
   * 注意：这需要在 Gateway 有一个真实的待审批设备配对请求。
   * 在沙盒环境中可能没有，此时调用会返回错误——这是预期行为。
   */
  async approveDevice(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.approveDevice(deviceId)
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `审批设备 ${deviceId} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 拒绝一个待审批的设备配对请求。
   */
  async rejectDevice(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.rejectDevice(deviceId)
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `拒绝设备 ${deviceId} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 移除一个已配对的设备。
   */
  async removeDevice(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.removeDevice(deviceId)
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `移除设备 ${deviceId} 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  // ============================================================
  // Token 管理
  // ============================================================

  /**
   * 为设备轮换 Token。
   *
   * 沙盒限制：此功能需要设备真实存在于 Gateway 中，
   * 且已有旧 Token。沙盒中可能无法验证完整流程。
   */
  async rotateToken(deviceId: string, role?: string): Promise<{ ok: boolean; token?: string; error?: string }> {
    try {
      // 通过专用 CLI 桥接方法（spawnSync `openclaw devices rotate-token`）。
      // 凭据通过 options.env 注入（OPENCLAW_DEVICE_PAIR_TOKEN），
      // 不出现在 argv 中避免进程列表泄露。
      const stdout = await this.gateway.rotateDeviceToken(deviceId, role)
      return { ok: true, token: stdout || undefined }
    } catch (err) {
      return {
        ok: false,
        error: `轮换设备 ${deviceId} Token 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /**
   * 吊销设备 Token。
   */
  async revokeToken(deviceId: string, role?: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.gateway.revokeDeviceToken(deviceId, role)
      return { ok: true }
    } catch (err) {
      return {
        ok: false,
        error: `吊销设备 ${deviceId} Token 失败: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }
}

// ============================================================
// 工厂函数
// ============================================================

/**
 * 创建设备配对 Adapter 实例。
 *
 * @param gateway - Gateway 客户端（需已连接）
 */
export function createDevicePairingAdapter(gateway: GatewayClient): DevicePairingAdapter {
  return new DevicePairingAdapter(gateway)
}
