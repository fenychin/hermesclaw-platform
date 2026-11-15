"use client";

/**
 * 官方办公应用（MCP）状态与安装动作（2026-11-09，插件市场）
 *
 * 官方办公应用不再单独分区，而是作为「办公应用」分类下的普通条目并入统一卡片列表：
 * 未安装 → 「安装」按钮；已安装 → 开关（停用 = 移除 MCP 注册并软下架能力）。
 * 安装 = 校验工作区已配置的渠道凭据 → 注册能力 mcp:orrix-* 到 CapabilityRegistry；
 * 安装后 Web 端 Agent 与 IM 端 Agent 共用同一工具集。
 */
import { useCallback, useEffect, useState } from "react";
import { fetchWithWorkspace } from "@/lib/api-client";
import { useUser } from "@/hooks/use-user";

export interface OfficialOfficeApp {
  pluginId: string;
  name: string;
  description: string;
  /** 卡片图标（与市场其他条目同口径的 emoji） */
  icon: string;
  capabilityId: string;
}

/** 官方办公应用清单（与 /api/plugins/official/[pluginId]/install 的 OFFICIAL_PLUGINS 对齐） */
export const OFFICIAL_OFFICE_APPS: OfficialOfficeApp[] = [
  {
    pluginId: "feishu-mcp",
    name: "飞书官方办公应用",
    description:
      "会话 / 消息 / 云文档 / 任务读写；Web 端与飞书端 Agent 共用同一工具集（官方 MCP 插件）",
    icon: "📘",
    capabilityId: "mcp:orrix-feishu",
  },
  {
    pluginId: "wecom-mcp",
    name: "企业微信官方办公应用",
    description: "应用消息 / 部门 / 成员读写；与飞书插件同 schema 的公共子集（官方 MCP 插件）",
    icon: "💼",
    capabilityId: "mcp:orrix-wecom",
  },
  {
    pluginId: "slack-mcp",
    name: "Slack 官方办公应用",
    description:
      "频道 / 消息 / 成员读写；与飞书插件同 schema 的公共子集（安装时填写 Bot Token 即可）",
    icon: "#️⃣",
    capabilityId: "mcp:orrix-slack",
  },
];

export interface OfficialAppInstallState {
  installed: boolean;
  version: string | null;
}

/** 安装/停用结果（失败原因直接上屏，不抛异常打断卡片交互） */
export type OfficialAppActionResult =
  | { ok: true }
  | { ok: false; error: string; status?: number };

export interface OfficialOfficeAppsApi {
  state: Record<string, OfficialAppInstallState>;
  loading: boolean;
  /** 正在操作的应用 pluginId（与市场卡片的 busy 同口径） */
  busyId: string | null;
  install: (app: OfficialOfficeApp) => Promise<OfficialAppActionResult>;
  uninstall: (app: OfficialOfficeApp) => Promise<OfficialAppActionResult>;
  /**
   * 2026-11-15：Slack 安装时直接提交 Bot Token（免先去设置页）。
   * 服务端校验通过后加密落库为工作区 Slack 凭据，再注册 MCP。
   */
  installWithBotToken: (app: OfficialOfficeApp, botToken: string) => Promise<OfficialAppActionResult>;
}

export function useOfficialOfficeApps(): OfficialOfficeAppsApi {
  const [state, setState] = useState<Record<string, OfficialAppInstallState>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  // 2026-11-15：workspaceId 由 AppShell 在客户端 mount 后注入。
  // 首次 GET 若早于注入会不带 x-workspace-id（服务端按成员关系解析），
  // 与后续安装请求的工作空间可能不一致，造成「安装成功但刷新显示未安装」的假象。
  // 订阅 workspaceId 并在其就绪/变化时重拉，确保读写落在同一工作空间。
  const workspaceId = useUser((s) => s.workspaceId);

  const load = useCallback(async () => {
    try {
      const entries = await Promise.all(
        OFFICIAL_OFFICE_APPS.map(async (app) => {
          const res = await fetchWithWorkspace(`/api/plugins/official/${app.pluginId}/install`);
          if (!res.ok) return [app.pluginId, { installed: false, version: null }] as const;
          const json = await res.json().catch(() => ({}));
          // GET 统一走 successResponse → { success, data }
          const d = json?.data ?? json ?? {};
          return [app.pluginId, { installed: Boolean(d.installed), version: d.version ?? null }] as const;
        }),
      );
      setState(Object.fromEntries(entries));
    } catch {
      // 静默失败：状态不可用时按未安装展示，不阻断市场浏览
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- workspaceId 变化需重拉（见上方注释），load 通过 fetchWithWorkspace 实时读取 store
  }, [load, workspaceId]);

  const run = useCallback(
    async (
      app: OfficialOfficeApp,
      action: "install" | "uninstall",
      credentials?: Record<string, string>,
    ): Promise<OfficialAppActionResult> => {
      setBusyId(app.pluginId);
      try {
        const res = await fetchWithWorkspace(`/api/plugins/official/${app.pluginId}/install`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(credentials ? { action, credentials } : { action }),
          signal: AbortSignal.timeout(60_000),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          // errorResponse → { success: false, error: "..." }（error 为字符串，不是对象）
          return {
            ok: false,
            error: typeof json?.error === "string" ? json.error : (json?.message ?? "操作失败"),
            status: res.status,
          };
        }
        // 本地即时补丁：POST 成功即翻转开关，不等全量清单 refetch
        setState((prev) => ({
          ...prev,
          [app.pluginId]: {
            installed: action === "install",
            version: prev[app.pluginId]?.version ?? null,
          },
        }));
        // 服务端回读确认：避免「界面显示已安装、刷新后又变回安装」的假象
        void load();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.name === "TimeoutError"
                ? "请求超时，请稍后重试"
                : err.message
              : "操作失败",
        };
      } finally {
        setBusyId(null);
      }
    },
    [load],
  );

  const install = useCallback((app: OfficialOfficeApp) => run(app, "install"), [run]);
  const uninstall = useCallback((app: OfficialOfficeApp) => run(app, "uninstall"), [run]);
  const installWithBotToken = useCallback(
    (app: OfficialOfficeApp, botToken: string) => run(app, "install", { botToken }),
    [run],
  );

  return { state, loading, busyId, install, uninstall, installWithBotToken };
}
