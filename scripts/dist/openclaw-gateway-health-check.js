#!/usr/bin/env node
"use strict";
/**
 * openclaw-gateway-health-check.ts
 *
 * v5 关键约束（P0-2 修复）：
 *   1. 接收 GATEWAY_PID 环境变量，只管理该 PID
 *   2. 禁止按端口扫描 lsof/kill 未知进程
 *   3. 三层 readiness：process_started / tcp_ready / protocol_ready
 *   4. OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 必填，无默认值
 *      - 缺失时 errorCode = gateway_protocol_health_unconfigured
 *      - 不发 HTTP 请求，不输出 protocol_ready
 *      - 终止 GATEWAY_PID，非零退出
 *   5. HTTP 探测：仅 GET 显式配置的 URL，仅 2xx 成功
 *      - 禁止记录 URL query、响应 body、headers、Authorization 或 token
 *      - URL 含 userinfo 或敏感 query key 时拒绝配置
 *   6. timeout：SIGTERM → waitForProcessExit(5000) → SIGKILL → exit 1
 *   7. PID 已退出：不发信号，但仍非零退出
 *   8. 任何成功时不杀 PID
 *
 * 运行方式：
 *   - 开发：pnpm gateway:health-check
 *   - 生产/Docker：node scripts/dist/openclaw-gateway-health-check.js
 *
 * 环境变量：
 *   GATEWAY_PID                           （必填）Docker CMD 启动的 Gateway 进程 PID
 *   OPENCLAW_GATEWAY_URL                  （必填）Gateway URL，用于解析 TCP host:port
 *   OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL  （必填，无默认值）Gateway 正式 health endpoint URL
 *   GATEWAY_HEALTH_TIMEOUT_MS             （可选，默认 15000）总超时
 *   GATEWAY_HEALTH_RETRY_MS               （可选，默认 1000）retry 间隔
 *   GATEWAY_TERM_GRACE_MS                 （可选，默认 5000）SIGTERM 后等待 SIGKILL 的宽限期
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateProtocolHealthBinding = validateProtocolHealthBinding;
exports.terminateOwnedGateway = terminateOwnedGateway;
exports.main = main;
const net = __importStar(require("net"));
const http = __importStar(require("http"));
// ── 环境变量解析 ──
function requireEnv(name) {
    const value = process.env[name];
    if (!value || value.trim() === '') {
        throw createGatewayError(`env_missing:${name}`, `环境变量 ${name} 未设置`);
    }
    return value.trim();
}
function parseRequiredPositiveInt(name) {
    const raw = requireEnv(name);
    const value = parseInt(raw, 10);
    if (!Number.isFinite(value) || value <= 0) {
        throw createGatewayError(`env_invalid:${name}`, `环境变量 ${name} 无效: ${raw}（需为正整数）`);
    }
    return value;
}
function parseTimeout(name, defaultValue) {
    const raw = process.env[name];
    if (!raw)
        return defaultValue;
    const value = parseInt(raw, 10);
    if (!Number.isFinite(value) || value <= 0) {
        throw createGatewayError(`env_invalid:${name}`, `环境变量 ${name} 无效: ${raw}（需为正整数）`);
    }
    return value;
}
function createGatewayError(code, message) {
    const error = new Error(`${code}: ${message}`);
    error.code = code;
    error.name = 'GatewayReadinessError';
    return error;
}
function classifyGatewayReadinessError(error) {
    if (error instanceof Error && 'code' in error) {
        return error.code;
    }
    return error instanceof Error ? error.message : String(error);
}
// ── URL 脱敏与校验 ──
/** 敏感 query key 黑名单 */
const SENSITIVE_QUERY_KEYS = ['token', 'access_token', 'apikey', 'api_key', 'authorization', 'auth', 'secret', 'password'];
/**
 * 校验 health endpoint URL 配置安全性。
 *
 * 拒绝条件：
 *   - URL 含 userinfo（username:password@host）
 *   - URL query 含敏感 key（token、apikey、authorization 等）
 *
 * 不拒绝 path，因为正式 endpoint 的 path 由部署方显式配置。
 */
function validateHealthEndpointUrl(url) {
    // 拒绝 userinfo
    if (url.username || url.password) {
        throw createGatewayError('gateway_protocol_health_url_contains_userinfo', 'OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 含 userinfo，禁止使用含凭据的 URL');
    }
    // 拒绝敏感 query key
    const searchParams = url.searchParams;
    for (const key of SENSITIVE_QUERY_KEYS) {
        if (searchParams.has(key)) {
            throw createGatewayError('gateway_protocol_health_url_contains_sensitive_query', `OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 含敏感 query key: ${key}`);
        }
    }
}
// ── Protocol health endpoint 与 Gateway runtime 绑定校验（P1-1） ──
/**
 * 将 URL scheme 正规化为 HTTP 对应 scheme。
 *   ws -> http
 *   wss -> https
 *   http -> http
 *   https -> https
 *
 * 用于比较 Gateway URL（ws/wss）与 protocol health URL（http/https）的 host/port。
 */
function normalizeSchemeForComparison(scheme) {
    const lower = scheme.toLowerCase();
    if (lower === 'ws' || lower === 'http')
        return 'http';
    if (lower === 'wss' || lower === 'https')
        return 'https';
    throw createGatewayError('gateway_url_invalid_scheme', `URL scheme ${scheme} 不支持（仅支持 ws/wss/http/https）`);
}
/**
 * 获取 URL 的 effective port。
 * URL 未显式指定端口时，根据 scheme 返回默认端口。
 */
function getEffectivePort(url) {
    if (url.port) {
        return parseInt(url.port, 10);
    }
    const scheme = normalizeSchemeForComparison(url.protocol.replace(':', ''));
    return scheme === 'https' ? 443 : 80;
}
/**
 * 校验 protocol health endpoint 是否绑定到同一 Gateway runtime。
 *
 * v5 P1-1 规则：
 *   1. Gateway scheme：ws / wss
 *   2. Protocol health scheme：http / https
 *   3. scheme 正规化：ws -> http, wss -> https
 *   4. protocol health host 必须等于 Gateway host
 *   5. protocol health effective port 必须等于 Gateway effective port
 *   6. protocol health URL 必须无 userinfo
 *   7. protocol health URL 不得含敏感 query
 *   8. path 由人工提供和批准；代码不得硬编码或假设 /health
 *   9. 不得把独立 mock 容器或外部服务的 2xx 当作 Gateway protocol_ready 成功证据
 *
 * 绑定不成立时抛 gateway_protocol_health_unbound。
 *
 * 不发 HTTP 请求，不输出 protocol_ready，只终止 GATEWAY_PID，非零退出。
 */
function validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl) {
    // 校验 Gateway scheme（ws/wss）
    const gatewaySchemeRaw = gatewayUrl.protocol.replace(':', '').toLowerCase();
    if (gatewaySchemeRaw !== 'ws' && gatewaySchemeRaw !== 'wss') {
        throw createGatewayError('gateway_protocol_health_unbound', `Gateway URL scheme 必须为 ws/wss，实际为 ${gatewaySchemeRaw}`);
    }
    // 校验 protocol health scheme（http/https）
    const healthSchemeRaw = protocolHealthUrl.protocol.replace(':', '').toLowerCase();
    if (healthSchemeRaw !== 'http' && healthSchemeRaw !== 'https') {
        throw createGatewayError('gateway_protocol_health_unbound', `Protocol health URL scheme 必须为 http/https，实际为 ${healthSchemeRaw}`);
    }
    // scheme 正规化后必须一致
    const gatewayScheme = normalizeSchemeForComparison(gatewaySchemeRaw);
    const healthScheme = normalizeSchemeForComparison(healthSchemeRaw);
    if (gatewayScheme !== healthScheme) {
        throw createGatewayError('gateway_protocol_health_unbound', `Gateway scheme (${gatewaySchemeRaw} -> ${gatewayScheme}) 与 protocol health scheme (${healthSchemeRaw} -> ${healthScheme}) 正规化后不一致`);
    }
    // host 必须相等
    if (gatewayUrl.hostname !== protocolHealthUrl.hostname) {
        throw createGatewayError('gateway_protocol_health_unbound', `Protocol health host (${protocolHealthUrl.hostname}) 必须等于 Gateway host (${gatewayUrl.hostname})`);
    }
    // effective port 必须相等
    const gatewayPort = getEffectivePort(gatewayUrl);
    const healthPort = getEffectivePort(protocolHealthUrl);
    if (gatewayPort !== healthPort) {
        throw createGatewayError('gateway_protocol_health_unbound', `Protocol health port (${healthPort}) 必须等于 Gateway port (${gatewayPort})`);
    }
    // 复用 validateHealthEndpointUrl 校验 userinfo 和敏感 query
    validateHealthEndpointUrl(protocolHealthUrl);
    // 不得默认 /health —— path 必须由人工显式配置
    // 这里不校验 path 内容，只确保 path 非空（URL 解析保证）
    // path 的正确性由人工审批 endpoint 时保证
}
/**
 * 脱敏 URL 用于日志：只保留 origin + pathname，移除 query 和 hash。
 *
 * 禁止记录 query（可能含 token）、hash、userinfo。
 */
function sanitizeUrlForLog(url) {
    return `${url.protocol}//${url.host}${url.pathname}`;
}
// ── 结构化日志 ──
function log(event, level = 'info', fields) {
    const line = JSON.stringify({ level, event, ...fields });
    if (level === 'error') {
        console.error(line);
    }
    else if (level === 'warn') {
        console.warn(line);
    }
    else {
        console.log(line);
    }
}
// ── Layer 1: process_started ──
function isProcessAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
function assertProcessAlive(pid) {
    if (!isProcessAlive(pid)) {
        throw createGatewayError('gateway_process_not_alive', `Gateway 进程 ${pid} 不存在`);
    }
}
// ── Layer 2: tcp_ready ──
function tcpConnect(hostname, port) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        socket.setTimeout(2000);
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('timeout', () => {
            socket.destroy();
            resolve(false);
        });
        socket.once('error', () => {
            socket.destroy();
            resolve(false);
        });
        socket.connect(port, hostname);
    });
}
function resolvePort(url) {
    const port = url.port;
    if (!port) {
        throw createGatewayError('gateway_url_missing_port', `OPENCLAW_GATEWAY_URL 缺少端口`);
    }
    return parseInt(port, 10);
}
// ── Layer 3: protocol_ready ──
/**
 * 请求 Gateway 正式 health endpoint。
 *
 * 严格约束：
 *   - 只接受预先声明的成功状态码（2xx）
 *   - 不读取完整 body（避免大响应阻塞，且禁止记录 body）
 *   - 不记录 headers、Authorization、query
 *   - timeout / 4xx / 5xx / 连接错误均失败
 */
function requestDeclaredHealthEndpoint(healthUrl) {
    return new Promise((resolve) => {
        const req = http.get(healthUrl, { timeout: 2000 }, (res) => {
            res.resume(); // 丢弃 body，不记录
            resolve(res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300);
        });
        req.once('timeout', () => {
            req.destroy();
            resolve(false);
        });
        req.once('error', () => {
            resolve(false);
        });
    });
}
// ── PID 终止 ──
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
async function waitForProcessExit(pid, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!isProcessAlive(pid)) {
            return true;
        }
        await sleep(200);
    }
    return !isProcessAlive(pid);
}
/**
 * 终止 Gateway 进程。
 *
 * 严格只管理传入的 GATEWAY_PID：
 *   1. PID 已退出 → 不发信号，记录 gateway_already_exited
 *   2. SIGTERM
 *   3. 等待 GATEWAY_TERM_GRACE_MS（默认 5s）
 *   4. 仍存活 → SIGKILL
 *
 * 禁止：lsof、netstat、fuser、ss、ps grep、按端口扫描、kill 未知进程。
 */
async function terminateOwnedGateway(pid, termGraceMs) {
    if (!isProcessAlive(pid)) {
        log('gateway_already_exited', 'info', { gatewayPid: pid });
        return;
    }
    log('gateway_termination_requested', 'warn', {
        gatewayPid: pid,
        signal: 'SIGTERM',
    });
    try {
        process.kill(pid, 'SIGTERM');
    }
    catch (e) {
        log('gateway_sigterm_failed', 'error', {
            gatewayPid: pid,
            error: e instanceof Error ? e.message : String(e),
        });
    }
    if (await waitForProcessExit(pid, termGraceMs)) {
        log('gateway_exited_after_sigterm', 'info', { gatewayPid: pid });
        return;
    }
    log('gateway_force_kill_requested', 'warn', {
        gatewayPid: pid,
        signal: 'SIGKILL',
    });
    try {
        process.kill(pid, 'SIGKILL');
    }
    catch (e) {
        log('gateway_sigkill_failed', 'error', {
            gatewayPid: pid,
            error: e instanceof Error ? e.message : String(e),
        });
    }
    await sleep(500);
    if (isProcessAlive(pid)) {
        log('gateway_still_alive_after_sigkill', 'error', { gatewayPid: pid });
    }
    else {
        log('gateway_exited_after_sigkill', 'info', { gatewayPid: pid });
    }
}
// ── retry 机制 ──
async function retryUntil(fn, timeoutMs, retryMs, evidence) {
    const deadline = Date.now() + timeoutMs;
    let lastAttempt = 0;
    while (Date.now() < deadline) {
        const result = await fn();
        if (result) {
            return;
        }
        lastAttempt = Date.now();
        await sleep(retryMs);
    }
    throw createGatewayError(`gateway_${evidence}_timeout`, `Gateway ${evidence} 在 ${timeoutMs}ms 内未就绪（最后一次尝试: ${new Date(lastAttempt).toISOString()}）`);
}
// ── 主流程 ──
async function main() {
    const gatewayPid = parseRequiredPositiveInt('GATEWAY_PID');
    const gatewayUrl = new URL(requireEnv('OPENCLAW_GATEWAY_URL'));
    // OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 必填，无默认值
    // 缺失时 errorCode = gateway_protocol_health_unconfigured
    const rawProtocolHealthUrl = process.env.OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL;
    if (!rawProtocolHealthUrl || rawProtocolHealthUrl.trim() === '') {
        log('gateway_protocol_health_unconfigured', 'error', {
            gatewayPid,
            errorCode: 'gateway_protocol_health_unconfigured',
        });
        // 不发 HTTP 请求，不输出 protocol_ready
        // 终止 GATEWAY_PID，非零退出
        const termGraceMs = parseTimeout('GATEWAY_TERM_GRACE_MS', 5000);
        await terminateOwnedGateway(gatewayPid, termGraceMs);
        process.exit(1);
    }
    const protocolHealthUrl = new URL(rawProtocolHealthUrl.trim());
    // 校验 URL 安全性：拒绝 userinfo 和敏感 query key
    validateHealthEndpointUrl(protocolHealthUrl);
    // v5 P1-1：校验 protocol health endpoint 绑定到同一 Gateway runtime
    // 禁止把独立 mock 容器或外部服务的 2xx 当作 Gateway protocol_ready 成功证据
    // 绑定失败时抛 gateway_protocol_health_unbound
    validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl);
    const timeoutMs = parseTimeout('GATEWAY_HEALTH_TIMEOUT_MS', 15000);
    const retryMs = parseTimeout('GATEWAY_HEALTH_RETRY_MS', 1000);
    const termGraceMs = parseTimeout('GATEWAY_TERM_GRACE_MS', 5000);
    log('gateway_health_check_started', 'info', {
        gatewayPid,
        // 脱敏：只记录 origin + pathname，不含 query
        gatewayUrl: sanitizeUrlForLog(gatewayUrl),
        protocolHealthUrl: sanitizeUrlForLog(protocolHealthUrl),
        timeoutMs,
        retryMs,
        termGraceMs,
    });
    // Layer 1: process_started
    assertProcessAlive(gatewayPid);
    log('gateway_process_started', 'info', {
        evidence: 'process_started',
        gatewayPid,
    });
    // Layer 2: tcp_ready
    await retryUntil(async () => {
        assertProcessAlive(gatewayPid);
        return tcpConnect(gatewayUrl.hostname, resolvePort(gatewayUrl));
    }, timeoutMs, retryMs, 'tcp_ready');
    log('gateway_tcp_ready', 'info', {
        evidence: 'tcp_ready',
        gatewayPid,
        hostname: gatewayUrl.hostname,
        port: resolvePort(gatewayUrl),
    });
    // Layer 3: protocol_ready
    // 只接受显式配置的 endpoint 返回 2xx
    // 不因 TCP ready 而写 protocol_ready
    await retryUntil(async () => {
        assertProcessAlive(gatewayPid);
        return requestDeclaredHealthEndpoint(protocolHealthUrl);
    }, timeoutMs, retryMs, 'protocol_ready');
    log('gateway_protocol_ready', 'info', {
        evidence: 'protocol_ready',
        gatewayPid,
        // 脱敏：只记录 origin + pathname
        healthEndpoint: sanitizeUrlForLog(protocolHealthUrl),
        healthEndpointConfigured: true,
    });
    log('gateway_all_layers_ready', 'info', {
        gatewayPid,
        process_started: true,
        tcp_ready: true,
        protocol_ready: true,
    });
}
// ── Library module 边界 ──
//
// 本文件是 library module，提供：
//   - main: 健康检查主流程，失败时抛出 GatewayReadinessError
//   - terminateOwnedGateway: 受控 PID 终止
//   - validateProtocolHealthBinding: 绑定校验
//
// 仅在该文件作为 CLI entrypoint 直接执行时（spawn 出去的子进程 require.main === module 为 true），
// 才在顶层调用 main 并 process.exit。vitest 通过 import 加载时 require.main !== module，
// 顶层不执行任何副作用，import 是安全的。
const isDirectExecution = require.main === module;
if (isDirectExecution) {
    main().catch(async (error) => {
        const gatewayPid = parseInt(process.env.GATEWAY_PID ?? '0', 10);
        const termGraceMs = parseTimeout('GATEWAY_TERM_GRACE_MS', 5000);
        log('gateway_readiness_failed', 'error', {
            gatewayPid,
            errorCode: classifyGatewayReadinessError(error),
            error: error instanceof Error ? error.message : String(error),
        });
        if (Number.isFinite(gatewayPid) && gatewayPid > 0) {
            await terminateOwnedGateway(gatewayPid, termGraceMs);
        }
        process.exit(1);
    });
}
