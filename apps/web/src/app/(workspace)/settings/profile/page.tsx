"use client";

import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchWithWorkspace } from "@/lib/api-client";

/**
 * 个人资料数据结构（与 GET /api/settings/profile 响应对齐）
 * —— 单一数据源：API → DB（Prisma User 表），不再混用 session 兜底
 */
interface ProfileData {
  name?: string | null;
  email?: string | null;
  avatar?: string | null;
  joinedAt?: string | null;
}

export default function ProfileSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<ProfileData>({});

  // 初始化拉取数据 —— API 为唯一数据源
  useEffect(() => {
    async function fetchProfile() {
      try {
        const res = await fetchWithWorkspace("/api/settings/profile");
        if (res.ok) {
          const data = await res.json();
          setProfile({
            name: data.name,
            email: data.email,
            avatar: data.avatar,
            joinedAt: data.joinedAt,
          });
        }
      } catch (err) {
        toast.error("拉取个人资料失败");
      } finally {
        setLoading(false);
      }
    }
    fetchProfile();
  }, []);

  if (loading) {
    return (
      <div className="space-y-8 select-none font-sans">
        <div className="space-y-1.5">
          <Skeleton className="h-7 w-28 bg-muted" />
          <Skeleton className="h-4 w-72 bg-muted" />
        </div>
        <div className="space-y-6">
          <Skeleton className="h-28 w-full bg-card rounded-lg" />
          <Skeleton className="h-40 w-full bg-card rounded-lg" />
        </div>
      </div>
    );
  }

  const userEmail = profile.email || "";
  const userAvatar = profile.avatar || null;
  const userInitial = userEmail ? userEmail.charAt(0).toUpperCase() : "?";

  return (
    <div className="space-y-8 font-sans">
      {/* 标题 */}
      <div className="space-y-1.5 border-b border-border pb-5 select-none">
        <div className="text-foreground text-2xl font-bold">个人资料</div>
        <p className="text-muted-foreground text-sm">
          个性化设置他人在 ORRIX 上如何查看与你互动
        </p>
      </div>

      {/* 区块 1: 头像（只读展示，上传链路未实装，移除 mock 入口） */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-4">
        <div className="text-foreground text-sm font-semibold select-none">个人头像</div>
        <div className="flex items-center gap-5">
          <div className="size-16 rounded-full bg-card border border-border flex items-center justify-center overflow-hidden shrink-0">
            {userAvatar ? (
              <img src={userAvatar} alt="Avatar" className="size-full object-cover" />
            ) : (
              <span className="text-muted-foreground text-lg font-bold">{userInitial}</span>
            )}
          </div>
          <div className="space-y-2">
            <p className="text-muted-foreground text-[10px] select-none leading-relaxed">
              头像暂不支持自助上传，如需更换请联系系统管理员。
            </p>
          </div>
        </div>
      </div>

      {/* 区块 2: 邮箱（只读，变更需走管理员流程） */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-4">
        <div className="text-foreground text-sm font-semibold select-none">账号邮箱</div>
        <div className="flex gap-3 max-w-md">
          <div className="flex-1">
            <Input
              type="email"
              value={userEmail}
              readOnly
              className="bg-transparent border-border text-muted-foreground h-10 select-all cursor-not-allowed focus-visible:ring-0 focus-visible:border-border"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-10 px-4 rounded-lg bg-card hover:bg-accent text-foreground border border-border"
            onClick={() => toast.info("更改邮箱功能需联系系统管理员")}
          >
            更改邮箱
          </Button>
        </div>
        {profile.joinedAt && (
          <p className="text-muted-foreground text-[10px] select-none">
            账号创建于 {profile.joinedAt}
          </p>
        )}
      </div>
    </div>
  );
}
