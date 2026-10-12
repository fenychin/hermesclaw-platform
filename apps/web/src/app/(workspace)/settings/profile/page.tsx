"use client";

import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { signIn, signOut } from "next-auth/react";
import {
  Mail,
  Upload,
  LogOut,
  Trash2,
  Loader2,
  Save,
  Smartphone,
  ShieldCheck,
  Check,
  Link2,
} from "lucide-react";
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
  connections?: {
    google: { connected: boolean };
    twitter: { connected: boolean };
    discord: { connected: boolean };
  };
}

// 自定义精美 Switch 开关组件（与偏好设置页一致，避免重复引入全局开关）
function Switch({ checked, onChange }: { checked: boolean; onChange: (val: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out outline-none ${
        checked ? "bg-brand" : "bg-muted"
      }`}
    >
      <span
        className={`pointer-events-none inline-block size-4 transform rounded-full bg-foreground shadow-lg transition duration-200 ease-in-out ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

// 第三方账号配置（仅展示真实可用的 provider，不含抖音 / Apple ID）
const OAUTH_PROVIDERS = [
  { key: "google" as const, label: "Google", desc: "使用 Google 账号快速登录" },
  { key: "twitter" as const, label: "X（Twitter）", desc: "使用 X 账号快速登录" },
  { key: "discord" as const, label: "Discord", desc: "使用 Discord 账号快速登录" },
];

export default function ProfileSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<ProfileData>({});
  const [nameValue, setNameValue] = useState("");
  const [nameDirty, setNameDirty] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [privacyMode, setPrivacyMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("privacy-mode") === "true";
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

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
            connections: data.connections,
          });
          setNameValue(data.name || "");
        }
      } catch {
        toast.error("拉取个人资料失败");
      } finally {
        setLoading(false);
      }
    }
    fetchProfile();
  }, []);

  const userEmail = profile.email || "";
  const userAvatar = profile.avatar || null;
  const userInitial = userEmail ? userEmail.charAt(0).toUpperCase() : "?";
  const connections = profile.connections;

  const handleNameSave = async () => {
    const trimmed = nameValue.trim();
    if (!trimmed) {
      toast.error("昵称不能为空");
      return;
    }
    setSavingName(true);
    try {
      const res = await fetchWithWorkspace("/api/settings/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (res.ok) {
        setProfile((prev) => ({ ...prev, name: trimmed }));
        setNameValue(trimmed);
        setNameDirty(false);
        toast.success("昵称已更新");
      } else {
        toast.error("更新昵称失败");
      }
    } catch {
      toast.error("更新昵称失败，请稍后重试");
    } finally {
      setSavingName(false);
    }
  };

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      toast.error("请选择图片文件");
      e.target.value = "";
      return;
    }

    setUploadingAvatar(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("autoParse", "false");

      const uploadRes = await fetchWithWorkspace("/api/files/upload", {
        method: "POST",
        body: form,
      });

      if (!uploadRes.ok) {
        throw new Error("upload failed");
      }

      const uploadData = await uploadRes.json();
      const url = uploadData?.file?.url;
      if (!url) {
        throw new Error("no url");
      }

      const saveRes = await fetchWithWorkspace("/api/settings/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatar: url }),
      });
      if (!saveRes.ok) {
        throw new Error("save profile failed");
      }

      setProfile((prev) => ({ ...prev, avatar: url }));
      toast.success("头像已更新");
    } catch {
      toast.error("上传头像失败，请稍后重试");
    } finally {
      setUploadingAvatar(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleBind = async (platform: "google" | "twitter" | "discord") => {
    if (platform === "google") {
      try {
        // 登录态下调用 OAuth，完成当前账户与 Google 的关联绑定
        await signIn("google", { callbackUrl: "/settings/profile" });
      } catch {
        toast.error("绑定失败，请稍后重试");
      }
      return;
    }
    // X / Discord 未配置为新绑定 provider，仅支持已绑定账户的解绑
    toast.info("该平台暂未开放绑定");
  };

  const handleDisconnect = async (platform: "google" | "twitter" | "discord") => {
    setDisconnecting(platform);
    try {
      const res = await fetchWithWorkspace("/api/settings/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disconnect", platform }),
      });
      if (res.ok) {
        setProfile((prev) => {
          const next = prev.connections
            ? { ...prev.connections, [platform]: { connected: false } }
            : prev.connections;
          return { ...prev, connections: next };
        });
        toast.success(`已解绑 ${OAUTH_PROVIDERS.find((p) => p.key === platform)?.label}`);
      } else {
        toast.error("解绑失败，请稍后重试");
      }
    } catch {
      toast.error("解绑失败，请稍后重试");
    } finally {
      setDisconnecting(null);
    }
  };

  const handlePrivacyToggle = (val: boolean) => {
    setPrivacyMode(val);
    localStorage.setItem("privacy-mode", String(val));
    if (val) {
      toast.info("隐私模式已开启");
    } else {
      toast.info("隐私模式已关闭");
    }
  };

  if (loading) {
    return (
      <div className="space-y-8 select-none font-sans">
        <div className="space-y-1.5">
          <Skeleton className="h-7 w-28 bg-muted" />
          <Skeleton className="h-4 w-72 bg-muted" />
        </div>
        <div className="space-y-6">
          <Skeleton className="h-32 w-full bg-card rounded-lg" />
          <Skeleton className="h-40 w-full bg-card rounded-lg" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8 font-sans">
      {/* 标题 */}
      <div className="space-y-1.5 border-b border-border pb-5 select-none">
        <div className="text-foreground text-2xl font-bold">个人资料</div>
        <p className="text-muted-foreground text-sm">
          个性化设置他人在 ORRIX 上如何查看与你互动
        </p>
      </div>

      {/* 区块 1: 基本资料 —— 头像(上传) + 昵称(编辑) + 邮箱(只读) */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-5">
        <div className="text-foreground text-sm font-semibold select-none">基本资料</div>

        {/* 头像 */}
        <div className="flex items-center gap-5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="relative size-16 rounded-full bg-card border border-border flex items-center justify-center overflow-hidden shrink-0 group cursor-pointer hover:ring-2 hover:ring-brand/40 transition-all"
            title="点击上传头像"
          >
            {uploadingAvatar ? (
              <Loader2 className="size-5 text-muted-foreground animate-spin" />
            ) : userAvatar ? (
              <img src={userAvatar} alt="Avatar" className="size-full object-cover" />
            ) : (
              <span className="text-muted-foreground text-lg font-bold">{userInitial}</span>
            )}
            <span className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
              <Upload className="size-4 text-white" />
            </span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleAvatarChange}
          />
          <div className="space-y-1.5">
            <p className="text-foreground text-sm font-medium select-none">个人头像</p>
            <p className="text-muted-foreground text-[11px] select-none leading-relaxed">
              支持 PNG / JPG / GIF / WEBP / SVG，点击头像即可上传
            </p>
          </div>
        </div>

        <div className="h-px bg-border/60" />

        {/* 昵称 */}
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:gap-3">
          <div className="flex-1 flex flex-col gap-1.5">
            <label className="text-muted-foreground text-xs font-medium select-none">昵称</label>
            <Input
              type="text"
              value={nameValue}
              maxLength={40}
              onChange={(e) => {
                setNameValue(e.target.value);
                setNameDirty(true);
              }}
              placeholder="请输入昵称"
              className="bg-transparent border-border text-foreground h-10"
            />
          </div>
          <Button
            type="button"
            variant="brand"
            className="h-10 px-4 rounded-lg"
            disabled={savingName || !nameDirty}
            onClick={handleNameSave}
          >
            {savingName ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            保存昵称
          </Button>
        </div>

        <div className="h-px bg-border/60" />

        {/* 邮箱 */}
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:gap-3">
          <div className="flex-1 flex flex-col gap-1.5">
            <label className="text-muted-foreground text-xs font-medium select-none">账号邮箱</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <Input
                type="email"
                value={userEmail}
                readOnly
                className="bg-transparent border-border text-muted-foreground h-10 pl-9 select-all cursor-not-allowed focus-visible:ring-0 focus-visible:border-border"
              />
            </div>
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

      {/* 区块 2: 第三方账号绑定 —— 真实 provider（不含抖音 / Apple ID） */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-4">
        <div className="text-foreground text-sm font-semibold select-none">账号绑定</div>
        <p className="text-muted-foreground text-[11px] select-none leading-relaxed">
          绑定第三方账号后可一键登录，不影响当前密码登录方式
        </p>

        <div className="space-y-3">
          {OAUTH_PROVIDERS.map((provider) => {
            const connected = connections?.[provider.key]?.connected;
            return (
              <div
                key={provider.key}
                className="flex items-center justify-between gap-3 border border-border rounded-lg px-4 py-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex size-9 items-center justify-center rounded-md bg-brand/10 text-brand shrink-0">
                    <Link2 className="size-4" />
                  </div>
                  <div className="min-w-0 select-none">
                    <div className="text-foreground text-sm font-medium">{provider.label}</div>
                    <div className="text-[10px] text-muted-foreground/60 mt-0.5 truncate">
                      {provider.desc}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {connected ? (
                    <>
                      <span className="inline-flex items-center gap-1 text-[10px] text-brand font-semibold select-none">
                        <Check className="size-3" />
                        已绑定
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="h-7 px-3 rounded-md text-destructive border-destructive/30 hover:bg-destructive/10 bg-card"
                        disabled={disconnecting === provider.key}
                        onClick={() => handleDisconnect(provider.key)}
                      >
                        {disconnecting === provider.key ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          "解绑"
                        )}
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="text-[10px] text-muted-foreground/60 select-none">
                        未绑定
                      </span>
                      {provider.key === "google" ? (
                        <Button
                          type="button"
                          variant="brand"
                          size="xs"
                          className="h-7 px-3 rounded-md"
                          onClick={() => handleBind("google")}
                        >
                          <Link2 className="size-3" />
                          绑定
                        </Button>
                      ) : (
                        <span className="text-[10px] text-muted-foreground/40 select-none">
                          暂未开放绑定
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 区块 3: 账号安全 —— 手机号占位 + 退出登录 */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-4">
        <div className="text-foreground text-sm font-semibold select-none">账号安全</div>

        {/* 手机号占位（无后端字段，诚实降级） */}
        <div className="flex items-center justify-between gap-3 border border-border rounded-lg px-4 py-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex size-9 items-center justify-center rounded-md bg-muted text-muted-foreground shrink-0">
              <Smartphone className="size-4" />
            </div>
            <div className="min-w-0 select-none">
              <div className="text-foreground text-sm font-medium">手机号</div>
              <div className="text-[10px] text-muted-foreground/60 mt-0.5">
                用于接收安全提醒与账号找回
              </div>
            </div>
          </div>
          <span className="text-[10px] text-muted-foreground/40 select-none shrink-0">
            暂未支持
          </span>
        </div>

        <div className="h-px bg-border/60" />

        {/* 退出登录 */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex size-9 items-center justify-center rounded-md bg-muted text-muted-foreground shrink-0">
              <LogOut className="size-4" />
            </div>
            <div className="min-w-0 select-none">
              <div className="text-foreground text-sm font-medium">退出登录</div>
              <div className="text-[10px] text-muted-foreground/60 mt-0.5">
                退出后需重新登录才能使用
              </div>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 px-3 rounded-md border-border bg-card text-foreground hover:bg-accent"
            onClick={async () => {
              await signOut({ callbackUrl: "/login" });
            }}
          >
            <LogOut className="size-3.5" />
            退出登录
          </Button>
        </div>
      </div>

      {/* 区块 4: 隐私模式（纯前端 localStorage 占位降级） */}
      <div className="bg-card border border-border rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex size-9 items-center justify-center rounded-md bg-brand/10 text-brand shrink-0">
              <ShieldCheck className="size-4" />
            </div>
            <div className="min-w-0 select-none">
              <div className="text-foreground text-sm font-medium">隐私模式</div>
              <div className="text-[10px] text-muted-foreground/60 mt-0.5">
                开启后隐藏头像与在线状态，避免他人打扰
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-[10px] text-muted-foreground/60 select-none">
              {privacyMode ? "已开启" : "已关闭"}
            </span>
            <Switch checked={privacyMode} onChange={handlePrivacyToggle} />
          </div>
        </div>
      </div>

      {/* 区块 5: 注销账号（无后端接口，诚实降级为提示） */}
      <div className="bg-card border border-destructive/30 rounded-lg p-5 space-y-4">
        <div className="text-destructive text-sm font-semibold select-none">注销账号</div>
        <p className="text-muted-foreground text-[11px] select-none leading-relaxed">
          注销后将无法恢复，您的工作区数据、智能体与历史记录将被永久删除。此功能暂未开放，如需注销请联系系统管理员。
        </p>
        <Button
          type="button"
          variant="destructive"
          className="h-9 px-4 rounded-lg"
          disabled
        >
          <Trash2 className="size-3.5" />
          注销账号（暂未开放）
        </Button>
      </div>
    </div>
  );
}
