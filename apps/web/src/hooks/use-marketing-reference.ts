"use client";

/**
 * marketing-reference 本地参考素材库 Hook。
 *
 * 数据源：/marketing-reference/manifest.json（包 assets 经通用静态路由提供，
 * 由 industry-packs/marketing-reference/scripts/sync-reference-assets.mjs 产出）。
 * 加载失败静默降级（返回空 Map，调用方回退到原有占位/封面链路）。
 * 语义：参考素材仅作封面占位展示，正式封面仍以 coverAssetId（素材库 Asset）为最高优先级。
 */
import { useEffect, useMemo, useState } from "react";

export type ReferenceItem = {
  group: "hero" | "presets" | "styles";
  category: string | null;
  name: string;
  templateCode: string | null;
  /** 多模板映射：一个参考素材可作为多个模板的封面（templateCode 为首元素兼容字段） */
  templateCodes?: string[] | null;
  width: number | null;
  height: number | null;
  file: string | null;
  videoFile: string | null;
  fileBytes?: number | null;
  videoFileBytes?: number | null;
};

export type ReferenceLibrary = {
  source: string;
  counts: { total: number; withVideo: number };
  items: ReferenceItem[];
};

const REF_BASE = "/marketing-reference";

export function refUrl(rel: string): string {
  return `${REF_BASE}/${rel.replace(/^\/+/, "")}`;
}

export function useMarketingReference(): {
  manifest: ReferenceLibrary | null;
  byCode: Map<string, ReferenceItem>;
} {
  const [manifest, setManifest] = useState<ReferenceLibrary | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${REF_BASE}/manifest.json`);
        if (!res.ok) return;
        const data = (await res.json()) as ReferenceLibrary;
        if (!cancelled && Array.isArray(data.items)) setManifest(data);
      } catch {
        // 参考素材库缺失不阻塞页面主链路
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const byCode = useMemo(() => {
    const map = new Map<string, ReferenceItem>();
    for (const item of manifest?.items ?? []) {
      if (!item.file) continue;
      const codes = item.templateCodes ?? (item.templateCode ? [item.templateCode] : []);
      for (const code of codes) map.set(code, item);
    }
    return map;
  }, [manifest]);

  return { manifest, byCode };
}
