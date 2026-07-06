/**
 * Email Connector — 同步路径（IMAP 收信 + SMTP 发信）— 临时复用 email-connector 命名
 * ========================================================================
 *
 * @deprecated_renaming_pending
 *   ⚠️ 本文件与 `apps/web/src/lib/server/connectors/email-connector.ts`
 *   （send 路径：纯 SMTP outbound + ActionReceipt）同名不同实现，
 *   当前是为了避免重复拆分子目录而临时复用 `email/email-connector.ts` 命名。
 *
 *   命名冲突 & 业务边界如下：
 *
 *   | 文件路径                                                | 路径 | 实现                                | 路由                |
 *   |---------------------------------------------------------|------|-------------------------------------|---------------------|
 *   | connectors/email-connector.ts（同名，不在本目录）        | send | SMTP 原生 + 速率限制 + ActionReceipt | /api/connectors/email/send |
 *   | connectors/email/email-connector.ts（本文件）            | sync | IMAPFlow + nodemailer（ToolRegistry） | /api/connectors/email/sync |
 *
 *   二者命名冲突，但业务不同、错误类不同、依赖不同，重写合并成本极高。
 *   本文件实现 ToolRegistry 接口（IMAP 收信 + SMTP 发信），用于询盘邮件自动同步；
 *   另一文件实现 send 路径（手动 + Agent 触发的批量外发）。
 *
 *   ⚠️ 外部 import 必须明确指定相对路径：
 *     - sync 业务 → `import from "@/lib/server/connectors/email/email-connector"`（本文件）
 *     - send 业务 → `import from "@/lib/server/connectors/email-connector"`（另一文件）
 *
 *   TODO(M11+)：本文件重命名为 `email-sync-connector.ts`，消除命名冲突。
 *   届时 /api/connectors/email/sync/route.ts:5 的 import 路径需同步更新。
 *
 * @see connectors/email-connector.ts                 ← send 路径（同级文件，**不在 email/ 子目录**）
 * @see /api/connectors/email/sync/route.ts          ← sync 路径唯一调用方
 * @see AGENTS.md §4.3 受控工具接入
 *
 * —— 实现 ToolRegistry 接口，注册为 'email-imap-smtp' 工具。
 *    组合 IMAP（收信）+ SMTP（发信）能力，供 Route Handler 调用。
 *    凭证全量从环境变量注入，零硬编码。
 *
 * —— 本文件只做"如何发邮件/解析邮件"等纯 I/O 操作；
 *    不关心谁触发、riskLevel/automationLevel 或者是运行日志记录。
 */
import type { ImapFlow } from "imapflow"
import type { Transporter } from "nodemailer"
import {
  createImapClient,
  fetchUnseenEmails,
  markAsSeen,
  loadImapConfig,
  type EmailSummary,
  type ImapConfig,
} from "./imap-client"
import {
  createSmtpTransporter,
  sendEmail,
  verifySmtpConnection,
  loadSmtpConfig,
  type SendEmailInput,
  type SendEmailResult,
  type SmtpConfig,
} from "./smtp-sender"

/** 工具注册 ID */
export const EMAIL_TOOL_ID = "email-imap-smtp"

/** 工具注册元数据 */
export const EMAIL_TOOL_META = {
  name: EMAIL_TOOL_ID,
  description: "Email 连接器（IMAP 收信 + SMTP 发信），用于外贸询盘邮件处理",
  category: "connector",
  scopes: ["read", "send"],
  riskLevel: "medium" as const, // 发信为对外可见操作，标 medium
}

/** 连接器实例（含已认证的 IMAP + SMTP 客户端） */
export interface EmailConnector {
  /** 工具 ID */
  toolId: string
  /** 拉取未读邮件 */
  fetchUnseen(maxCount?: number): Promise<EmailSummary[]>
  /** 标记已读 */
  markSeen(uids: number[]): Promise<void>
  /** 发送邮件 */
  send(input: SendEmailInput): Promise<SendEmailResult>
  /** 验证 SMTP 连接 */
  verifySmtp(): Promise<{ ok: boolean; error?: string }>
  /** 释放连接资源 */
  dispose(): Promise<void>
}

/**
 * 创建 Email 连接器实例。
 * —— IMAP 客户端在首次 fetchUnseen 时惰性连接；
 *    SMTP transporter 在首次 send 时惰性创建。
 *
 * @param imapCfg IMAP 配置（可选，默认从环境变量加载）
 * @param smtpCfg SMTP 配置（可选，默认从环境变量加载）
 */
export function createEmailConnector(
  imapCfg?: ImapConfig,
  smtpCfg?: SmtpConfig,
): EmailConnector {
  const imapConfig = imapCfg ?? loadImapConfig()
  const smtpConfig = smtpCfg ?? loadSmtpConfig()

  let imapClient: ImapFlow | null = null
  let smtpTransporter: Transporter | null = null

  /** 确保 IMAP 已连接（惰性） */
  async function ensureImap(): Promise<ImapFlow> {
    if (!imapClient) {
      imapClient = createImapClient(imapConfig)
    }
    await imapClient.connect()
    return imapClient
  }

  /** 确保 SMTP Transporter 已创建（惰性） */
  function ensureSmtp(): Transporter {
    if (!smtpTransporter) {
      smtpTransporter = createSmtpTransporter(smtpConfig)
    }
    return smtpTransporter
  }

  return {
    toolId: EMAIL_TOOL_ID,

    async fetchUnseen(maxCount = 50) {
      const client = await ensureImap()
      return fetchUnseenEmails(client, maxCount)
    },

    async markSeen(uids: number[]) {
      if (uids.length === 0) return
      const client = await ensureImap()
      await markAsSeen(client, uids)
    },

    async send(input: SendEmailInput) {
      const transporter = ensureSmtp()
      return sendEmail(transporter, input)
    },

    async verifySmtp() {
      return verifySmtpConnection(smtpConfig)
    },

    async dispose() {
      if (imapClient) {
        try {
          await imapClient.logout()
        } catch {
          // 静默关闭
        }
        imapClient = null
      }
      if (smtpTransporter) {
        smtpTransporter.close()
        smtpTransporter = null
      }
    },
  }
}

