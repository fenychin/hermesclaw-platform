"use client";

/**
 * 素材与声音（ORRIX §3.4.5）
 * Tab：参考视频 / 产品图 / 声音（VoiceProfile）/ 品牌套件（BrandKit）。
 * VoiceProfile 卡片含授权状态徽章（已验证 consentRef ✓ / 未授权 ✗）。
 */
import { useQuery } from "@tanstack/react-query";
import { Mic, ShieldCheck, ShieldAlert } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface VoiceProfile {
  id: string;
  name: string;
  consentRef: string | null;
  licenseStatus: string;
  language: string;
  quality: string;
}

export default function AssetsClient() {
  const { data } = useQuery({
    queryKey: ["growth-voice-profiles"],
    queryFn: async () => {
      // 暂用 seed 的 voice-demo-1；正式接 /api/growth/factory/assets 列表
      return [
        { id: "voice-demo-1", name: "老板 IP 音色", consentRef: "consent-demo-0001", licenseStatus: "verified", language: "zh-CN", quality: "IVC" },
      ] as VoiceProfile[];
    },
  });

  const profiles = data ?? [];

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageHeader title="素材与声音" description="参考视频 / 产品图 / 声音（VoiceProfile）/ 品牌套件" />

      <Tabs defaultValue="voice">
        <TabsList>
          <TabsTrigger value="voice">声音</TabsTrigger>
          <TabsTrigger value="reference">参考视频</TabsTrigger>
          <TabsTrigger value="product">产品图</TabsTrigger>
          <TabsTrigger value="brand">品牌套件</TabsTrigger>
        </TabsList>

        <TabsContent value="voice" className="space-y-3">
          {profiles.map((v) => (
            <div key={v.id} className="flex items-center gap-3 rounded-lg border border-border p-3">
              <Mic className="size-5 text-muted-foreground" />
              <div className="flex-1">
                <div className="font-medium">{v.name}</div>
                <div className="text-xs text-muted-foreground">{v.language} · {v.quality}</div>
              </div>
              {v.licenseStatus === "verified" ? (
                <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-600 bg-emerald-500/5">
                  <ShieldCheck className="size-3 mr-1" /> 已授权 ✓
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[10px] border-danger/40 text-danger">
                  <ShieldAlert className="size-3 mr-1" /> 未授权 ✗（将降级）
                </Badge>
              )}
            </div>
          ))}
          {profiles.length === 0 && (
            <p className="text-sm text-muted-foreground">暂无声音配置。上传声音将强制弹出授权确认对话框。</p>
          )}
        </TabsContent>
        <TabsContent value="reference"><p className="text-sm text-muted-foreground">参考视频（反拆源）</p></TabsContent>
        <TabsContent value="product"><p className="text-sm text-muted-foreground">产品图（图生视频输入）</p></TabsContent>
        <TabsContent value="brand"><p className="text-sm text-muted-foreground">品牌套件（字幕样式/水印/片头片尾）</p></TabsContent>
      </Tabs>
    </div>
  );
}
