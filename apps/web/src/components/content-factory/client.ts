/**
 * Content Factory 前端共享工具 —— 行类型 + fetch 封装（M1 品牌上下文层）
 *
 * - BrandKit / Product / Asset 行类型从生成的 Prisma client type-only 导入
 * - contentFactoryFetch 统一注入 x-workspace-id（与 use-content-factory.ts 的 factoryFetch 同约定）
 */
import type { Asset, BrandKit, Product } from "@/generated/prisma-v3/client";
import { useUser } from "@/hooks/use-user";

export type { Asset, BrandKit, Product };

export type LicenseStatus = "declared" | "undecided" | "rejected";

export const LICENSE_STATUS_META: Record<
  LicenseStatus,
  { label: string; className: string }
> = {
  declared: {
    label: "已授权",
    className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  undecided: {
    label: "未声明",
    className: "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  rejected: {
    label: "已拒绝",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
};

/** 统一 fetch：带 workspace 头；业务失败抛 Error(message) */
export async function contentFactoryFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": useUser.getState().workspaceId,
      ...(init?.headers ?? {}),
    },
  });
  const json = await res
    .json()
    .catch(() => ({ success: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.success === false) {
    throw new Error(json.error ?? json.message ?? `HTTP ${res.status}`);
  }
  return json.data as T;
}

/** Json 列（string[] | null）→ 安全 string[]；脏数据项过滤 */
export function toJsonArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
}

/** 逗号/中文逗号/换行分隔输入 → string[]（裁剪、去空、去重） */
export function parseListInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,，]/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}
