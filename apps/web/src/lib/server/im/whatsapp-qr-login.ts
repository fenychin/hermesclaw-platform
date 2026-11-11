/**
 * WhatsApp 个人号扫码接入（OpenClaw Gateway `web.login.*` RPC）
 *
 * ## 背景（2026-11-10 接入审查）
 *
 * `/settings/im-channels` 原 WhatsApp 表单只存 `sessionName` / `phone` 两个展示性
 * 字段：不调网关、不校验凭据、不建立任何连接，保存成功即显示「已加入」——
 * 对用户是假成功。真正的个人号接入必须是「手机扫码 → 网关建立 WhatsApp Web
 * 会话」，由 OpenClaw 官方 `@openclaw/whatsapp` 插件承担协议实现。
 *
 * 网关自 2026.11.2 起原生暴露两组 RPC（官方 Control UI 用的就是它们）：
 * - `web.login.start` → `{ qrDataUrl?, message, connected? }`（PNG data URL）
 * - `web.login.wait`  → `{ connected, qrDataUrl?, message }`（长轮询，QR 刷新时提前返回）
 * - `channels.status` → 读取账号 linked/connected/self.e164（手机号展示）
 * - `channels.logout` → 解除绑定（会清除网关侧 WhatsApp 凭据）
 *
 * 权限：`web.login.*` / `channels.logout` 均要求 `operator.admin`（§13 生产网关
 * 为容器内自连，token 属 owner 级；WS 客户端仅服务端持有，不接受浏览器直连）。
 *
 * ## 三域边界
 *
 * 本模块属 Hermes 控制面：只负责「发起扫码 / 轮询结果 / 读取绑定态 / 写入
 * ImChannelAccount」，不解析 WhatsApp 协议、不持久化 WhatsApp 凭据（凭据由网关
 * 的 openclaw_state 卷持有）。入站仍由 whatsapp-gateway.ts 消费 session.message。
 *
 * @module im/whatsapp-qr-login
 */

import { logger } from "@/lib/logger"
import {
  ensureGatewayWsStarted,
  type GatewayWsClient,
} from "@/lib/server/adapters/openclaw/gateway-ws-client"

/** 网关 WhatsApp 默认账号 ID（与插件 DEFAULT_ACCOUNT_ID 对齐） */
export const WHATSAPP_DEFAULT_ACCOUNT_ID = "default"

const GATEWAY_CONNECT_TIMEOUT_MS = 10_000
const QR_START_TIMEOUT_MS = 40_000
const QR_WAIT_TIMEOUT_MS = 30_000
/** 单次 start/wait 内部等待上限（毫秒）；由调用方按需覆盖 */
export const WHATSAPP_QR_START_WAIT_MS = 30_000
export const WHATSAPP_QR_POLL_WAIT_MS = 20_000

export type WhatsAppQrErrorReason =
  | "gateway_disabled"
  | "gateway_unreachable"
  | "runtime_missing"
  | "permission_denied"
  | "gateway_error"

/**
 * 扫码链路不可用（配置/运行时问题，非用户输入错误）。
 *
 * reason 供 API 层映射 HTTP 状态与前端提示；message 为可直接展示的中文。
 */
export class WhatsAppQrUnavailableError extends Error {
  constructor(
    message: string,
    public readonly reason: WhatsAppQrErrorReason,
  ) {
    super(message)
    this.name = "WhatsAppQrUnavailableError"
  }
}

/** 把扫码链路错误映射为 HTTP 状态（路由层统一使用） */
export function whatsAppQrHttpStatus(reason: WhatsAppQrErrorReason): number {
  if (
    reason === "runtime_missing" ||
    reason === "gateway_disabled" ||
    reason === "gateway_unreachable"
  ) {
    return 503
  }
  if (reason === "permission_denied") return 500
  return 502
}

export interface WhatsAppQrStartResult {
  /** 二维码 PNG data URL；已绑定/恢复会话时可能为空 */
  qrDataUrl: string | null
  message: string
  /** 网关报告已存在绑定（无需扫码，或需 force 重新绑定） */
  alreadyLinked: boolean
  /** 网关报告已直接恢复连接（已有有效凭据） */
  connected: boolean
}

export interface WhatsAppQrWaitResult {
  connected: boolean
  /** QR 轮换时返回新图；未轮换则为 null */
  qrDataUrl: string | null
  message: string
}

export interface WhatsAppLinkState {
  accountId: string
  linked: boolean
  connected: boolean
  running: boolean
  /** E.164（含 +），无法提取时为 null */
  phone: string | null
  name: string | null
}

// ============================================================
// 网关连接
// ============================================================

/** 等待网关 WS 就绪；未启用/连不上时抛出可读错误（不静默降级） */
async function requireGatewayClient(): Promise<GatewayWsClient> {
  const client = ensureGatewayWsStarted()
  if (!client) {
    // 2026-11-10 诊断修正：此前无论何种原因都报「缺少 OPENCLAW_GATEWAY_TOKEN」，
    // 当部署显式设置 OPENCLAW_WS_CLIENT_ENABLED=false 时会误导管理员去补 Token。
    const rawSwitch = process.env.OPENCLAW_WS_CLIENT_ENABLED?.trim().toLowerCase()
    if (rawSwitch === "false" || rawSwitch === "0") {
      throw new WhatsAppQrUnavailableError(
        "当前部署显式关闭了 OpenClaw WS 客户端（OPENCLAW_WS_CLIENT_ENABLED=false），无法发起 WhatsApp 扫码。请改为 true 或删除该变量后重启",
        "gateway_disabled",
      )
    }
    if (!process.env.OPENCLAW_GATEWAY_TOKEN?.trim()) {
      throw new WhatsAppQrUnavailableError(
        "当前部署未启用 OpenClaw Gateway（缺少 OPENCLAW_GATEWAY_TOKEN），无法发起 WhatsApp 扫码。请为 Web 与网关进程注入同一令牌后重启",
        "gateway_disabled",
      )
    }
    throw new WhatsAppQrUnavailableError(
      "OpenClaw Gateway 未能启动（WS 客户端初始化失败）：请检查网关进程与 OPENCLAW_GATEWAY_URL",
      "gateway_disabled",
    )
  }
  if (client.isConnected()) return client

  await new Promise<void>((resolve, reject) => {
    let off: () => void = () => {}
    const timer = setTimeout(() => {
      off()
      reject(
        new WhatsAppQrUnavailableError(
          "OpenClaw Gateway 连接超时：请确认网关进程已启动并可达（OPENCLAW_GATEWAY_URL）",
          "gateway_unreachable",
        ),
      )
    }, GATEWAY_CONNECT_TIMEOUT_MS)
    if (typeof timer.unref === "function") timer.unref()
    off = client.onStateChange((state) => {
      if (state === "connected") {
        clearTimeout(timer)
        off()
        resolve()
      }
    })
    // 订阅后二次检查：避免 connected 事件在注册监听前已发生
    if (client.isConnected()) {
      clearTimeout(timer)
      off()
      resolve()
    }
  })
  return client
}

/** 把网关错误翻译成用户可执行的中文提示 */
export function mapGatewayLoginError(err: unknown): WhatsAppQrUnavailableError {
  const raw = err instanceof Error ? err.message : String(err)
  if (/web login provider is not available/i.test(raw)) {
    return new WhatsAppQrUnavailableError(
      "当前网关未安装 WhatsApp 运行组件（@openclaw/whatsapp）。请管理员先完成 OpenClaw 2026.11.2 升级与插件安装，再重试扫码",
      "runtime_missing",
    )
  }
  if (/missing scope|operator\.admin|forbidden/i.test(raw)) {
    return new WhatsAppQrUnavailableError(
      "网关拒绝扫码请求：WS 客户端缺少 operator.admin 权限，请检查 OPENCLAW_WS_SCOPES 配置",
      "permission_denied",
    )
  }
  if (/timeout|超时/i.test(raw)) {
    return new WhatsAppQrUnavailableError(
      "网关响应超时：WhatsApp 服务器可能不可达（请检查网关出站代理 HTTPS_PROXY / NO_PROXY）",
      "gateway_error",
    )
  }
  return new WhatsAppQrUnavailableError(`WhatsApp 扫码请求失败：${raw}`, "gateway_error")
}

// ============================================================
// 动作 1：发起扫码
// ============================================================

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * 发起 WhatsApp 扫码登录。
 *
 * @param force - true 时先解除既有绑定并生成全新二维码（会踢掉当前已链接设备）
 * @param accountId - 默认 default（单账号部署）
 */
export async function startWhatsAppQrLogin(opts?: {
  force?: boolean
  accountId?: string
}): Promise<WhatsAppQrStartResult> {
  const client = await requireGatewayClient()
  const accountId = opts?.accountId?.trim() || WHATSAPP_DEFAULT_ACCOUNT_ID
  let payload: unknown
  try {
    payload = await client.request(
      "web.login.start",
      {
        channel: "whatsapp",
        accountId,
        force: opts?.force === true,
        timeoutMs: WHATSAPP_QR_START_WAIT_MS,
      },
      { timeoutMs: QR_START_TIMEOUT_MS },
    )
  } catch (err) {
    if (err instanceof WhatsAppQrUnavailableError) throw err
    throw mapGatewayLoginError(err)
  }

  const result = asRecord(payload) ?? {}
  const qrDataUrl = readString(result.qrDataUrl)
  const message = readString(result.message) ?? "正在生成 WhatsApp 二维码…"
  const connected = result.connected === true
  const alreadyLinked =
    !qrDataUrl &&
    (connected || /already linked|recovered the existing linked session/i.test(message))

  if (!qrDataUrl && !alreadyLinked) {
    // 网关没有二维码也没有明确「已绑定」→ 视为运行时异常，避免前端空等
    throw new WhatsAppQrUnavailableError(message, "gateway_error")
  }

  logger.info("[im/whatsapp-qr-login] 发起扫码", {
    accountId,
    force: opts?.force === true,
    hasQr: Boolean(qrDataUrl),
    connected,
    alreadyLinked,
  })

  return { qrDataUrl, message, alreadyLinked, connected }
}

// ============================================================
// 动作 2：等待扫码结果（长轮询）
// ============================================================

/**
 * 等待扫码完成或二维码轮换。
 *
 * `currentQrDataUrl` 传入当前展示的二维码：网关检测到新码时提前返回新图，
 * 前端无需高频重试；超时返回 connected=false，由前端继续下一轮。
 */
export async function waitWhatsAppQrLogin(opts?: {
  currentQrDataUrl?: string | null
  accountId?: string
  timeoutMs?: number
}): Promise<WhatsAppQrWaitResult> {
  const client = await requireGatewayClient()
  const accountId = opts?.accountId?.trim() || WHATSAPP_DEFAULT_ACCOUNT_ID
  const timeoutMs = opts?.timeoutMs ?? WHATSAPP_QR_POLL_WAIT_MS
  const params: Record<string, unknown> = {
    channel: "whatsapp",
    accountId,
    timeoutMs,
  }
  if (opts?.currentQrDataUrl) params.currentQrDataUrl = opts.currentQrDataUrl

  let payload: unknown
  try {
    payload = await client.request("web.login.wait", params, {
      timeoutMs: timeoutMs + QR_WAIT_TIMEOUT_MS,
    })
  } catch (err) {
    if (err instanceof WhatsAppQrUnavailableError) throw err
    throw mapGatewayLoginError(err)
  }

  const result = asRecord(payload) ?? {}
  return {
    connected: result.connected === true,
    qrDataUrl: readString(result.qrDataUrl),
    message: readString(result.message) ?? "",
  }
}

// ============================================================
// 动作 3：读取绑定状态
// ============================================================

/** 从 WhatsApp 快照中尽力提取 E.164 手机号（字段随插件版本差异做多形态兜底） */
function extractPhone(snapshot: Record<string, unknown>): string | null {
  const candidates: unknown[] = [
    asRecord(snapshot.self)?.e164,
    asRecord(snapshot.selfId)?.e164,
    snapshot.e164,
    snapshot.phone,
  ]
  for (const candidate of candidates) {
    const value = readString(candidate)
    if (!value) continue
    const digits = value.replace(/[^\d]/g, "")
    if (digits.length >= 6) return `+${digits}`
  }
  // jid 形态：<digits>@s.whatsapp.net / <digits>:<device>@s.whatsapp.net
  for (const candidate of [asRecord(snapshot.self)?.jid, asRecord(snapshot.selfId)?.jid]) {
    const value = readString(candidate)
    if (!value) continue
    const digits = value.split("@")[0]?.split(":")[0]?.replace(/[^\d]/g, "") ?? ""
    if (digits.length >= 6) return `+${digits}`
  }
  return null
}

/**
 * 读取网关侧 WhatsApp 账号绑定状态。
 *
 * `channels.status` 的 `channelAccounts.whatsapp[]` 是唯一真相源：`linked` 为
 * 凭据存在，`connected`/`running` 为会话在线。网关不可达时不抛错，返回
 * `linked=false` 供 UI 降级展示（避免页面整体报错）。
 */
export async function readWhatsAppLinkState(opts?: {
  accountId?: string
}): Promise<WhatsAppLinkState> {
  const accountId = opts?.accountId?.trim() || WHATSAPP_DEFAULT_ACCOUNT_ID
  try {
    const client = await requireGatewayClient()
    const payload = await client.request<Record<string, unknown>>(
      "channels.status",
      { channel: "whatsapp" },
      { timeoutMs: 15_000 },
    )
    const accountsByChannel = asRecord(payload.channelAccounts)
    const rows = Array.isArray(accountsByChannel?.whatsapp)
      ? (accountsByChannel?.whatsapp as unknown[])
      : []
    const snapshots = rows
      .map((row) => asRecord(row))
      .filter((row): row is Record<string, unknown> => row !== null)
    const snapshot =
      snapshots.find((row) => row.accountId === accountId) ?? snapshots[0] ?? null
    if (!snapshot) {
      return { accountId, linked: false, connected: false, running: false, phone: null, name: null }
    }
    return {
      accountId: readString(snapshot.accountId) ?? accountId,
      linked: snapshot.linked === true,
      connected: snapshot.connected === true,
      running: snapshot.running === true,
      phone: extractPhone(snapshot),
      name: readString(snapshot.name),
    }
  } catch (err) {
    logger.warn("[im/whatsapp-qr-login] 读取绑定状态失败（降级为未绑定展示）", {
      error: err instanceof Error ? err.message : String(err),
    })
    return { accountId, linked: false, connected: false, running: false, phone: null, name: null }
  }
}

// ============================================================
// 动作 4：解除绑定
// ============================================================

/**
 * 解除 WhatsApp 绑定（清除网关侧凭据，手机端「已链接的设备」会同步移除）。
 *
 * 这是不可逆动作：重新接入必须重新扫码，因此路由层要求显式 confirm。
 */
export async function logoutWhatsApp(opts?: { accountId?: string }): Promise<void> {
  const client = await requireGatewayClient()
  const accountId = opts?.accountId?.trim() || WHATSAPP_DEFAULT_ACCOUNT_ID
  try {
    await client.request(
      "channels.logout",
      { channel: "whatsapp", accountId },
      { timeoutMs: 20_000 },
    )
  } catch (err) {
    throw mapGatewayLoginError(err)
  }
  logger.info("[im/whatsapp-qr-login] 已解除 WhatsApp 绑定", { accountId })
}
