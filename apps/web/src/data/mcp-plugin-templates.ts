/**
 * 精选 MCP 插件 → MCP Server 接入模板（2026-10-12）
 *
 * 用途：/plugins 插件详情页「MCP 数据接入」配置卡 —— 用户在管理页直接填凭据
 * 一键注册 MCP Server（POST /api/openclaw/mcp，ADMIN 门禁），无需绕行 /brain/mcp。
 * 命令/参数与 /brain/mcp 市场模板同源（single source：以 brain/mcp MARKET 为准同步）。
 *
 * 未命中模板的 MCP 插件（如 Google Workspace MCP 需 Google OAuth 凭据文件）
 * 返回 undefined，详情页降级展示指引卡片。
 */
export interface McpEnvKeySpec {
  key: string;
  label: string;
  placeholder: string;
  /** 可选凭据（留空则不注入该 env） */
  optional?: boolean;
}

export interface McpPluginTemplate {
  /** 注册到 /brain/mcp 的 server 名（与执行面 mcp-executor 寻址一致） */
  serverName: string;
  transport: "stdio";
  command: string;
  args: string[];
  envKeys: McpEnvKeySpec[];
  /** 凭据获取指引（展示在表单上方） */
  credentialHint: string;
  /** 可选：官方控制台/文档链接 */
  docsUrl?: string;
}

/** curated plugin id（external-plugins.json）→ 接入模板 */
export const MCP_PLUGIN_TEMPLATES: Record<string, McpPluginTemplate> = {
  "notion-mcp": {
    serverName: "notion",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@notionhq/notion-mcp-server"],
    envKeys: [
      {
        key: "OPENAPI_MCP_HEADERS",
        label: "Notion 凭据头（JSON）",
        placeholder: '{"Authorization":"Bearer ntn_...","Notion-Version":"2022-06-28"}',
      },
    ],
    credentialHint:
      "在 Notion「Settings → Connections → 新建 Integration（Internal）」创建集成并复制 token（ntn_ 开头），再在 Notion 中把目标页面/数据库显式共享给该集成（未共享的数据不可访问）。",
    docsUrl: "https://www.notion.so/my-integrations",
  },
  "slack-mcp": {
    serverName: "slack",
    transport: "stdio",
    command: "npx",
    args: ["-y", "server-slack"],
    envKeys: [
      { key: "SLACK_BOT_TOKEN", label: "Slack Bot Token", placeholder: "xoxb-..." },
      { key: "SLACK_TEAM_ID", label: "Slack Team ID", placeholder: "T0...", optional: true },
    ],
    credentialHint:
      "在 api.slack.com/apps 创建 App 并安装到工作空间，授予 oauth 权限后复制 Bot User OAuth Token（xoxb 开头）。",
    docsUrl: "https://api.slack.com/apps",
  },
  firecrawl: {
    serverName: "firecrawl",
    transport: "stdio",
    command: "npx",
    args: ["-y", "firecrawl-mcp"],
    envKeys: [
      { key: "FIRECRAWL_API_KEY", label: "Firecrawl API Key", placeholder: "fc-..." },
    ],
    credentialHint: "在 firecrawl.dev 注册并复制 API Key（fc- 开头）。",
    docsUrl: "https://www.firecrawl.dev/app/api-keys",
  },
  "excel-mcp": {
    serverName: "excel",
    transport: "stdio",
    command: "npx",
    args: ["-y", "excel-mcp-server", "--transport", "stdio"],
    envKeys: [
      {
        key: "EXCEL_FILES_PATH",
        label: "Excel 文件目录（可选，默认工作目录）",
        placeholder: "/app/uploads/excel",
        optional: true,
      },
    ],
    credentialHint:
      "无需外部凭据：Excel MCP 直接读写服务器文件系统中的工作簿。可选填写文件目录限定读写范围。",
  },
};

/** 判断精选插件是否为 MCP 数据接入类（id 命中模板 = 可一键接入） */
export function getMcpPluginTemplate(pluginId: string): McpPluginTemplate | undefined {
  return MCP_PLUGIN_TEMPLATES[pluginId];
}
