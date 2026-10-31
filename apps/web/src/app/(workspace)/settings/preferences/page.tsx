"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Save } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useTheme } from "@/components/theme-provider";
import { fetchWithWorkspace } from "@/lib/api-client";
import { setLangCookie } from "@/i18n/lang-cookie";
import { normalizeLocale } from "@/i18n/locales";

// Zod 字段校验规则
// defaultWorkspace 接受空字符串：当用户暂无工作区成员关系时不应阻断表单提交
const preferencesSchema = z.object({
  theme: z.enum(["dark", "light", "system"]),
  language: z.enum(["zh-CN", "en-US", "zh-HK"]),
  defaultWorkspace: z.string(),
  emailNotifications: z.object({
    taskCompleted: z.boolean(),
    workflowFailed: z.boolean(),
    approvalPending: z.boolean(),
    weeklySummary: z.boolean(),
  }),
  systemNotifications: z.object({
    approvalRequest: z.boolean(),
    proposalGenerated: z.boolean(),
    connectorFailure: z.boolean(),
  }),
});

type PreferencesFormValues = z.infer<typeof preferencesSchema>;

// 自定义精美 Switch 开关组件 (带 transition 动画)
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
        className={`pointer-events-none inline-block size-4 transform rounded-full bg-white shadow-lg transition duration-200 ease-in-out ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

export default function PreferencesSettingsPage() {
  const router = useRouter();
  const t = useTranslations("preferences");
  const { setTheme } = useTheme();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [workspaces, setWorkspaces] = useState<{ id: string; name: string }[]>([]);

  const {
    handleSubmit,
    control,
    reset,
    formState: { isDirty },
  } = useForm<PreferencesFormValues>({
    resolver: zodResolver(preferencesSchema),
    defaultValues: {
      theme: "dark",
      language: "zh-CN",
      // 移除硬编码 "default"：未选择即为空字符串，由真实工作区列表驱动选择
      defaultWorkspace: "",
      emailNotifications: {
        taskCompleted: true,
        workflowFailed: true,
        approvalPending: false,
        weeklySummary: true,
      },
      systemNotifications: {
        approvalRequest: true,
        proposalGenerated: false,
        connectorFailure: true,
      },
    },
  });

  // 拉取偏好及工作区列表
  useEffect(() => {
    async function initData() {
      try {
        const [prefRes, wsRes] = await Promise.all([
          fetchWithWorkspace("/api/settings/preferences"),
          fetchWithWorkspace("/api/workspace"),
        ]);

        // 数据链闭环：分别解析各自响应，避免一个失败导致另一个数据丢失
        let wsList: { id: string; name: string }[] = [];
        if (wsRes.ok) {
          const wsData = await wsRes.json();
          if (Array.isArray(wsData)) {
            wsList = wsData;
            setWorkspaces(wsData);
          }
        } else {
          toast.error(t("workspaceLoadFailed"));
        }

        if (prefRes.ok) {
          const prefData = await prefRes.json();
          // 校验返回的 defaultWorkspace 是否仍存在于真实工作区列表中
          // 防止 DB 中残留的旧 defaultWorkspaceId 指向已被移除的工作区
          const validWorkspaceIds = wsList.map((w) => w.id);
          const normalizedPref = {
            ...prefData,
            defaultWorkspace:
              prefData.defaultWorkspace && validWorkspaceIds.includes(prefData.defaultWorkspace)
                ? prefData.defaultWorkspace
                : "",
            // 旧数据兼容：历史存储的 zh-TW（台湾腔）归一化为港式 zh-HK
            language: normalizeLocale(prefData.language),
          };
          // 数据链闭环：服务端存有合法主题时才同步到 ThemeProvider；
          // 服务端未存储时不回退，保留用户本地已选主题，避免加载即覆盖
          if (prefData.theme === "light" || prefData.theme === "system" || prefData.theme === "dark") {
            setTheme(prefData.theme);
          }
          reset(normalizedPref);
        }
      } catch {
        toast.error(t("loadFailed"));
      } finally {
        setLoading(false);
      }
    }
    initData();
  }, [reset, setTheme, t]);

  const onSubmit = async (data: PreferencesFormValues) => {
    setSaving(true);
    try {
      const res = await fetchWithWorkspace("/api/settings/preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });

      if (res.ok) {
        toast.success(t("success"));

        // 主题即时生效：保存时同步到 ThemeProvider
        setTheme(data.theme);

        // 多语言更新机制：写入 lang cookie 并重载会话
        localStorage.setItem("lang", data.language);
        setLangCookie(data.language);

        // 调用 Next.js router.refresh 刷新整个页面文字
        router.refresh();
      } else {
        throw new Error();
      }
    } catch {
      toast.error(t("saveFailed"));
    } finally {
      setSaving(false);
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
          <Skeleton className="h-40 w-full bg-card rounded-lg" />
          <Skeleton className="h-44 w-full bg-card rounded-lg" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8 font-sans">
      {/* 标题 */}
      <div className="space-y-1.5 border-b border-border pb-5 select-none">
        <div className="text-foreground text-2xl font-bold">{t("title")}</div>
        <p className="text-muted-foreground text-sm">
          {t("subtitle")}
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        {/* 1. 外观偏好 */}
        <div className="bg-card border border-border rounded-lg p-5 space-y-4">
          <div className="text-foreground text-sm font-semibold select-none">{t("appearance.heading")}</div>
          <Controller
            name="theme"
            control={control}
            render={({ field }) => (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { value: "dark" as const, label: t("appearance.dark"), desc: t("appearance.darkDesc") },
                  { value: "light" as const, label: t("appearance.light"), desc: t("appearance.lightDesc") },
                  { value: "system" as const, label: t("appearance.system"), desc: t("appearance.systemDesc") },
                ].map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      field.onChange(item.value);
                      setTheme(item.value);
                    }}
                    className={`flex flex-col items-start p-4 rounded-lg border text-left transition-all cursor-pointer ${
                      field.value === item.value
                        ? "bg-brand/10 border-brand text-foreground"
                        : "bg-card border-border text-muted-foreground hover:border-border"
                    }`}
                  >
                    <span className="text-sm font-semibold">{item.label}</span>
                    <span className="text-[10px] text-muted-foreground/60 mt-1">{item.desc}</span>
                  </button>
                ))}
              </div>
            )}
          />
        </div>

        {/* 2. 界面语言与默认工作区 */}
        <div className="bg-card border border-border rounded-lg p-5 space-y-4">
          <div className="text-foreground text-sm font-semibold select-none">{t("interface.heading")}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* 界面语言 */}
            <div className="flex flex-col gap-1.5">
              <label className="text-muted-foreground text-xs font-medium select-none">{t("interface.language")}</label>
              <Controller
                name="language"
                control={control}
                render={({ field }) => (
                  <select
                    value={field.value}
                    onChange={field.onChange}
                    className="w-full h-10 px-3 bg-card border border-border rounded-lg text-foreground outline-none transition-colors focus:border-brand cursor-pointer text-sm"
                  >
                    <option value="zh-CN">{t("languageOptions.zh-CN")}</option>
                    <option value="en-US">{t("languageOptions.en-US")}</option>
                    <option value="zh-HK">{t("languageOptions.zh-HK")}</option>
                  </select>
                )}
              />
            </div>

            {/* 默认工作区 */}
            <div className="flex flex-col gap-1.5">
              <label className="text-muted-foreground text-xs font-medium select-none">{t("interface.defaultWorkspace")}</label>
              <Controller
                name="defaultWorkspace"
                control={control}
                render={({ field }) => (
                  <select
                    value={field.value}
                    onChange={field.onChange}
                    disabled={workspaces.length === 0}
                    className="w-full h-10 px-3 bg-card border border-border rounded-lg text-foreground outline-none transition-colors focus:border-brand cursor-pointer text-sm disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {workspaces.length === 0 ? (
                      <option value="">{t("interface.noWorkspace")}</option>
                    ) : (
                      <>
                        <option value="">{t("interface.selectWorkspace")}</option>
                        {workspaces.map((ws) => (
                          <option key={ws.id} value={ws.id}>
                            {ws.name}
                          </option>
                        ))}
                      </>
                    )}
                  </select>
                )}
              />
              {workspaces.length === 0 && (
                <span className="text-[10px] text-muted-foreground/60 mt-0.5">
                  {t("interface.noWorkspaceHint")}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 3. 通知偏好 */}
        <div className="bg-card border border-border rounded-lg p-5 space-y-5">
          <div className="text-foreground text-sm font-semibold select-none border-b border-border/60 pb-3">{t("notifications.heading")}</div>

          {/* 邮件通知 */}
          <div className="space-y-4">
            <div className="text-muted-foreground text-xs font-semibold select-none">{t("notifications.email")}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                { name: "emailNotifications.taskCompleted" as const, title: t("notifications.taskCompleted"), desc: t("notifications.taskCompletedDesc") },
                { name: "emailNotifications.workflowFailed" as const, title: t("notifications.workflowFailed"), desc: t("notifications.workflowFailedDesc") },
                { name: "emailNotifications.approvalPending" as const, title: t("notifications.approvalPending"), desc: t("notifications.approvalPendingDesc") },
                { name: "emailNotifications.weeklySummary" as const, title: t("notifications.weeklySummary"), desc: t("notifications.weeklySummaryDesc") },
              ].map((item) => (
                <div key={item.name} className="flex items-center justify-between p-3 bg-card border border-border rounded-lg">
                  <div className="min-w-0 pr-2 select-none">
                    <div className="text-foreground text-xs font-semibold">{item.title}</div>
                    <div className="text-[10px] text-muted-foreground/60 mt-0.5">{item.desc}</div>
                  </div>
                  <Controller
                    name={item.name}
                    control={control}
                    render={({ field }) => (
                      <Switch checked={field.value} onChange={field.onChange} />
                    )}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* 系统内通知 */}
          <div className="space-y-4 pt-2">
            <div className="text-muted-foreground text-xs font-semibold select-none">{t("notifications.system")}</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                { name: "systemNotifications.approvalRequest" as const, title: t("notifications.approvalRequest"), desc: t("notifications.approvalRequestDesc") },
                { name: "systemNotifications.proposalGenerated" as const, title: t("notifications.proposalGenerated"), desc: t("notifications.proposalGeneratedDesc") },
                { name: "systemNotifications.connectorFailure" as const, title: t("notifications.connectorFailure"), desc: t("notifications.connectorFailureDesc") },
              ].map((item) => (
                <div key={item.name} className="flex flex-col justify-between items-start p-3 bg-card border border-border rounded-lg h-24">
                  <div className="select-none">
                    <div className="text-foreground text-xs font-semibold">{item.title}</div>
                    <div className="text-[9px] text-muted-foreground/60 mt-0.5 leading-relaxed">{item.desc}</div>
                  </div>
                  <div className="mt-2.5">
                    <Controller
                      name={item.name}
                      control={control}
                      render={({ field }) => (
                        <Switch checked={field.value} onChange={field.onChange} />
                      )}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* 底部保存按钮 */}
        <div className="flex justify-end pt-2 select-none">
          <button
            type="submit"
            disabled={saving || !isDirty}
            className="h-10 px-5 bg-brand hover:bg-brand-muted disabled:bg-muted disabled:text-muted-foreground/40 disabled:border-transparent text-brand-foreground border border-border rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            {saving ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {t("saving")}
              </>
            ) : (
              <>
                <Save className="size-3.5" />
                {t("save")}
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
