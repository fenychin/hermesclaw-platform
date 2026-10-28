"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  BadgeCheck,
  Boxes,
  Database,
  Loader2,
  Package,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { fetchWithWorkspace } from "@/lib/api-client";
import { cn } from "@/lib/utils";

interface AvailablePack {
  packId: string;
  packName: string;
  version: string;
  description: string;
  packType: "official-plugin" | "industry-pack";
  operationsCount: number;
  schemaTableCount: number;
  signature: { signed: boolean; valid: boolean; keyId: string | null };
}

interface InstalledPack {
  packId: string;
  packVersion: string;
  status: string;
}

/**
 * ORRIX 官方插件（跨行业能力）
 *
 * 分类约定（B11）：
 * - 官方插件：content-factory / industry-intelligence / industry-intelligence-v2 /
 *   marketing-reference / ecommerce-performance —— 所有行业通用，归入插件系统；
 * - 行业包：按 GICS 行业分类（如 foreign-trade = Industrials / Trading Companies & Distributors）。
 *
 * 官方插件只在本区安装/卸载，与「行业包」页不交叉；侧栏不做展开子菜单。
 */
export function OfficialPluginsSection() {
  const { data: session } = useSession();
  const isAdmin = session?.user?.role === "admin";
  const [plugins, setPlugins] = useState<Array<AvailablePack & { installed: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [availableRes, installedRes] = await Promise.all([
        fetchWithWorkspace("/api/industry-packs/available"),
        fetchWithWorkspace("/api/industry-packs?status=installed&pageSize=50"),
      ]);
      const availableJson = availableRes.ok ? await availableRes.json() : null;
      const installedJson = installedRes.ok ? await installedRes.json() : null;
      const available = (availableJson?.data?.available ?? availableJson?.available ?? []) as AvailablePack[];
      const installed = (installedJson?.data?.packs ?? installedJson?.packs ?? []) as InstalledPack[];
      const installedIds = new Set(installed.map((p) => p.packId));
      setPlugins(
        available
          .filter((p) => p.packType === "official-plugin")
          .map((p) => ({ ...p, installed: installedIds.has(p.packId) })),
      );
    } catch {
      // 静默失败：不阻塞插件页其余内容
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = useCallback(
    async (packId: string) => {
      setBusyId(packId);
      setMessage(null);
      try {
        const res = await fetchWithWorkspace("/api/industry-packs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ packId, confirm: true }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          setMessage(`${packId} 安装失败：${json?.error?.message ?? json?.error ?? res.status}`);
        } else {
          setMessage(`${packId} 安装成功`);
          await load();
        }
      } catch (error) {
        setMessage(`${packId} 安装失败：${error instanceof Error ? error.message : "网络错误"}`);
      } finally {
        setBusyId(null);
      }
    },
    [load],
  );

  const uninstall = useCallback(
    async (packId: string, version: string) => {
      setBusyId(packId);
      setMessage(null);
      try {
        const res = await fetchWithWorkspace(
          `/api/industry-packs/${encodeURIComponent(packId)}/${encodeURIComponent(version)}/uninstall`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ confirm: true }),
          },
        );
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          setMessage(`${packId} 卸载失败：${json?.error?.message ?? json?.error ?? res.status}`);
        } else {
          setMessage(`${packId} 已卸载`);
          await load();
        }
      } catch (error) {
        setMessage(`${packId} 卸载失败：${error instanceof Error ? error.message : "网络错误"}`);
      } finally {
        setBusyId(null);
      }
    },
    [load],
  );

  return (
    <section id="official-plugins" className="rounded-lg border border-border bg-card p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <ShieldCheck className="size-4 text-brand" />
            官方插件（ORRIX 官方 · 跨行业能力）
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            官方插件适用于所有行业的基本套装，在此直接安装/卸载；安装后打开控制台使用。
            行业专属能力请使用「行业包」页（按 GICS 行业分类），两处互不交叉。
          </p>
        </div>
        <Link
          href="/industry-packs"
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors"
        >
          <Package className="size-3.5" /> 行业包
        </Link>
      </div>

      {message && (
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] text-muted-foreground">
          {message}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> 加载官方插件…
        </div>
      ) : plugins.length === 0 ? (
        <div className="text-xs text-muted-foreground">未发现官方插件（请检查 industry-packs 目录）。</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {plugins.map((plugin) => (
            <div key={plugin.packId} className="rounded-lg border border-border p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">{plugin.packName}</span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-1.5 py-0.5 text-[10px]",
                        plugin.installed
                          ? "bg-success/10 text-success border border-success/20"
                          : "bg-muted/50 text-muted-foreground border border-border/40",
                      )}
                    >
                      {plugin.installed ? "已安装" : "未安装"}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-hint">
                    {plugin.packId} · v{plugin.version} · 官方插件
                  </div>
                </div>
                <BadgeCheck className="size-4 shrink-0 text-brand" />
              </div>
              <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                {plugin.description}
              </p>
              <div className="flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <Boxes className="size-3" /> {plugin.operationsCount} operations
                </span>
                <span className="inline-flex items-center gap-1">
                  <Database className="size-3" /> {plugin.schemaTableCount} 张表
                </span>
                <span className={plugin.signature.valid ? "text-success" : "text-hint"}>
                  {plugin.signature.valid ? "✓ 签名有效" : "未签名"}
                </span>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                {plugin.installed ? (
                  <>
                    <button
                      type="button"
                      onClick={() => uninstall(plugin.packId, plugin.version)}
                      disabled={!isAdmin || busyId !== null}
                      title={isAdmin ? "卸载该官方插件" : "仅管理员可卸载"}
                      className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-destructive hover:border-destructive/30 transition-colors disabled:opacity-50"
                    >
                      {busyId === plugin.packId ? <Loader2 className="size-3 animate-spin" /> : <Trash2 className="size-3" />}
                      卸载
                    </button>
                    <Link
                      href={`/industry-packs/${plugin.packId}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-brand hover:border-brand/30 transition-colors"
                    >
                      打开控制台 →
                    </Link>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => install(plugin.packId)}
                    disabled={!isAdmin || busyId !== null}
                    title={isAdmin ? "安装该官方插件" : "仅管理员可安装"}
                    className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[11px] font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
                  >
                    {busyId === plugin.packId ? <Loader2 className="size-3 animate-spin" /> : <Package className="size-3" />}
                    {isAdmin ? "安装" : "需管理员安装"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
