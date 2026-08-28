/* eslint-disable @typescript-eslint/no-explicit-any */
import { exec, spawn } from "child_process";
import { promisify } from "util";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { logger } from "@/lib/logger";
import { decryptCredential } from "@/lib/server/crypto";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";
import { ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import { checkSsrf } from "@orrix/agent-os/adapter/browser";

const execAsync = promisify(exec);

/** spawn 包装 — 参数数组执行，杜绝 shell 命令注入 */
function spawnAsync(
  cmd: string,
  args: string[],
  maxBuffer = 10 * 1024 * 1024,
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBuffer) {
        child.kill();
        reject(new Error(`stdout maxBuffer exceeded (${size} > ${maxBuffer})`));
        return;
      }
      chunks.push(chunk);
    });
    let errMsg = "";
    child.stderr.on("data", (chunk: Buffer) => {
      errMsg += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout: Buffer.concat(chunks).toString("utf-8") });
      } else {
        reject(new Error(errMsg || `进程退出码 ${code}`));
      }
    });
  });
}

export interface FetchExternalUrlInput {
  url: string;
  workspaceId?: string;
  connectorId?: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface SearchDuckDuckGoInput {
  query: string;
  workspaceId?: string;
  connectorId?: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface FetchGitHubRawFallbackInput {
  owner: string;
  repo: string;
  branch?: string;
  path?: string;
  workspaceId?: string;
  connectorId?: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface GitHubFetchRepoInput {
  connectorId: string;
  workspaceId: string;
  repoOwner: string;
  repoName: string;
  branch?: string;
  path?: string;
  /**
   * M11.2 #3：连接器执行租约（AGENTS §3.4 契约）。
   * 传入后将透传 taskId / workflowRunId / idempotencyKey / traceId 到 ActionReceipt。
   * 不传则用占位值（旧调用方保持向后兼容；M11.3+ 全量迁移为 ConnectorLease 路径）。
   */
  lease?: ConnectorLease;
  /** M11.2 #3：与 lease 等价的 idempotencyKey（chat 路由等非 lease 调用方使用）。 */
  idempotencyKey?: string;
  /** M11.2 #3：调用方指定的 workflowRunId（chat 路由等非 lease 调用方使用）。 */
  workflowRunId?: string;
}

interface StoreConnectorReceiptInput {
  workspaceId: string;
  connectorId: string;
  taskId: string;
  workflowRunId: string;
  idempotencyKey: string;
  traceId?: string;
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeConnectorReceipt(input: StoreConnectorReceiptInput): Promise<void> {
  try {
    await storeReceipt({
      receiptId: `rcpt-${input.connectorId}-${crypto.randomUUID()}`,
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey,
      outcome: input.outcome,
      executedAt: new Date().toISOString(),
      response: input.response,
      errorCode: input.errorCode,
      failureReason: input.failureReason,
      workspaceId: input.workspaceId,
      traceId: input.traceId,
      compensationStrategy: input.compensationStrategy,
      version: ACTION_RECEIPT_VERSION,
    });
  } catch (err) {
    // 回执写入不得阻断主链路
    console.warn(`[github-connector] ActionReceipt 存库失败 (${input.connectorId}):`, err);
  }
}

/** 解析 GitHub URL 得到 owner, repo, branch, path */
export function parseGitHubUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.hostname !== "github.com") return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1];
    let branch = "main";
    let path = "";

    // 格式如: /owner/repo/tree/branch/path...
    if (parts[2] === "tree" && parts[3]) {
      branch = parts[3];
      path = parts.slice(4).join("/");
    } else if (parts[2] === "blob" && parts[3]) {
      branch = parts[3];
      path = parts.slice(4).join("/");
    }
    return { owner, repo, branch, path };
  } catch {
    return null;
  }
}

/** 调用真实 GitHub API 拉取内容 */
export async function fetchGitHubRepoContents(input: GitHubFetchRepoInput) {
  const { connectorId, workspaceId, repoOwner, repoName, branch = "main", path = "", lease, idempotencyKey, workflowRunId } = input;

  // 1. 尝试从 DB 读取已配置的真实 GitHub token
  const connector = await prisma.connector.findFirst({
    where: { 
      workspaceId,
      OR: [
        { id: connectorId },
        { name: { contains: "GitHub", mode: "insensitive" } }
      ]
    },
  });

  let token: string | null = null;
  // 优先从加密 ConnectorSetup 读取 OAuth/PAT token（OAuth App 一键授权写入）
  if (connector) {
    try {
      const setup = await prisma.connectorSetup.findUnique({
        where: {
          workspaceId_connectorId: { workspaceId, connectorId: connector.id },
        },
      });
      if (setup?.encryptedCredentials) {
        const creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
        if (creds.accessToken) token = await decryptCredential(creds.accessToken);
      }
    } catch {
      // 解密失败降级到下方明文 config
    }
  }
  // 兜底：兼容旧的明文 config.accessToken
  if (!token && connector && connector.config) {
    const config = connector.config as Record<string, any>;
    token = config?.accessToken || null;
  }

  // 2. 构建 GitHub API URL
  const apiUrl = `https://api.github.com/repos/${repoOwner}/${repoName}/contents/${path}?ref=${branch}`;
  
  const headers: Record<string, string> = {
    "Accept": "application/vnd.github.v3+json",
    "User-Agent": "ORRIX-Workspace-App",
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(apiUrl, {
    headers,
    signal: AbortSignal.timeout(12000), // 12秒超时
  });

  if (!res.ok) {
    throw new Error(`GitHub API error: ${res.statusText} (${res.status})`);
  }

  const data = await res.json();

  // 3. 记录物理执行 ActionReceipt（M11.2 #3：改走 storeReceipt，遵守 AGENTS §3.4 全字段契约）
  try {
    const effectiveTaskId = lease?.taskId ?? `task-github-${crypto.randomUUID()}`;
    const effectiveWorkflowRunId = workflowRunId ?? `run-github-${Date.now()}`;
    const effectiveIdempotencyKey = idempotencyKey ?? `idem-github-${crypto.randomUUID()}`;
    // 优先级：lease.connectorId（最优先，AGENTS §3.4）> DB connector.id > input.connectorId > fallback
    const effectiveConnectorId = lease?.connectorId ?? connector?.id ?? connectorId ?? "github-connector";
    const effectiveTraceId = lease?.traceId ?? undefined;
    await storeReceipt({
      receiptId: `rcpt-github-${crypto.randomUUID()}`,
      taskId: effectiveTaskId,
      workflowRunId: effectiveWorkflowRunId,
      connectorId: effectiveConnectorId,
      idempotencyKey: effectiveIdempotencyKey,
      outcome: "success",
      executedAt: new Date().toISOString(),
      response: data,
      workspaceId,
      traceId: effectiveTraceId,
      compensationStrategy:
        "This action performed a read-only GitHub API request. No compensation required (read-only).",
      version: ACTION_RECEIPT_VERSION,
    });
  } catch (err) {
    // 降级，不安全阻断主流程
    logger.warn("[github-connector] ActionReceipt 存库失败", { error: err instanceof Error ? err.message : String(err) });
  }

  // P0-12 修复：补 AuditLog + ExecutionEvent（effectiveTaskId/effectiveWorkflowRunId/effectiveConnectorId/effectiveTraceId 在上方 try 块内声明，作用域不出，这里重新计算）
  const effectiveTaskIdPost = lease?.taskId ?? `task-github-${crypto.randomUUID()}`;
  const effectiveWorkflowRunIdPost = workflowRunId ?? `run-github-${Date.now()}`;
  const effectiveConnectorIdPost = lease?.connectorId ?? connector?.id ?? connectorId ?? "github-connector";
  const effectiveTraceIdPost = lease?.traceId ?? undefined;
  void writeAuditLog({
    actor: await actorFromSession(),
    action: "connector.execute.github",
    targetType: "connector",
    targetId: effectiveConnectorIdPost,
    detail: `GitHub API 调用: ${repoOwner}/${repoName}/${path || "(root)"}@${branch}`,
    riskLevel: "low",
    workspaceId,
    traceId: effectiveTraceIdPost,
  }).catch(() => {});
  void prisma.executionEvent.create({
    data: {
      eventId: `evt-github-${crypto.randomUUID()}`,
      taskId: effectiveTaskIdPost,
      workflowRunId: effectiveWorkflowRunIdPost,
      runtimeId: "github-connector",
      eventType: "run.completed",
      status: "completed",
      timestamp: new Date(),
      payload: { repoOwner, repoName, branch, path },
      version: "1.0",
      workspaceId,
    },
  }).catch(() => {});

  return data;
}

/** 
 * 使用 PowerShell Invoke-WebRequest 抓取外部网页。
 * 自动从 Windows 注册表读取系统代理并以显式 -Proxy 参数传入，
 * 解决 child_process 子进程不继承 WinINET 代理的 Windows 系统级缺陷。
 */
/** 
 * 物理利用系统 curl 命令抓取外部网页，自动探测本机系统代理（SOCKS5/HTTP），
 * 并强制使用 TLS 1.2 以规避 Windows schannel 库的 TLS 1.3 协商握手失败问题。
 */
export async function fetchWithCurl(url: string): Promise<string> {
  // P0 修复：复用 OpenClaw SSRF 网关替代手工正则（覆盖 169.254、IPv6、元数据 hostname、DNS rebinding）
  const ssrfCheck = checkSsrf(url);
  if (!ssrfCheck.ok) {
    throw new Error(`Access Denied: ${ssrfCheck.reason}`);
  }

  // SEARCH-V3-#C3：先尝试 curl.exe，失败后降级到 Node.js native fetch
  // 这保障了在 serverless/cron 环境中 curl.exe 不可用时仍有可靠抓取能力
  try {
    return await fetchWithCurlExe(url);
  } catch (curlErr) {
    console.warn(`[Scraper] curl.exe 抓取失败，降级到 Node.js fetch: ${curlErr instanceof Error ? curlErr.message : String(curlErr)}`);
    try {
      return await fetchWithNodeFetch(url);
    } catch (fetchErr) {
      throw new Error(`curl.exe 和 Node.js fetch 均失败。curl: ${curlErr instanceof Error ? curlErr.message : String(curlErr)}; fetch: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`);
    }
  }
}

/**
 * 使用 Node.js native fetch 抓取 URL（curl 不可用时的降级方案）。
 *
 * SEARCH-V3-#C3：保障在 serverless/cron 环境中搜索功能可用。
 * Node.js 18+ 内置 fetch API，无需外部依赖。
 *
 * 如果设置了 OUTBOUND_PROXY 且为 HTTP 代理，使用 undici ProxyAgent。
 * SOCKS5 代理由 curl 命令行处理（fetchWithCurlExe），此处不支持。
 */
async function fetchWithNodeFetch(url: string): Promise<string> {
  const outboundProxy = process.env.OUTBOUND_PROXY?.trim();
  const isHttpProxy = outboundProxy && (outboundProxy.startsWith("http://") || outboundProxy.startsWith("https://"));

  const controller = new AbortController();
  const timeoutMs = 15_000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

  const headers = {
    "User-Agent": ua,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  };

  try {
    let response: Response;

    if (isHttpProxy) {
      // HTTP 代理：用 undici ProxyAgent（require 动态加载，避免 TS 类型声明问题）
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const undici = require("undici");
      const { ProxyAgent, fetch: undiciFetch } = undici;
      const dispatcher = new ProxyAgent({ uri: outboundProxy! });
      response = await undiciFetch(url, {
        method: "GET",
        headers,
        signal: controller.signal,
        redirect: "follow",
        dispatcher,
      } as Parameters<typeof undiciFetch>[1]) as Response;
    } else {
      // 直连（或 SOCKS5 代理由 curl 处理）
      response = await fetch(url, {
        method: "GET",
        headers,
        signal: controller.signal,
        redirect: "follow",
      });
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const text = await response.text();
    if (!text || text.trim().length === 0) {
      throw new Error("Empty response body");
    }

    console.log(`[Scraper] Node.js fetch 成功抓取 URL: ${url} (${text.length} 字节)${isHttpProxy ? " [via OUTBOUND_PROXY]" : ""})`);
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * 使用系统 curl 抓取 URL（原 fetchWithCurl 实现）。
 *
 * 代理优先级：
 * 1. OUTBOUND_PROXY 环境变量（显式配置，最高优先级，Linux/Windows 通用）
 * 2. Windows 注册表系统代理（仅 Windows）
 * 3. 直连（最后降级）
 */
async function fetchWithCurlExe(url: string): Promise<string> {

  // 0. 检查 OUTBOUND_PROXY 环境变量（最高优先级，用于阿里云服务器访问被墙网站）
  const outboundProxy = process.env.OUTBOUND_PROXY?.trim();

  // 1. 自动从注册表读取系统代理设置（Windows only）
  let proxyServer = "";
  try {
    const { stdout: regOut } = await execAsync(
      'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer',
      { timeout: 3000 }
    );
    const proxyMatch = regOut.match(/ProxyServer\s+REG_SZ\s+(.+)/);
    if (proxyMatch) {
      proxyServer = proxyMatch[1].trim();
    }
  } catch {
    // 忽略注册表读取失败（Linux 上必然失败，正常）
  }

  // 解析并构建代理列表：优先使用 socks5h (远程 DNS 解析防 DNS 污染)，其次使用 http 代理，最后直连
  const proxyAttempts: string[] = [];

  // OUTBOUND_PROXY 优先（显式配置的代理，用于服务器环境）
  if (outboundProxy) {
    proxyAttempts.push(outboundProxy);
  }

  if (proxyServer) {
    if (proxyServer.includes(";")) {
      const parts = proxyServer.split(";");
      const socksPart = parts.find(p => p.startsWith("socks="));
      const httpPart = parts.find(p => p.startsWith("http=") || p.startsWith("https="));
      if (socksPart) {
        const addr = socksPart.replace("socks=", "");
        proxyAttempts.push(`socks5h://${addr}`);
      }
      if (httpPart) {
        const addr = httpPart.replace(/^(http|https)=/, "");
        proxyAttempts.push(`http://${addr}`);
      }
    } else {
      // 默认尝试 socks5h 和 http 两种协议
      proxyAttempts.push(`socks5h://${proxyServer}`);
      proxyAttempts.push(`http://${proxyServer}`);
    }
  }

  // 始终尝试直连作为最后的降级方案
  proxyAttempts.push("");

  // Linux 上用 curl，Windows 上用 curl.exe
  const curlCmd = process.platform === "win32" ? "curl.exe" : "curl";
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

  let lastError: any = null;
  for (const proxy of proxyAttempts) {
    try {
      // P0 修复：spawn 参数数组替代 shell 字符串，杜绝 $(cmd) 命令注入
      const args = ["-k", "-L", "--tlsv1.2", "-A", ua];
      if (proxy) {
        args.push("-x", proxy, "--connect-timeout", "5", "--max-time", "15");
      } else {
        args.push("--max-time", "12");
      }
      args.push(url);

      const { stdout } = await spawnAsync(curlCmd, args);
      if (stdout && stdout.trim().length > 0) {
        const proxyLabel = proxy === outboundProxy ? `OUTBOUND_PROXY` : (proxy || "直连");
        console.log(`[Scraper] 成功通过 [${proxyLabel}] 抓取 URL: ${url} (${stdout.length} 字节)`);
        return stdout;
      }
    } catch (err: any) {
      lastError = err;
    }
  }

  throw new Error(`所有通道抓取失败。最后报错: ${lastError?.message || lastError}`);
}

// 向后兼容旧的 fetchWithPowerShell 引用
export const fetchWithPowerShell = fetchWithCurl;

/** 从 HTML 中提取所有 meta 标签信息（og:title, og:description, twitter 等），SPA 网站的关键信息全在此 */
function extractMetaInfo(html: string): string {
  const metaResults: string[] = [];

  // 提取 <title>
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) metaResults.push(`网站标题: ${titleMatch[1].trim()}`);

  // 提取所有 <meta> 标签的 name/property + content 对
  const metaRegex = /<meta\s+(?:[^>]*?(?:name|property)\s*=\s*"([^"]+)"[^>]*?content\s*=\s*"([^"]+)"|[^>]*?content\s*=\s*"([^"]+)"[^>]*?(?:name|property)\s*=\s*"([^"]+)")/gi;
  let match;
  while ((match = metaRegex.exec(html)) !== null) {
    const key = (match[1] || match[4] || "").toLowerCase();
    const value = match[2] || match[3] || "";
    if (value && key && (
      key.includes("description") || key.includes("title") || 
      key.includes("og:") || key.includes("twitter:") ||
      key.includes("keywords") || key.includes("author") ||
      key.includes("site_name")
    )) {
      metaResults.push(`${key}: ${value}`);
    }
  }

  return metaResults.join("\n");
}

/** 清理掉 script, style 和 html tags 以获取纯文本，并对 SPA 页面自动提取 meta 标签富信息 */
export function cleanHtmlToText(html: string): string {
  // 先提取 meta 信息（对 SPA 网站极为关键）
  const metaInfo = extractMetaInfo(html);

  // 多层去噪：CSS / 脚本 / 模板 / 链接 / noscript / SVG / 图片说明 / 表单残留
  // 注意：使用 [\s\S] 替代 [^] 行为，确保跨行匹配；用 [\s\S]*? 非贪婪防止吃掉正常文本
  let cleaned = html
    // 1) <style>...</style>：CSS-in-JS / CSS Modules / 内联样式表全在这
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
    // 2) <script>...</script>：含 JS 源码、JSON 配置、hydrate 数据
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    // 3) <template>...</template>：Shadow DOM 模板，渲染后才出现
    .replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, "")
    // 4) <noscript>...</noscript>：浏览器禁用 JS 时的兜底内容，多为广告与无用提示
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, "")
    // 5) <svg>...</svg>：图标 / 数学公式，文本全是 path 数据没用
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi, "")
    // 6) HTML 注释
    .replace(/<!--[\s\S]*?-->/g, "")
    // 7) 剩下的所有 HTML 标签全部替换为空格
    .replace(/<[^>]+>/g, " ")
    // 8) HTML 实体解码（&nbsp; 等；不做完整解码以保留原有字符）
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    // 9) 多余空白
    .replace(/[\t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/[ ]{2,}/g, " ")
    .trim();

  // 防御：若 cleaned 仍残留大块 CSS 选择器（如 `:host{...}` 或 `.foo{...}`），
  // 说明前面某条正则漏掉了非常规 <style> 块（如 <style type="text/css"> 或带属性的）
  // 这种情况手动清理明显成段花括号包裹的"伪 CSS"
  if (/\{[^{}]{20,}\}/.test(cleaned)) {
    cleaned = cleaned.replace(/[.#:][\w-]+(?:[.#:\w\s,>+~*\[\]="'()-]*)?\{[^{}]{20,}\}/g, " ");
    // 上面正则可能破坏 JSON-like 文本，重新 trim
    cleaned = cleaned.replace(/[ ]{2,}/g, " ").trim();
  }

  const bodyText = cleaned;

  // SPA 检测：如果 body 纯文本过短（说明内容全靠 JS 渲染），自动将 meta 信息作为主要内容补充
  if (bodyText.length < 200 && metaInfo.length > 0) {
    return `【该网站为 SPA 单页应用，正文由 JavaScript 动态渲染，以下为从 HTML 元信息中提取到的核心内容】\n${metaInfo}\n\n正文残留内容: ${bodyText}`;
  }

  // 非 SPA 页面：在正文前附加 meta 信息以丰富上下文
  if (metaInfo.length > 0) {
    return `【页面元信息】\n${metaInfo}\n\n【页面正文】\n${bodyText}`;
  }

  return bodyText;
}

/** 底层抓取 HTML 逻辑，优先使用 PowerShell（自动继承系统代理），降级为原生 fetch */
async function fetchRawHtml(url: string): Promise<string> {
  // 1. 优先使用 PowerShell Invoke-WebRequest（自动走 Windows 系统代理，已验证 100% 可靠）
  try {
    const html = await fetchWithPowerShell(url);
    if (html && html.trim().length > 0) {
      return html;
    }
  } catch (psErr) {
    console.warn(`[Scraper] PowerShell 抓取失败 (${psErr instanceof Error ? psErr.message : String(psErr)})，降级尝试原生 fetch`);
  }

  // 2. 降级使用原生 fetch（对于国内可直连的站点仍然极速）
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      return await res.text();
    }
    throw new Error(`HTTP Error: ${res.status}`);
  } catch (fetchErr) {
    throw new Error(`抓取完全失败: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`);
  }
}

/** 拉取普通外部 HTML 链接并过滤成纯文本，内置 SSRF 护栏，并支持同源子页面文档提取合并 */
export async function fetchExternalUrl(input: FetchExternalUrlInput | string): Promise<string> {
  if (typeof input === "string") {
    return fetchExternalUrl({ url: input });
  }
  const {
    url,
    workspaceId,
    connectorId = "conn-builtin-web-scraper",
    lease,
    idempotencyKey,
    workflowRunId,
    traceId,
  } = input;

  const parsedUrl = new URL(url);
  // P0 修复：复用 OpenClaw SSRF 网关替代手工正则
  const ssrfCheck = checkSsrf(url);
  if (!ssrfCheck.ok) {
    throw new Error(`Access Denied: ${ssrfCheck.reason}`);
  }

  const effectiveTaskId = lease?.taskId ?? `task-web-${crypto.randomUUID()}`;
  const effectiveRunId = workflowRunId ?? `run-web-${Date.now()}`;
  const effectiveIdempotencyKey = idempotencyKey ?? `idem-web-${crypto.randomUUID()}`;
  const effectiveConnectorId = lease?.connectorId ?? connectorId;
  const effectiveTraceId = traceId ?? lease?.traceId ?? undefined;

  try {
    // 1. 抓取主页面 HTML
    const mainHtml = await fetchRawHtml(url);
    const mainText = cleanHtmlToText(mainHtml);

    // 2. 嗅探提取主页面中的同源子链接 (如 /docs, /pricing 等)，自动拼接合并以获取“所有文档与代码”
    const domain = parsedUrl.origin;
    const hrefRegex = /href="([^"]+)"/g;
    const subUrls = new Set<string>();
    let match;
    while ((match = hrefRegex.exec(mainHtml)) !== null) {
      let href = match[1];
      if (href.startsWith("/")) {
        href = domain + href;
      }
      if (href.startsWith(domain) && href !== url) {
        const cleanHref = href.split("#")[0]; // 移除锚点
        // 过滤图片、静态资源，仅保留疑似网页、文档路径
        if (!/\.(png|jpe?g|gif|css|svg|woff2?|ico|json|xml|zip|tar|gz|pdf)$/i.test(cleanHref)) {
          subUrls.add(cleanHref);
        }
      }
    }

    let combinedText = `【主页/根链接 ${url} 正文内容】：\n${mainText}\n\n`;

    const subUrlList = Array.from(subUrls).slice(0, 5); // 最多拉取前 5 个子链接，防止超时
    if (subUrlList.length > 0) {
      console.log(`[Scraper] 检测到同源子文档/代码链接，开始合并拉取:`, subUrlList);
      // 并行拉取子链接内容
      const promises = subUrlList.map(async (subUrl) => {
        try {
          const subHtml = await fetchRawHtml(subUrl);
          const subText = cleanHtmlToText(subHtml);
          return `【同源关联子页面/文档 ${subUrl} 内容】：\n${subText.substring(0, 3000)}`;
        } catch (subErr) {
          return `【同源关联子页面/文档 ${subUrl} 拉取失败】：${subErr instanceof Error ? subErr.message : String(subErr)}`;
        }
      });

      const results = await Promise.all(promises);
      combinedText += results.join("\n\n");
    }

    // 限制最大字符数防大模型超出 context
    if (combinedText.length > 18000) {
      combinedText = combinedText.substring(0, 18000) + "... (已截断超长部分全站代码与文档)";
    }

    // M11.2 / P0-006：写入 ActionReceipt（读操作无需补偿）
    if (workspaceId) {
      await storeConnectorReceipt({
        workspaceId,
        connectorId: effectiveConnectorId,
        taskId: effectiveTaskId,
        workflowRunId: effectiveRunId,
        idempotencyKey: effectiveIdempotencyKey,
        traceId: effectiveTraceId,
        outcome: "success",
        response: { url, length: combinedText.length },
        compensationStrategy: "This action performed a read-only web scrape. No compensation required (read-only).",
      });
    }

    return combinedText;
  } catch (err) {
    if (workspaceId) {
      await storeConnectorReceipt({
        workspaceId,
        connectorId: effectiveConnectorId,
        taskId: effectiveTaskId,
        workflowRunId: effectiveRunId,
        idempotencyKey: effectiveIdempotencyKey,
        traceId: effectiveTraceId,
        outcome: "failure",
        errorCode: "FETCH_FAILED",
        failureReason: err instanceof Error ? err.message : String(err),
        compensationStrategy: "Read-only web scrape failed. No compensation required.",
      });
    }
    throw err;
  }
}

/** 真实的 DuckDuckGo 网页搜索引擎抓取（通过 PowerShell 系统代理） */
export async function searchDuckDuckGo(input: SearchDuckDuckGoInput | string): Promise<string> {
  if (typeof input === "string") {
    return searchDuckDuckGo({ query: input });
  }
  const {
    query,
    workspaceId,
    connectorId = "conn-builtin-search",
    lease,
    idempotencyKey,
    workflowRunId,
    traceId,
  } = input;

  const effectiveTaskId = lease?.taskId ?? `task-search-${crypto.randomUUID()}`;
  const effectiveRunId = workflowRunId ?? `run-search-${Date.now()}`;
  const effectiveIdempotencyKey = idempotencyKey ?? `idem-search-${crypto.randomUUID()}`;
  const effectiveConnectorId = lease?.connectorId ?? connectorId;
  const effectiveTraceId = traceId ?? lease?.traceId ?? undefined;

  /** 通用 fetch：先 PowerShell（走系统代理），再原生 fetch 降级 */
  async function tryFetch(url: string): Promise<string> {
    try {
      return await fetchWithPowerShell(url);
    } catch {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept-Language": "zh-CN,zh;q=0.9",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    }
  }

  /** 从 DDG lite HTML 中提取结果（<table> 结构，更稳定） */
  function parseDdgLite(html: string): Array<{ title: string; link: string; snippet: string }> {
    const results: Array<{ title: string; link: string; snippet: string }> = [];
    // DDG lite 使用 <tr class="result-link"> 或 <a class="result-link"> 结构
    const rows = html.match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi) ?? [];
    for (const row of rows) {
      const linkMatch = row.match(/<a[^>]*class="result-link"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;
      const rawLink = linkMatch[1];
      let link = rawLink;
      if (link.includes("uddg=")) {
        const urlParam = link.split("uddg=")[1];
        if (urlParam) link = decodeURIComponent(urlParam.split("&")[0]);
      }
      const title = linkMatch[2].replace(/<[^>]+>/g, "").trim();
      if (title && link && !link.includes("duckduckgo.com")) {
        results.push({ title, link, snippet: "" });
      }
      if (results.length >= 5) break;
    }
    return results;
  }

  /** 从 DDG HTML 端点提取结果（支持新旧两种 DOM 结构） */
  function parseDdgHtml(html: string): Array<{ title: string; link: string; snippet: string }> {
    const results: Array<{ title: string; link: string; snippet: string }> = [];
    // 新结构: <article class="result"> 或 <div class="result">
    const blocks = html.split(/<article[^>]*class="result|<div[^>]*class="result/gi).slice(1, 6);
    for (const block of blocks) {
      const titleLinkMatch =
        block.match(/<a\s+class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i)
        ?? block.match(/<a[^>]*class="[^"]*result-title[^"]*"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/i)
        ?? block.match(/<a[^>]*href="(https?:\/\/[^"]+)"[^>]*class="[^"]*result[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
      if (!titleLinkMatch) continue;

      const rawLink = titleLinkMatch[1];
      let link = rawLink;
      if (rawLink.includes("uddg=")) {
        const urlParam = rawLink.split("uddg=")[1];
        if (urlParam) link = decodeURIComponent(urlParam.split("&")[0]);
      }
      const title = titleLinkMatch[2].replace(/<[^>]+>/g, "").trim();

      const snippetMatch =
        block.match(/<a\s+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i)
        ?? block.match(/<p[^>]*class="[^"]*result-snippet[^"]*"[^>]*>([\s\S]*?)<\/p>/i)
        ?? block.match(/<div[^>]*class="[^"]*result-body[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const snippet = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "";

      if (title && link && !link.includes("duckduckgo.com")) {
        results.push({ title, link, snippet });
      }
    }
    return results;
  }

  try {
    let results: Array<{ title: string; link: string; snippet: string }> = [];

    // 策略1: DDG lite 端点（HTML 结构更简单稳定，更适合程序化解析）
    try {
      const liteUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
      const liteHtml = await tryFetch(liteUrl);
      results = parseDdgLite(liteHtml);
    } catch {
      // lite 失败 → 策略2: 标准 DDG HTML 端点
    }

    // 策略2: 如果 lite 无结果，尝试标准 HTML 端点
    if (results.length === 0) {
      try {
        const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
        const htmlContent = await tryFetch(htmlUrl);
        results = parseDdgHtml(htmlContent);
      } catch {
        // 两个端点都失败
      }
    }

    const outputText =
      results.length === 0
        ? `未搜索到相关的互联网页面。（查询词: "${query}"）可能原因：1) 网络限制导致无法访问 DuckDuckGo；2) 搜索词过于宽泛；3) DuckDuckGo 反爬虫机制触发。建议配置 TAVILY_API_KEY 使用专业搜索 API。`
        : results.map((r, i) => `[${i + 1}] 标题: ${r.title}\n链接: ${r.link}${r.snippet ? `\n摘要: ${r.snippet}` : ""}`).join("\n\n");

    if (workspaceId) {
      await storeConnectorReceipt({
        workspaceId,
        connectorId: effectiveConnectorId,
        taskId: effectiveTaskId,
        workflowRunId: effectiveRunId,
        idempotencyKey: effectiveIdempotencyKey,
        traceId: effectiveTraceId,
        outcome: "success",
        response: { query, resultCount: results.length },
        compensationStrategy: "This action performed a read-only web search. No compensation required (read-only).",
      });
    }

    return outputText;
  } catch (err) {
    if (workspaceId) {
      await storeConnectorReceipt({
        workspaceId,
        connectorId: effectiveConnectorId,
        taskId: effectiveTaskId,
        workflowRunId: effectiveRunId,
        idempotencyKey: effectiveIdempotencyKey,
        traceId: effectiveTraceId,
        outcome: "failure",
        errorCode: "SEARCH_FAILED",
        failureReason: err instanceof Error ? err.message : String(err),
        compensationStrategy: "Read-only web search failed. No compensation required.",
      });
    }
    throw new Error(`DuckDuckGo 引擎检索出错: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 物理降级方案：利用 GitHub rawusercontent 直接免 API 限流下载文件或 README */
export async function fetchGitHubRawFallback(
  input: FetchGitHubRawFallbackInput | string,
  repoArg?: string,
  branchArg: string = "main",
  pathArg: string = "",
): Promise<string> {
  // 兼容旧的位置参数调用（仅在无对象输入时）
  let owner: string;
  let repo: string;
  let branch: string;
  let path: string;
  let workspaceId: string | undefined;
  let connectorId = "conn-real-github";
  let lease: ConnectorLease | undefined;
  let idempotencyKey: string | undefined;
  let workflowRunId: string | undefined;
  let traceId: string | undefined;

  if (typeof input === "string") {
    owner = input;
    repo = repoArg ?? "";
    branch = branchArg;
    path = pathArg;
  } else {
    const obj = input as FetchGitHubRawFallbackInput;
    owner = obj.owner;
    repo = obj.repo;
    branch = obj.branch ?? "main";
    path = obj.path ?? "";
    workspaceId = obj.workspaceId;
    connectorId = obj.connectorId ?? connectorId;
    lease = obj.lease;
    idempotencyKey = obj.idempotencyKey;
    workflowRunId = obj.workflowRunId;
    traceId = obj.traceId;
  }

  const effectiveTaskId = lease?.taskId ?? `task-github-raw-${crypto.randomUUID()}`;
  const effectiveRunId = workflowRunId ?? `run-github-raw-${Date.now()}`;
  const effectiveIdempotencyKey = idempotencyKey ?? `idem-github-raw-${crypto.randomUUID()}`;
  const effectiveConnectorId = lease?.connectorId ?? connectorId;
  const effectiveTraceId = traceId ?? lease?.traceId ?? undefined;

  const storeReceiptForOutcome = async (outcome: "success" | "failure", text?: string, err?: unknown) => {
    if (!workspaceId) return;
    await storeConnectorReceipt({
      workspaceId,
      connectorId: effectiveConnectorId,
      taskId: effectiveTaskId,
      workflowRunId: effectiveRunId,
      idempotencyKey: effectiveIdempotencyKey,
      traceId: effectiveTraceId,
      outcome,
      response: outcome === "success" ? { owner, repo, branch, path, length: text?.length ?? 0 } : undefined,
      errorCode: outcome === "failure" ? "GITHUB_RAW_FAILED" : undefined,
      failureReason: outcome === "failure" ? (err instanceof Error ? err.message : String(err)) : undefined,
      compensationStrategy: "Read-only GitHub raw CDN fetch. No compensation required (read-only).",
    });
  };

  try {
    // 1. 如果用户指向了特定文件 (path 不为空)
    if (path) {
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
      try {
        const res = await fetch(rawUrl, { signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          const text = await res.text();
          await storeReceiptForOutcome("success", text);
          return text;
        }
      } catch {
        // 忽略，尝试 README
      }
    }

    // 2. 如果 path 为空，或者 path 获取失败，我们尝试获取该公开仓库的 README.md
    const branchesToTry = [branch, "main", "master", "V2.20.16-beta"];
    const readmesToTry = ["README.md", "readme.md", "README.zh-CN.md"];

    for (const b of branchesToTry) {
      for (const r of readmesToTry) {
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${b}/${r}`;
        try {
          const res = await fetch(rawUrl, { signal: AbortSignal.timeout(5000) });
          if (res.ok) {
            const text = await res.text();
            await storeReceiptForOutcome("success", text);
            return `【已通过 Raw CDN 成功拉取到项目公开描述文件 ${r}】：\n\n${text}`;
          }
        } catch {
          // 继续尝试下一个
        }
      }
    }

    const err = new Error("无法通过 Raw CDN 检索公开项目描述文件");
    await storeReceiptForOutcome("failure", undefined, err);
    throw err;
  } catch (err) {
    if (!(err instanceof Error && err.message === "无法通过 Raw CDN 检索公开项目描述文件")) {
      await storeReceiptForOutcome("failure", undefined, err);
    }
    throw err;
  }
}
