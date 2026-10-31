/**
 * 连接器 OAuth 待连接会话存储（服务端专用）
 *
 * 用途：连接器「一键授权」（如 GitHub OAuth App）在发起授权 → 用户同意 → 回调之间，
 * 需要把 state 参数与发起时的 workspaceId/connectorId 关联起来。
 *
 * 设计：
 *   - state 即凭证：回调路由（免 RBAC，仿 notification-channels 回调）按 state 反查会话，
 *     从而定位要写入 token 的 workspaceId/connectorId。
 *   - 5 分钟 TTL、单次有效：回调消费后立即删除，防重放；过期自动清理。
 *   - 内存 Map 挂 globalThis：与 notification-channels/store.ts 同款 pattern，
 *     跨 route handler 模块实例共享，避免 dev 下「发起写入的、回调读不到」。
 *   - 不持久化：pending 态无需持久化，重启自然失效（语义合理）。
 */
import "server-only";

export interface ConnectorOAuthSession {
  workspaceId: string;
  connectorId: string;
  /** 发起授权时的登录用户（审计用） */
  userId?: string;
  /** PKCE code_verifier（RFC 7636；requiresPkce 平台在 start 时生成暂存，回调换 token 回传） */
  codeVerifier?: string;
  /** 发起时间（由 startConnectorOAuth 内部填充；调用方无需传入） */
  startedAt?: number;
}

interface ConnectorOAuthStore {
  sessions: Map<string, ConnectorOAuthSession>;
}

declare global {
  var __connectorOAuthStore: ConnectorOAuthStore | undefined;
}

const store = (globalThis.__connectorOAuthStore ??= {
  sessions: new Map<string, ConnectorOAuthSession>(),
});

const TTL_MS = 5 * 60 * 1000; // 5 分钟过期

function cleanupExpired(): void {
  const now = Date.now();
  for (const [state, session] of store.sessions.entries()) {
    if (now - (session.startedAt ?? 0) > TTL_MS) {
      store.sessions.delete(state);
    }
  }
}

/** 发起授权：登记 state → 会话映射，返回 state */
export function startConnectorOAuth(session: ConnectorOAuthSession): string {
  cleanupExpired();
  const state = `co_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  store.sessions.set(state, { ...session, startedAt: Date.now() });
  return state;
}

/**
 * 回调消费：按 state 反查会话（单次有效）。
 * 命中即删除（防重放）；未命中返回 null（授权回调已失效）。
 */
export function consumeConnectorOAuth(state: string): ConnectorOAuthSession | null {
  cleanupExpired();
  const session = store.sessions.get(state);
  if (!session) return null;
  store.sessions.delete(state);
  return session;
}

/** 是否仍处于 pending（前端轮询用；不消费，便于幂等检测） */
export function peekConnectorOAuth(state: string): boolean {
  cleanupExpired();
  return store.sessions.has(state);
}
