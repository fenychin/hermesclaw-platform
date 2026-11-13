/**
 * 通知渠道状态存储（v3.00.20.02-beta）
 *
 * 用途：自动化页面顶部"通知渠道"状态条 + 创建表单选择 IM/邮件/Webhook 渠道
 *
 * 设计说明：
 *   - connected 态持久化到 WorkspaceSettings.notificationChannels（JSON），重启服务无需重连
 *   - pending 态（扫码授权中间态）持久化到 WorkspaceSettings.notificationPendingChannels
 *     —— 蓝绿/多实例部署下，发起授权（connect）与扫码回调（callback/scan-confirm）、
 *     轮询（poll）可能落到不同实例；纯内存 pending 会导致跨实例 state/token 反查失败
 *     （表现为"授权回调已失效，请刷新后重新发起连接"）。写穿透 DB 后由
 *     ensurePendingLoaded 跨实例恢复，TTL 语义不变（仍 5 分钟过期）。
 *   - 内存 Map 做运行时缓存；读路径走 ensureLoaded/ensurePendingLoaded（懒加载），写路径写穿透
 *   - IM（飞书/微信）连接流程：发起 → 返回二维码 → 轮询 → 扫码授权成功
 *   - 邮件连接流程：发起 → 返回魔法链接 token → 验证 token → 连接成功
 *   - Webhook：直接保存目标 URL 即可
 */

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  isFeishuOAuthConfigured,
  buildFeishuAuthorizeUrl,
  getFeishuRedirectUri,
} from "./feishu-oauth";
import {
  isWecomOAuthConfigured,
  buildWecomAuthorizeUrl,
  getWecomRedirectUri,
} from "./wecom-oauth";

export type NotificationChannelType = "email" | "webhook" | "feishu" | "wecom" | "openclaw";

export type ChannelStatus = "disconnected" | "pending" | "connected";

export interface ChannelBinding {
  type: NotificationChannelType;
  status: ChannelStatus;
  /** IM / email 渠道的展示信息 */
  displayName?: string;
  /** 邮箱地址（email 类型） */
  email?: string;
  /** Webhook URL（webhook 类型） */
  webhookUrl?: string;
  /** OpenClaw 渠道投递目标（chat id / 手机号 / 邮箱等，openclaw 类型） */
  channelTarget?: string;
  /** 绑定的 IM 群/账号 ID（feishu/wecom 类型） */
  externalId?: string;
  /** 飞书 OAuth：授权用户 open_id（IM v1 发私聊消息用 receive_id） */
  openId?: string;
  /** 飞书 OAuth：user_access_token（服务端持久化，勿泄漏到客户端） */
  accessToken?: string;
  /** 飞书 OAuth：refresh_token */
  refreshToken?: string;
  /** 授权用户姓名（展示用） */
  userName?: string;
  /** 连接时间 */
  connectedAt?: string;
  /** 发起连接时的时间（pending 状态） */
  pendingStartedAt?: string;
  /** IM/email pending 时的 token（用于校验扫码/验证邮件） */
  pendingToken?: string;
}

interface PendingSession {
  type: NotificationChannelType;
  startedAt: number;
  /** IM 二维码内容（前端渲染为 QR） */
  qrPayload?: string;
  /** IM 扫码确认 token（手机确认页携带，校验后标记 connected） */
  scanToken?: string;
  /** 邮件验证 token（前端跳转到"邮箱登录页"时携带） */
  verifyToken?: string;
  /** 真实 IM OAuth 的 state 参数（回调时反查 pending 会话） */
  state?: string;
  /** 发起扫码的登录用户（OAuth 成功后自动激活该用户与授权账号的 ImUserBinding） */
  initiatorUserId?: string;
  initiatorRole?: string;
}

/**
 * 状态存储挂在 globalThis —— Next dev 下 lib 模块可能被不同 route handler 各加载一份实例，
 * 模块级 new Map() 会导致"扫码确认写入的 connected，list 接口读不到"（connect/poll 一组、list 一组）。
 * 挂 globalThis 让所有模块实例引用同一对 Map（与 Prisma client 单例同款 pattern）；
 * 生产构建单 bundle 本就共享，此写法无副作用。
 */
interface NcStore {
  bindings: Map<string, ChannelBinding>;
  pending: Map<string, PendingSession>;
  /** 已从 DB 加载过的 workspace（懒加载一次，跨模块实例共享，防重复加载覆盖内存新值） */
  loadedWorkspaces: Set<string>;
  /** pending 会话已从 DB 恢复过的 workspace（跨实例/重启后按需恢复） */
  pendingLoadedWorkspaces: Set<string>;
}

declare global {
  var __notificationChannelStore: NcStore | undefined;
}

const ncStore = (globalThis.__notificationChannelStore ??= {
  bindings: new Map<string, ChannelBinding>(),
  pending: new Map<string, PendingSession>(),
  loadedWorkspaces: new Set<string>(),
  pendingLoadedWorkspaces: new Set<string>(),
});

/** 单 workspace 绑定表（跨模块实例共享） */
const bindings = ncStore.bindings;
/** 单 workspace 待连接会话（pending 状态期间的临时数据，跨模块实例共享） */
const pending = ncStore.pending;

const TTL_MS = 5 * 60 * 1000; // 5 分钟过期

const CHANNEL_TYPES = ["email", "webhook", "feishu", "wecom", "openclaw"] as const;

function key(workspaceId: string, type: NotificationChannelType): string {
  return `${workspaceId}::${type}`;
}

function makeId(): string {
  return `nc_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** 获取渠道绑定状态 */
export function getBinding(workspaceId: string, type: NotificationChannelType): ChannelBinding {
  return (
    bindings.get(key(workspaceId, type)) ?? {
      type,
      status: "disconnected",
    }
  );
}

/** 列出当前 workspace 所有渠道 */
export function listBindings(workspaceId: string): ChannelBinding[] {
  return (["email", "webhook", "feishu", "wecom", "openclaw"] as NotificationChannelType[]).map((t) =>
    getBinding(workspaceId, t),
  );
}

/** 发起连接（IM/email）
 *
 * IM（飞书/企微）的 qrPayload 分两种：
 *   - 飞书（已配置 FEISHU_APP_ID/FEISHU_APP_SECRET）：二维码指向飞书开放平台官方授权页
 *     （authen/v1/authorize），用户用飞书 App 扫码 → 飞书内确认授权 → 重定向回 /callback 回调路由，
 *     回调路由用 code 换 user_access_token → completeImOAuth 标记 connected。
 *   - 企微 / 飞书（未配置 OAuth）：降级为本应用自建扫码确认页（/scan-confirm），
 *     手机扫码 → 打开确认页 → 点"确认授权" → confirmScan 标记 connected。
 * 自建确认页形成完整兜底闭环，避免未配置 OAuth 时伪造官方 URL 手机打开 404。
 */
export function startConnect(
  workspaceId: string,
  type: NotificationChannelType,
  origin: string,
  initiator?: { userId: string; role: string },
): { session: PendingSession; binding: ChannelBinding } {
  // 清理已过期的 pending
  cleanupExpired(workspaceId);
  const session: PendingSession = {
    type,
    startedAt: Date.now(),
    initiatorUserId: initiator?.userId,
    initiatorRole: initiator?.role,
  };
  if (type === "feishu" && isFeishuOAuthConfigured()) {
    // 真实飞书 OAuth：二维码指向飞书官方授权页，state 用于回调时反查 pending 会话
    const state = makeId();
    const redirectUri = getFeishuRedirectUri(origin);
    session.state = state;
    session.scanToken = state;
    session.qrPayload = buildFeishuAuthorizeUrl({ redirectUri, state });
  } else if (type === "wecom" && isWecomOAuthConfigured()) {
    // 真实企业微信 OAuth：二维码指向企微官方扫码登录页（qrConnect）
    const state = makeId();
    const redirectUri = getWecomRedirectUri(origin);
    session.state = state;
    session.scanToken = state;
    session.qrPayload = buildWecomAuthorizeUrl({ redirectUri, state });
  } else if (type === "feishu" || type === "wecom") {
    // IM：QR 指向本应用扫码确认页（origin 由调用方按请求头构造，手机需可访问）
    session.scanToken = makeId();
    session.qrPayload = `${origin}/api/notification-channels/${type}/scan-confirm?token=${session.scanToken}`;
  } else if (type === "email") {
    // 邮件：生成验证 token（前端拼接"魔法链接"）
    session.verifyToken = makeId();
  }
  pending.set(key(workspaceId, type), session);
  const binding: ChannelBinding = {
    type,
    status: "pending",
    pendingStartedAt: new Date(session.startedAt).toISOString(),
    pendingToken: session.verifyToken,
  };
  bindings.set(key(workspaceId, type), binding);
  // 蓝绿/多实例：pending 写穿透 DB，扫码回调/轮询落到其它实例时可恢复（异步不阻塞）
  persistPending(workspaceId);
  return { session, binding };
}

/** 轮询 IM 扫码状态
 *
 * pending 会话仍在（未确认/未过期）→ pending；
 * 会话已被 confirmScan 消费（connected）或已过期（disconnected）→ 返回 binding 真实状态。
 *
 * 注意：本函数需先同步读取，因此跨实例恢复走"已加载则跳过"的快速路径；
 * poll 路由在调用前应先 await ensurePendingLoaded 以覆盖蓝绿跨实例场景。
 */
export function pollPending(workspaceId: string, type: NotificationChannelType): {
  status: ChannelStatus;
  binding: ChannelBinding;
} {
  cleanupExpired(workspaceId);
  const session = pending.get(key(workspaceId, type));
  const current = getBinding(workspaceId, type);
  if (!session) {
    return { status: current.status, binding: current };
  }
  return { status: "pending", binding: current };
}

/** 恢复本实例内存中缺失的 pending 会话（workspaceId 已知场景，如 poll / email verify） */
export async function restorePending(workspaceId: string): Promise<void> {
  if (pendingLoadedWorkspaces.has(workspaceId)) return;
  pendingLoadedWorkspaces.add(workspaceId);
  await loadPendingFromDb(workspaceId);
}

/**
 * 跨实例全量恢复 pending 会话（无 workspace 上下文场景，如 OAuth 回调 / 扫码确认页）。
 *
 * 回调路由只有 code+state，state 反查依赖内存 pending；若扫码回调落到与发起授权
 * 不同的实例（蓝绿 failover / 多副本负载均衡），必须先从 DB 把各 workspace 的
 * pending 会话合并进内存，否则 state 反查必然失败。
 * DB 查询按 notificationPendingChannels 非空过滤 + TTL 过滤，正常只有个位数行。
 */
export async function restoreAllPending(): Promise<void> {
  try {
    const rows = await prisma.workspaceSettings.findMany({
      where: { notificationPendingChannels: { not: null } },
      select: { workspaceId: true, notificationPendingChannels: true },
    });
    if (rows.length === 0) return;
    const now = Date.now();
    for (const row of rows) {
      if (!row.notificationPendingChannels) continue;
      let parsed: Record<string, { session?: PendingSession; binding?: ChannelBinding }>;
      try {
        parsed = JSON.parse(row.notificationPendingChannels);
      } catch {
        continue;
      }
      mergePendingEntries(row.workspaceId, parsed, now);
    }
  } catch (err) {
    logger.warn("[notification-channels] pending 全量恢复失败", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** 从 DB 读取单 workspace 的 pending 会话并写入内存（过期残留回写清理） */
async function loadPendingFromDb(workspaceId: string): Promise<void> {
  try {
    const settings = await prisma.workspaceSettings.findUnique({
      where: { workspaceId },
      select: { notificationPendingChannels: true },
    });
    const raw = settings?.notificationPendingChannels;
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { session?: PendingSession; binding?: ChannelBinding }>;
    const hasValid = mergePendingEntries(workspaceId, parsed, Date.now());
    if (!hasValid) {
      // 全部过期：顺手清掉 DB 里的残留，避免无限累积
      persistPending(workspaceId);
    }
  } catch (err) {
    logger.warn("[notification-channels] pending DB 加载失败", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 把 DB 反序列化出的 pending 条目合并进内存（只恢复未过期的；内存已有的不覆盖
 * ——本实例发起的会话权威性高于 DB 快照）。返回是否存在有效条目。
 */
function mergePendingEntries(
  workspaceId: string,
  parsed: Record<string, { session?: PendingSession; binding?: ChannelBinding }>,
  now: number
): boolean {
  let hasValid = false;
  for (const [type, entry] of Object.entries(parsed)) {
    if (!(CHANNEL_TYPES as readonly string[]).includes(type)) continue;
    const s = entry?.session;
    if (!s || typeof s.startedAt !== "number") continue;
    if (now - s.startedAt > TTL_MS) continue; // 过期残留不恢复（TTL 语义与内存一致）
    hasValid = true;
    const k = key(workspaceId, type as NotificationChannelType);
    if (!pending.has(k)) {
      pending.set(k, s);
      if (entry.binding) bindings.set(k, entry.binding);
    }
  }
  return hasValid;
}

/** IM 扫码确认（手机确认页调用）：按 token 反查 pending 会话（手机无 workspace 会话）→ 标记 connected */
export function confirmScan(type: NotificationChannelType, token: string): ChannelBinding {
  if (type !== "feishu" && type !== "wecom") {
    throw new Error("confirmScan 仅支持 IM 类型");
  }
  // token 即凭证：反查匹配的 pending 会话（key 格式 `${workspaceId}::${type}`）
  let matchedWorkspaceId: string | null = null;
  for (const [k, session] of pending.entries()) {
    if (k.endsWith(`::${type}`) && session.scanToken === token) {
      matchedWorkspaceId = k.split("::")[0];
      break;
    }
  }
  if (!matchedWorkspaceId) {
    throw new Error("二维码已失效，请刷新后重新扫码");
  }
  const binding: ChannelBinding = {
    type,
    status: "connected",
    displayName: type === "feishu" ? "飞书" : "企业微信",
    externalId: `im_${type}_${token}`,
    connectedAt: new Date().toISOString(),
  };
  bindings.set(key(matchedWorkspaceId, type), binding);
  pending.delete(key(matchedWorkspaceId, type));
  persist(matchedWorkspaceId);
  // 同步清理 DB 中的 pending 会话（内存已删，序列化即清空该渠道条目）
  persistPending(matchedWorkspaceId);
  return binding;
}

/** 真实 IM OAuth 回调完成（飞书回调路由调用）：按 state 反查 pending 会话 → 标记 connected 并持久化 token/open_id */
export function completeImOAuth(
  type: NotificationChannelType,
  state: string,
  info: {
    openId: string;
    accessToken: string;
    refreshToken?: string;
    name?: string;
  },
): ChannelBinding & {
  workspaceId: string;
  initiatorUserId: string | null;
  initiatorRole: string | null;
} {
  if (type !== "feishu" && type !== "wecom") {
    throw new Error("completeImOAuth 仅支持 IM 类型");
  }
  // state 即凭证：反查匹配的 pending 会话（key 格式 `${workspaceId}::${type}`）
  let matchedWorkspaceId: string | null = null;
  let initiatorUserId: string | null = null;
  let initiatorRole: string | null = null;
  for (const [k, session] of pending.entries()) {
    if (k.endsWith(`::${type}`) && session.state === state) {
      matchedWorkspaceId = k.split("::")[0];
      initiatorUserId = session.initiatorUserId ?? null;
      initiatorRole = session.initiatorRole ?? null;
      break;
    }
  }
  if (!matchedWorkspaceId) {
    throw new Error("授权回调已失效，请刷新后重新发起连接");
  }
  const binding: ChannelBinding = {
    type,
    status: "connected",
    displayName: info.name || (type === "feishu" ? "飞书" : "企业微信"),
    externalId: info.openId,
    openId: info.openId,
    accessToken: info.accessToken,
    refreshToken: info.refreshToken,
    userName: info.name,
    connectedAt: new Date().toISOString(),
  };
  bindings.set(key(matchedWorkspaceId, type), binding);
  pending.delete(key(matchedWorkspaceId, type));
  persist(matchedWorkspaceId);
  // 同步清理 DB 中的 pending 会话（内存已删，序列化即清空该渠道条目）
  persistPending(matchedWorkspaceId);
  return { ...binding, workspaceId: matchedWorkspaceId, initiatorUserId, initiatorRole };
}

/** 邮件 token 验证 */
export function verifyEmail(
  workspaceId: string,
  type: NotificationChannelType,
  token: string,
  email: string,
): ChannelBinding {
  if (type !== "email") {
    throw new Error("verifyEmail 仅支持 email 类型");
  }
  const session = pending.get(key(workspaceId, type));
  if (!session || session.verifyToken !== token) {
    throw new Error("验证链接已失效或不存在");
  }
  const binding: ChannelBinding = {
    type,
    status: "connected",
    email,
    displayName: email,
    connectedAt: new Date().toISOString(),
  };
  bindings.set(key(workspaceId, type), binding);
  pending.delete(key(workspaceId, type));
  persist(workspaceId);
  return binding;
}

/** Webhook：直接保存 URL */
export function saveWebhook(workspaceId: string, url: string): ChannelBinding {
  const binding: ChannelBinding = {
    type: "webhook",
    status: "connected",
    webhookUrl: url,
    displayName: url,
    connectedAt: new Date().toISOString(),
  };
  bindings.set(key(workspaceId, "webhook"), binding);
  persist(workspaceId);
  // v3.00.25 闭环修复：dispatchWebhook 读取的是 WorkspaceSettings.webhookUrl，
  // 此前只写通知渠道 store，导致「UI 显示已连接、执行分发报未配置」的断环。
  // 双写保证用户在自动化页面连接的 webhook 真正进入分发链路。
  void prisma.workspaceSettings
    .upsert({
      where: { workspaceId },
      update: { webhookUrl: url },
      create: { workspaceId, webhookUrl: url },
    })
    .catch((err: unknown) => {
      logger.warn("[notification-channels] webhookUrl 同步 WorkspaceSettings 失败", {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  return binding;
}

/**
 * 归一化 WhatsApp 投递目标为 E.164（带 + 的完整国际格式），返回 null 表示无法归一化。
 *
 * 根因（v3.00.27 用户投诉：WhatsApp 已接入但收不到自动化任务）：OpenClaw WhatsApp
 * 网关按纯数字构建 JID（<digits>@s.whatsapp.net），缺国家区号的目标（如本机号
 * 18578793222）会被拼成 18578793222@s.whatsapp.net（美国号码）投递失败，且 WS RPC
 * 仍返回成功——静默丢失。规则：
 *   - 已带 + → 校验 E.164 后原样通过（信任用户输入的完整国际格式）
 *   - 纯数字且与已接入账号自身号码一致（缺 +，或本机号缺区号两种形态）→ 归一化为账号号码
 *   - 其余纯数字（发给第三方号码但缺区号）→ 无法推断区号，返回 null 由调用方明确拒绝
 */
export function normalizeWhatsappTarget(
  raw: string,
  accountPhone: string | null | undefined,
): string | null {
  const target = raw.replace(/[\s\-().]/g, "");
  if (target.startsWith("+")) {
    return /^\+[1-9]\d{6,14}$/.test(target) ? target : null;
  }
  if (!/^[1-9]\d{6,14}$/.test(target)) return null;
  const accountDigits = (accountPhone ?? "").replace(/\D/g, "");
  // endsWith 同时覆盖两种形态：完整国际数字串缺 +（target === accountDigits）
  // 与本机号缺区号（target 是 accountDigits 去掉国家区号的尾巴）
  if (accountDigits && accountDigits.endsWith(target)) {
    return `+${accountDigits}`;
  }
  return null;
}

/**
 * OpenClaw：保存渠道投递配置（渠道类型 + 投递目标）。
 *
 * 与 webhook 同款「直接保存即连接」模式：配置存在 Gateway 侧凭据经 SecretRef 管理，
 * workspace 侧只记投递目标。channel 取 OpenClaw ChannelType（telegram/whatsapp/discord 等），
 * target 为该渠道下的接收方（chat id / 手机号 / 邮箱地址等），发送时透传给 sendMessage。
 */
export function saveOpenClaw(
  workspaceId: string,
  channel: string,
  target: string,
): ChannelBinding {
  const binding: ChannelBinding = {
    type: "openclaw",
    status: "connected",
    externalId: channel,
    channelTarget: target,
    displayName: `${channel} → ${target}`,
    connectedAt: new Date().toISOString(),
  };
  bindings.set(key(workspaceId, "openclaw"), binding);
  persist(workspaceId);
  return binding;
}

/** 断开连接 */
export function disconnect(workspaceId: string, type: NotificationChannelType): ChannelBinding {
  const previous = getBinding(workspaceId, type);
  pending.delete(key(workspaceId, type));
  const binding: ChannelBinding = { type, status: "disconnected" };
  bindings.set(key(workspaceId, type), binding);
  persist(workspaceId);
  persistPending(workspaceId);
  // v3.00.25 闭环配套：webhook 断开时同步清理 WorkspaceSettings.webhookUrl。
  // 仅当该列的值与本渠道此前保存的 URL 一致时才清空，避免误删管理员在其他入口配置的 URL。
  if (type === "webhook" && previous.webhookUrl) {
    void prisma.workspaceSettings
      .findUnique({
        where: { workspaceId },
        select: { webhookUrl: true },
      })
      .then((settings) => {
        if (settings?.webhookUrl && settings.webhookUrl === previous.webhookUrl) {
          return prisma.workspaceSettings.update({
            where: { workspaceId },
            data: { webhookUrl: null },
          });
        }
        return null;
      })
      .catch((err: unknown) => {
        logger.warn("[notification-channels] webhookUrl 清理失败", {
          workspaceId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }
  return binding;
}

// ============================================================
// 持久化（WorkspaceSettings.notificationChannels JSON 列）
// ============================================================

/** 已从 DB 加载过的 workspace（懒加载一次，进程生命周期内，跨模块实例共享） */
const loadedWorkspaces = ncStore.loadedWorkspaces;
/** pending 会话已从 DB 恢复过的 workspace（跨实例/重启后按需恢复一次） */
const pendingLoadedWorkspaces = ncStore.pendingLoadedWorkspaces;

/** 从 DB 读取 connected 态绑定并写入内存（不检查 loadedWorkspaces，由调用方决定时机） */
async function loadFromDb(workspaceId: string): Promise<void> {
  try {
    const settings = await prisma.workspaceSettings.findUnique({
      where: { workspaceId },
      select: { notificationChannels: true },
    });
    const raw = settings?.notificationChannels;
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ChannelBinding>;
    const valid = new Set<NotificationChannelType>();
    for (const [type, b] of Object.entries(parsed)) {
      // 只恢复 connected 态；pending 是临时会话（TTL 5 分钟）不持久化
      if (b?.status === "connected" && (CHANNEL_TYPES as readonly string[]).includes(type)) {
        bindings.set(key(workspaceId, type as NotificationChannelType), b);
        valid.add(type as NotificationChannelType);
      }
    }
    // 反向同步：DB 已断开（可能在另一实例操作）时清除本实例的 connected 残留。
    // 60s 内的新连接视为「写穿透尚未落库」的竞态窗口，不被旧快照覆盖。
    for (const t of CHANNEL_TYPES as readonly NotificationChannelType[]) {
      const cur = bindings.get(key(workspaceId, t));
      if (cur?.status !== "connected" || valid.has(t)) continue;
      const connectedAt = cur.connectedAt ? Date.parse(cur.connectedAt) : NaN;
      const isFresh = Number.isFinite(connectedAt) && Date.now() - connectedAt < 60_000;
      if (!isFresh) bindings.delete(key(workspaceId, t));
    }
  } catch (err) {
    logger.warn("[notification-channels] DB 加载失败，回退内存态", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 从 DB 加载 connected 态绑定到内存（幂等）。
 * 读路径入口（list route / dispatchEmail）先调用本函数，
 * 保证冷启动后 getBinding/listBindings 拿到的是持久化状态。
 *
 * 额外处理：过期 pending 残留。曾出现"用户发起一次未完成的重新授权（startConnect），
 * pending 会话过期后 list 仍返回 pending，前端一直转圈"的问题。
 * 这里在已加载过的情况下，若清理了过期 pending，则重新从 DB 恢复 connected
 * （用户曾授权成功的绑定不应因一次未完成的重新授权而丢失）。
 */
export async function ensureLoaded(workspaceId: string): Promise<void> {
  cleanupExpired(workspaceId);
  // 2026-11-06 修复（生产事故：定时任务 successCount=0，报「workspace 未配置
  // feishuWebhookUrl/webhookUrl」）：此前 loadedWorkspaces 命中即直接返回，内存态
  // 一旦在该工作区完成飞书扫码授权之前被加载过（或授权回调落到另一实例），本实例
  // 会永久停留在 disconnected，后续推送全部被降级/丢弃。读路径改为每次回读 DB
  // （单行索引查询），内存只作为 pending 会话的运行时缓存。
  loadedWorkspaces.add(workspaceId);
  await loadFromDb(workspaceId);
}

/** 序列化当前 workspace 的 connected 态绑定 */
function serializeConnected(workspaceId: string): string {
  const out: Record<string, ChannelBinding> = {};
  for (const t of CHANNEL_TYPES) {
    const b = bindings.get(key(workspaceId, t));
    if (b?.status === "connected") out[t] = b;
  }
  return JSON.stringify(out);
}

/**
 * 写穿透：connected 态全量序列化回 WorkspaceSettings（fire-and-forget）。
 * 失败只记日志——内存态仍是权威运行时状态，下次写操作会再尝试同步。
 */
function persist(workspaceId: string): void {
  const serialized = serializeConnected(workspaceId);
  void prisma.workspaceSettings
    .upsert({
      where: { workspaceId },
      update: { notificationChannels: serialized },
      create: { workspaceId, notificationChannels: serialized },
    })
    .catch((err: unknown) => {
      logger.warn("[notification-channels] DB 持久化失败", {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
}

/** 清理过期 pending；返回本次是否清理了任何会话（供 ensureLoaded 决定是否回读 DB 恢复） */
function cleanupExpired(workspaceId: string): boolean {
  let cleaned = false;
  const now = Date.now();
  for (const [k, s] of pending.entries()) {
    if (!k.startsWith(`${workspaceId}::`)) continue;
    if (now - s.startedAt > TTL_MS) {
      pending.delete(k);
      cleaned = true;
      // 把 binding 退回 disconnected
      const type = k.split("::")[1] as NotificationChannelType;
      const current = bindings.get(k);
      if (current?.status === "pending") {
        bindings.set(k, { type, status: "disconnected" });
      }
    }
  }
  return cleaned;
}

/**
 * pending 会话写穿透：序列化当前 workspace 全部未过期 pending 到
 * WorkspaceSettings.notificationPendingChannels（fire-and-forget）。
 *
 * 与 connected 态 persist 同款容错：失败只记日志——内存态仍是本实例权威，
 * 下次 startConnect/disconnect 等写操作会再尝试同步。
 * 逐 workspace 全量覆盖写，最后一个写者胜；pending 本就是单渠道短时会话
 * （同一 workspace 同渠道并发授权极罕见），可接受。
 */
function persistPending(workspaceId: string): void {
  const now = Date.now();
  const out: Record<string, { session: PendingSession; binding: ChannelBinding }> = {};
  for (const [k, s] of pending.entries()) {
    if (!k.startsWith(`${workspaceId}::`)) continue;
    if (now - s.startedAt > TTL_MS) continue;
    const type = k.split("::")[1];
    const b = bindings.get(k);
    if (type && b) out[type] = { session: s, binding: b };
  }
  const serialized = JSON.stringify(out);
  void prisma.workspaceSettings
    .upsert({
      where: { workspaceId },
      update: { notificationPendingChannels: serialized },
      create: { workspaceId, notificationPendingChannels: serialized },
    })
    .catch((err: unknown) => {
      logger.warn("[notification-channels] pending DB 持久化失败", {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
}
