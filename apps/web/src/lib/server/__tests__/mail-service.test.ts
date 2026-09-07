/**
 * mail-service SMTP TLS 安全配置单测（FIND-01 修复验证）
 *
 * 覆盖：
 * 1. STARTTLS 路径（SMTP_TLS=true 且端口非 465）默认校验服务器证书（rejectUnauthorized: true）
 * 2. 仅显式 SMTP_ALLOW_INSECURE_TLS=true 才关闭证书校验（逃生门），并输出 warn 日志
 * 3. 465 端口 secure 直连路径不注入 tls 配置（证书校验由 secure 通道默认行为接管）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCreateTransport = vi.fn();
const mockSendMail = vi.fn();
const mockLoggerWarn = vi.fn();
const mockLoggerInfo = vi.fn();
const mockLoggerError = vi.fn();

vi.mock("nodemailer", () => ({
  createTransport: (...args: unknown[]) => mockCreateTransport(...args),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: (...a: unknown[]) => mockLoggerInfo(...a),
    warn: (...a: unknown[]) => mockLoggerWarn(...a),
    error: (...a: unknown[]) => mockLoggerError(...a),
  },
}));

vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn(async () => {}),
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async () => {}),
  actorFromSession: vi.fn(async () => "system"),
}));

/**
 * 动态加载被测模块：mail-service 在模块顶层读取 process.env 之外的配置，
 * 但 transporter 配置在每次 sendMail 调用时构造，因此用 resetModules + 重设 env
 * 的方式隔离用例间的 SMTP_ALLOW_INSECURE_TLS 状态。
 */
async function loadService() {
  vi.resetModules();
  const mod = await import("../mail-service");
  return mod.sendMail;
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.SMTP_ALLOW_INSECURE_TLS;
  process.env.NODE_ENV = "production";
  process.env.SMTP_HOST = "smtp.example.com";
  process.env.SMTP_USER = "user@example.com";
  process.env.SMTP_PASSWORD = "[REDACTED]";
  mockSendMail.mockResolvedValue({ messageId: "test-message-id" });
  mockCreateTransport.mockReturnValue({ sendMail: mockSendMail });
});

describe("mail-service SMTP TLS 证书校验（FIND-01）", () => {
  it("STARTTLS 路径默认校验服务器证书（未设 SMTP_ALLOW_INSECURE_TLS 时 rejectUnauthorized 为 true）", async () => {
    process.env.SMTP_TLS = "true";
    process.env.SMTP_PORT = "587";

    const sendMail = await loadService();
    await sendMail({ to: "a@b.com", subject: "s", html: "<p>hi</p>" });

    expect(mockCreateTransport).toHaveBeenCalledTimes(1);
    const opts = mockCreateTransport.mock.calls[0][0] as {
      secure: boolean;
      requireTLS?: boolean;
      tls?: { rejectUnauthorized: boolean };
    };
    expect(opts.secure).toBe(false);
    expect(opts.requireTLS).toBe(true);
    expect(opts.tls?.rejectUnauthorized).toBe(true);
    expect(mockSendMail).toHaveBeenCalled();
  });

  it("仅显式 SMTP_ALLOW_INSECURE_TLS=true 才关闭证书校验，并输出 warn 告警", async () => {
    process.env.SMTP_TLS = "true";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_ALLOW_INSECURE_TLS = "true";

    const sendMail = await loadService();
    await sendMail({ to: "a@b.com", subject: "s", html: "<p>hi</p>" });

    const opts = mockCreateTransport.mock.calls[0][0] as {
      tls?: { rejectUnauthorized: boolean };
    };
    expect(opts.tls?.rejectUnauthorized).toBe(false);
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.stringContaining("SMTP_ALLOW_INSECURE_TLS"),
      expect.objectContaining({ host: "smtp.example.com", port: 587 }),
    );
  });

  it("SMTP_ALLOW_INSECURE_TLS 非 true 值（如 1/yes）不生效，仍保持证书校验", async () => {
    process.env.SMTP_TLS = "true";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_ALLOW_INSECURE_TLS = "1";

    const sendMail = await loadService();
    await sendMail({ to: "a@b.com", subject: "s", html: "<p>hi</p>" });

    const opts = mockCreateTransport.mock.calls[0][0] as {
      tls?: { rejectUnauthorized: boolean };
    };
    expect(opts.tls?.rejectUnauthorized).toBe(true);
    expect(mockLoggerWarn).not.toHaveBeenCalledWith(
      expect.stringContaining("SMTP_ALLOW_INSECURE_TLS"),
      expect.anything(),
    );
  });

  it("465 端口 secure 直连路径不注入 STARTTLS/tls 配置（安全默认由 secure 通道接管）", async () => {
    process.env.SMTP_TLS = "true";
    process.env.SMTP_PORT = "465";

    const sendMail = await loadService();
    await sendMail({ to: "a@b.com", subject: "s", html: "<p>hi</p>" });

    const opts = mockCreateTransport.mock.calls[0][0] as {
      secure: boolean;
      requireTLS?: boolean;
      tls?: unknown;
    };
    expect(opts.secure).toBe(true);
    expect(opts.requireTLS).toBeUndefined();
    expect(opts.tls).toBeUndefined();
  });

  it("SMTP_TLS 未开启时同样不注入 STARTTLS/tls 配置", async () => {
    process.env.SMTP_PORT = "587";
    delete process.env.SMTP_TLS;

    const sendMail = await loadService();
    await sendMail({ to: "a@b.com", subject: "s", html: "<p>hi</p>" });

    const opts = mockCreateTransport.mock.calls[0][0] as {
      secure: boolean;
      requireTLS?: boolean;
      tls?: unknown;
    };
    expect(opts.secure).toBe(false);
    expect(opts.requireTLS).toBeUndefined();
    expect(opts.tls).toBeUndefined();
  });
});
