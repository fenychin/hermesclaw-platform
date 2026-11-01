/**
 * 连接器 OAuth provider 分发器（服务端专用）
 *
 * 用途：把各家 OAuth 平台（GitHub / Google / Microsoft / Slack / Notion / HubSpot / Zoho）的
 * 「是否配置、构造授权 URL、code 换 token、获取用户信息」统一包装成一份 provider 契约，
 * 供 oauth/start 与 oauth/callback 两个路由按连接器的 registryType 分发复用。
 *
 * 设计：
 *   - 一份 provider 对应一类 registryType（白名单见 lib/connectors/oauth-registry-types.ts）。
 *   - start 路由只需调用 getOAuthProvider(registryType)，拿到 isConfigured + buildAuthorizeUrl。
 *   - callback 路由只需调用 exchangeCodeForToken + getUserInfo，并统一把 access_token
 *     与 refresh_token（若有）连同加密后的字段一起写入 ConnectorSetup。
 */
import "server-only";
import {
  getGitHubOAuthConfig,
  isGitHubOAuthConfigured,
  getGitHubRedirectUri,
  buildGitHubAuthorizeUrl,
  exchangeCodeForToken as exchangeGitHubCodeForToken,
  getGitHubUserInfo,
  type GitHubUserInfo,
  type GitHubTokenInfo,
} from "./github-oauth";
import {
  getGoogleOAuthConfig,
  isGoogleOAuthConfigured,
  getGoogleRedirectUri,
  buildGoogleAuthorizeUrl,
  exchangeCodeForToken as exchangeGoogleCodeForToken,
  getGoogleUserInfo,
  type GoogleUserInfo,
  type GoogleTokenInfo,
} from "./google-oauth";
import {
  getMicrosoftOAuthConfig,
  isMicrosoftOAuthConfigured,
  getMicrosoftRedirectUri,
  buildMicrosoftAuthorizeUrl,
  exchangeCodeForToken as exchangeMicrosoftCodeForToken,
  getMicrosoftUserInfo,
  type MicrosoftUserInfo,
  type MicrosoftTokenInfo,
} from "./microsoft-oauth";
import {
  getZohoOAuthConfig,
  isZohoOAuthConfigured,
  getZohoRedirectUri,
  buildZohoAuthorizeUrl,
  exchangeZohoCodeForToken,
  getZohoUserInfo,
  DEFAULT_ZOHO_CRM_SCOPES,
  DEFAULT_ZOHO_MAIL_SCOPES,
  type ZohoUserInfo,
  type ZohoTokenInfo,
} from "./zoho-oauth";
import {
  getSlackOAuthConfig,
  isSlackOAuthConfigured,
  getSlackRedirectUri,
  buildSlackAuthorizeUrl,
  exchangeCodeForToken as exchangeSlackCodeForToken,
  getSlackUserInfo,
  type SlackUserInfo,
  type SlackTokenInfo,
} from "./slack-oauth";
import {
  getNotionOAuthConfig,
  isNotionOAuthConfigured,
  getNotionRedirectUri,
  buildNotionAuthorizeUrl,
  exchangeCodeForToken as exchangeNotionCodeForToken,
  getNotionUserInfo,
  type NotionTokenInfo,
} from "./notion-oauth";
import {
  getHubSpotOAuthConfig,
  isHubSpotOAuthConfigured,
  getHubSpotRedirectUri,
  buildHubSpotAuthorizeUrl,
  exchangeCodeForToken as exchangeHubSpotCodeForToken,
  getHubSpotUserInfo,
  type HubSpotUserInfo,
  type HubSpotTokenInfo,
} from "./hubspot-oauth";
// 2026-10-30：白名单收拢为前后端共享单一真相源（client-safe 纯常量模块），
// 消除 page.tsx 与本文件双轨维护导致的漂移风险。
import {
  OAUTH_REGISTRY_TYPES,
  isOAuthRegistryType,
  type OAuthRegistryType,
} from "@/lib/connectors/oauth-registry-types";
export { OAUTH_REGISTRY_TYPES, isOAuthRegistryType, type OAuthRegistryType };

/** 用户级凭据 override（Zoho/Slack/Notion/HubSpot：ConnectorSetup 解密出的 Client ID/Secret；Zoho 另有实例级数据中心） */
export interface OAuthCredOverride {
  clientId?: string | null;
  clientSecret?: string | null;
  /** 实例级 accounts 端点（ZOHO_DC 映射），优先于服务端 env 的 ACCOUNTS_URL */
  accountsUrlOverride?: string | null;
}

export interface OAuthTokenInfo {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope: string;
  expiresIn?: number;
}

export interface OAuthUserInfo {
  login?: string;
  email?: string;
  name?: string;
  avatarUrl?: string;
}

export interface OAuthProvider {
  /** 平台显示名（用于成功页 / 文案） */
  displayName: string;
  /** 是否已配置该平台的服务端 OAuth（client id/secret） */
  isConfigured(): boolean;
  /** 计算回调 URL：优先平台 REDIRECT_URI，否则 origin + 连接器回调路径 */
  getRedirectUri(origin: string, connectorId: string): string;
  /** 构造授权链接 */
  buildAuthorizeUrl(params: {
    redirectUri: string;
    state: string;
    scopes?: string;
    /** 用户级凭据 override（仅 Zoho 消费） */
    override?: OAuthCredOverride;
    /** PKCE S256 challenge（requiresPkce 平台消费，如 HubSpot 新应用） */
    codeChallenge?: string;
  }): string;
  /** code 换 access_token（+ refresh_token，视平台而定；PKCE 平台回传 codeVerifier） */
  exchangeCodeForToken(
    code: string,
    redirectUri: string,
    override?: OAuthCredOverride,
    codeVerifier?: string,
  ): Promise<OAuthTokenInfo>;
  /** 该平台是否强制 PKCE（start 路由据此生成 verifier/challenge 并暂存 state 会话） */
  requiresPkce?: boolean;
  /** 获取用户展示信息（失败抛出，由外层兜底） */
  getUserInfo(accessToken: string): Promise<OAuthUserInfo>;
}

function toOAuthUserInfo(
  u:
    | GitHubUserInfo
    | GoogleUserInfo
    | MicrosoftUserInfo
    | ZohoUserInfo
    | SlackUserInfo
    | { workspaceName?: string; email?: string; name?: string }
    | HubSpotUserInfo,
): OAuthUserInfo {
  return {
    login: (u as GitHubUserInfo).login ?? (u as SlackUserInfo).teamName,
    email:
      (u as GoogleUserInfo).email ??
      (u as ZohoUserInfo).email ??
      (u as { email?: string }).email,
    name:
      (u as GitHubUserInfo).name ??
      (u as GoogleUserInfo).name ??
      (u as MicrosoftUserInfo).displayName ??
      (u as ZohoUserInfo).name ??
      (u as SlackUserInfo).userName ??
      (u as { workspaceName?: string }).workspaceName ??
      (u as HubSpotUserInfo).name,
    avatarUrl: (u as GitHubUserInfo).avatarUrl,
  };
}

const GITHUB_PROVIDER: OAuthProvider = {
  displayName: "GitHub",
  isConfigured: isGitHubOAuthConfigured,
  getRedirectUri: getGitHubRedirectUri,
  // 2026-10-31：override 贯通（#027 泛化遗漏收口）——start 与 callback 两条链路
  // 均支持 ConnectorSetup 用户级 Client 凭据（表单填写后无需服务端 env）
  buildAuthorizeUrl: (params) =>
    buildGitHubAuthorizeUrl({
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes,
      override: params.override,
    }),
  async exchangeCodeForToken(code, redirectUri, override) {
    const t: GitHubTokenInfo = await exchangeGitHubCodeForToken(
      code,
      redirectUri,
      override,
    );
    return {
      accessToken: t.accessToken,
      tokenType: t.tokenType,
      scope: t.scope,
    };
  },
  async getUserInfo(accessToken) {
    return toOAuthUserInfo(await getGitHubUserInfo(accessToken));
  },
};

const GOOGLE_PROVIDER: OAuthProvider = {
  displayName: "Gmail",
  isConfigured: isGoogleOAuthConfigured,
  getRedirectUri: getGoogleRedirectUri,
  buildAuthorizeUrl: (params) =>
    buildGoogleAuthorizeUrl({
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes,
      override: params.override,
    }),
  async exchangeCodeForToken(code, redirectUri, override) {
    const t: GoogleTokenInfo = await exchangeGoogleCodeForToken(code, redirectUri, override);
    return {
      accessToken: t.accessToken,
      refreshToken: t.refreshToken,
      tokenType: t.tokenType,
      scope: t.scope,
      expiresIn: t.expiresIn,
    };
  },
  async getUserInfo(accessToken) {
    return toOAuthUserInfo(await getGoogleUserInfo(accessToken));
  },
};

const MICROSOFT_PROVIDER: OAuthProvider = {
  displayName: "Microsoft Graph",
  isConfigured: isMicrosoftOAuthConfigured,
  getRedirectUri: getMicrosoftRedirectUri,
  buildAuthorizeUrl: (params) =>
    buildMicrosoftAuthorizeUrl({
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes,
      override: params.override,
    }),
  async exchangeCodeForToken(code, redirectUri, override) {
    const t: MicrosoftTokenInfo = await exchangeMicrosoftCodeForToken(code, redirectUri, override);
    return {
      accessToken: t.accessToken,
      refreshToken: t.refreshToken,
      tokenType: t.tokenType,
      scope: t.scope,
      expiresIn: t.expiresIn,
    };
  },
  async getUserInfo(accessToken) {
    return toOAuthUserInfo(await getMicrosoftUserInfo(accessToken));
  },
};

/**
 * Zoho provider 工厂：zoho-crm / zoho-mail 共用同一套 env 配置，
 * 仅默认 scope 与展示名不同（Zoho 的 scope 在授权时按次请求，单 Client 可多 scope 集合）。
 * 2026-10-07：支持用户级凭据 override（ConnectorSetup 解密的 Client ID/Secret 优先于服务端 env）
 * —— 服务端未配 env 时用户填 2 个字段即可完成一键授权，Refresh Token 由回调自动换取。
 */
function createZohoProvider(opts: {
  displayName: string;
  defaultScopes: string;
}): OAuthProvider {
  return {
    displayName: opts.displayName,
    isConfigured: isZohoOAuthConfigured,
    getRedirectUri: getZohoRedirectUri,
    buildAuthorizeUrl: (params) =>
      buildZohoAuthorizeUrl({ ...params, defaultScopes: opts.defaultScopes }),
    async exchangeCodeForToken(code, redirectUri, override) {
      const t: ZohoTokenInfo = await exchangeZohoCodeForToken(code, redirectUri, override);
      return {
        accessToken: t.accessToken,
        refreshToken: t.refreshToken,
        tokenType: t.tokenType,
        scope: t.scope,
        expiresIn: t.expiresIn,
      };
    },
    async getUserInfo(accessToken) {
      return toOAuthUserInfo(await getZohoUserInfo(accessToken));
    },
  };
}

const ZOHO_CRM_PROVIDER = createZohoProvider({
  displayName: "Zoho CRM",
  defaultScopes: DEFAULT_ZOHO_CRM_SCOPES,
});

const ZOHO_MAIL_PROVIDER = createZohoProvider({
  displayName: "Zoho Mail",
  defaultScopes: DEFAULT_ZOHO_MAIL_SCOPES,
});

// ─── Slack / Notion / HubSpot（2026-10-30 接入，2026-10-05 Zoho 模式）─────────
// 与 Zoho 同款用户级凭据兜底：服务端 env 未配置时，用户在连接器表单填
// Client ID/Secret 也可一键授权（token 由回调自动换取并加密入库）。

const SLACK_PROVIDER: OAuthProvider = {
  displayName: "Slack",
  isConfigured: isSlackOAuthConfigured,
  getRedirectUri: getSlackRedirectUri,
  buildAuthorizeUrl: (params) =>
    buildSlackAuthorizeUrl({
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes,
      override: params.override,
    }),
  async exchangeCodeForToken(code, redirectUri, override) {
    const t: SlackTokenInfo = await exchangeSlackCodeForToken(code, redirectUri, override);
    return {
      accessToken: t.accessToken,
      tokenType: t.tokenType,
      scope: t.scope,
    };
  },
  async getUserInfo(accessToken) {
    return toOAuthUserInfo(await getSlackUserInfo(accessToken));
  },
};

const NOTION_PROVIDER: OAuthProvider = {
  displayName: "Notion",
  isConfigured: isNotionOAuthConfigured,
  getRedirectUri: getNotionRedirectUri,
  buildAuthorizeUrl: (params) =>
    buildNotionAuthorizeUrl({
      redirectUri: params.redirectUri,
      state: params.state,
      override: params.override,
    }),
  async exchangeCodeForToken(code, redirectUri, override) {
    const t: NotionTokenInfo = await exchangeNotionCodeForToken(code, redirectUri, override);
    return {
      accessToken: t.accessToken,
      tokenType: t.tokenType,
      scope: "notion",
    };
  },
  async getUserInfo(accessToken) {
    return toOAuthUserInfo(await getNotionUserInfo(accessToken));
  },
};

const HUBSPOT_PROVIDER: OAuthProvider = {
  displayName: "HubSpot",
  isConfigured: isHubSpotOAuthConfigured,
  getRedirectUri: getHubSpotRedirectUri,
  // 2026-10-31：HubSpot 新建应用强制 PKCE（实测「缺少 code challenge 参数」）
  requiresPkce: true,
  buildAuthorizeUrl: (params) =>
    buildHubSpotAuthorizeUrl({
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes,
      override: params.override,
      codeChallenge: params.codeChallenge,
    }),
  async exchangeCodeForToken(code, redirectUri, override, codeVerifier) {
    const t: HubSpotTokenInfo = await exchangeHubSpotCodeForToken(
      code,
      redirectUri,
      override,
      codeVerifier,
    );
    return {
      accessToken: t.accessToken,
      refreshToken: t.refreshToken,
      tokenType: t.tokenType,
      scope: "",
      expiresIn: t.expiresIn,
    };
  },
  async getUserInfo(accessToken) {
    return toOAuthUserInfo(await getHubSpotUserInfo(accessToken));
  },
};

const PROVIDERS: Record<OAuthRegistryType, OAuthProvider> = {
  github: GITHUB_PROVIDER,
  gmail: GOOGLE_PROVIDER,
  outlook: MICROSOFT_PROVIDER,
  slack: SLACK_PROVIDER,
  notion: NOTION_PROVIDER,
  hubspot: HUBSPOT_PROVIDER,
  "zoho-crm": ZOHO_CRM_PROVIDER,
  "zoho-mail": ZOHO_MAIL_PROVIDER,
};

/** 按 registryType 取 provider；非 OAuth registryType 抛错（调用方应先校验 isOAuthRegistryType） */
export function getOAuthProvider(registryType: string): OAuthProvider {
  if (!isOAuthRegistryType(registryType)) {
    throw new Error(`未知的 OAuth registryType: ${registryType}`);
  }
  return PROVIDERS[registryType];
}

/** 按 registryType 读取某平台 OAuth 配置（用于向 start 路由返回缺哪个环境变量的提示文案），未配置返回 null */
export function getOAuthConfig(registryType: string) {
  switch (registryType) {
    case "github":
      return getGitHubOAuthConfig();
    case "gmail":
      return getGoogleOAuthConfig();
    case "outlook":
      return getMicrosoftOAuthConfig();
    case "slack":
      return getSlackOAuthConfig();
    case "notion":
      return getNotionOAuthConfig();
    case "hubspot":
      return getHubSpotOAuthConfig();
    case "zoho-crm":
    case "zoho-mail":
      return getZohoOAuthConfig();
    default:
      return null;
  }
}

// ─── 用户级凭据 override（2026-10-07 Zoho 首创，2026-10-30 泛化到 Slack/Notion/HubSpot）
//
// 服务端 env 未配置平台 OAuth 时，允许用户在连接器表单只填 Client ID/Secret
// （Refresh Token 由回调自动换取），实现「填 2 个字段 + 点按钮」的极简授权。

import { prisma } from "@/lib/prisma";
import { decryptCredential } from "@/lib/server/crypto";

/** registryType → ConnectorSetup 加密凭据中的 Client 凭据键名 */
const CRED_OVERRIDE_KEYS: Record<string, { id: string; secret: string }> = {
  "zoho-crm": { id: "ZOHO_CRM_CLIENT_ID", secret: "ZOHO_CRM_CLIENT_SECRET" },
  "zoho-mail": { id: "ZOHO_MAIL_CLIENT_ID", secret: "ZOHO_MAIL_CLIENT_SECRET" },
  slack: { id: "SLACK_CLIENT_ID", secret: "SLACK_CLIENT_SECRET" },
  notion: { id: "NOTION_CLIENT_ID", secret: "NOTION_CLIENT_SECRET" },
  hubspot: { id: "HUBSPOT_CLIENT_ID", secret: "HUBSPOT_CLIENT_SECRET" },
  // 2026-10-31：补 github —— #027 泛化批次遗漏项；此前 github 一键授权仅认服务端 env，
  // 报错文案却引导用户填表单（死路）。补齐后表单路径与回调换 token 链路均可用。
  github: { id: "GITHUB_CLIENT_ID", secret: "GITHUB_CLIENT_SECRET" },
  // 2026-11-01：补 gmail / outlook —— #031 执行器落地时未同步 override 通道（同 #033 github 型遗漏）；
  //   注意模板表单历史键名（GMAIL_OAUTH_* / MS_GRAPH_*）与代码读取名（GOOGLE_OAUTH_* / MS_AUTH_*）曾错位，模板一并纠偏
  gmail: { id: "GOOGLE_OAUTH_CLIENT_ID", secret: "GOOGLE_OAUTH_CLIENT_SECRET" },
  outlook: { id: "MS_AUTH_CLIENT_ID", secret: "MS_AUTH_CLIENT_SECRET" },
};

/** ZOHO_DC 值 → accounts 端点（COM=国际版 / 其他或空=中国版 zoho.com.cn）。
 *  2026-10-30 导出：zoho-mail-connector 执行器推导 Mail API 域名复用同一映射（单一真相源）。 */
export function mapZohoDcToAccountsUrl(dc: string | undefined): string {
  return dc?.trim().toUpperCase() === "COM"
    ? "https://accounts.zoho.com"
    : "https://accounts.zoho.com.cn";
}

/**
 * 从 ConnectorSetup 读取用户已保存的平台 Client 凭据（解密）。
 * Zoho 额外读取实例级数据中心（ZOHO_DC：CN=中国版默认 / COM=国际版，
 * 实现国际版与中国区全打通）。无记录 / 无凭据 / 该平台不支持 override
 * → 返回 {}（调用方回退服务端 env）。
 *
 * 2026-10-30 由 getZohoUserCredentialsOverride 泛化更名，行为对 Zoho 完全兼容。
 */
export async function getUserCredentialOverride(
  workspaceId: string,
  connectorId: string,
  registryType: string,
): Promise<OAuthCredOverride> {
  const keys = CRED_OVERRIDE_KEYS[registryType];
  if (!keys) return {};
  try {
    const setup = await prisma.connectorSetup.findUnique({
      where: { workspaceId_connectorId: { workspaceId, connectorId } },
      select: { encryptedCredentials: true },
    });
    if (!setup?.encryptedCredentials) return {};
    const encrypted = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
    const encId = encrypted[keys.id];
    const encSecret = encrypted[keys.secret];
    if (!encId || !encSecret) return {};
    const [clientId, clientSecret] = await Promise.all([
      decryptCredential(encId),
      decryptCredential(encSecret),
    ]);
    // ZOHO_DC 与其他字段一样被加密存储（setup 统一加密），读取后必须解密再判断，
    // 否则拿密文匹配 "COM" 永远失败 → 回退错误数据中心（2026-10-07 生产实证）
    let accountsUrlOverride: string | null = null;
    if (registryType === "zoho-crm" || registryType === "zoho-mail") {
      const encDc = encrypted["ZOHO_DC"];
      if (encDc) {
        const dc = await decryptCredential(encDc).catch(() => "");
        accountsUrlOverride = dc ? mapZohoDcToAccountsUrl(dc) : null;
      }
    }
    return {
      clientId,
      clientSecret,
      accountsUrlOverride,
    };
  } catch {
    // 凭据读取/解密失败一律静默回退服务端 env（不让辅助路径阻断主流程）
    return {};
  }
}

/** @deprecated 2026-10-30 更名为 getUserCredentialOverride（Zoho 行为不变），保留导出一个过渡期 */
export const getZohoUserCredentialsOverride = getUserCredentialOverride;
