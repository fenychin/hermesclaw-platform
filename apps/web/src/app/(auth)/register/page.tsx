"use client";

import Link from "next/link";

// I-P0-2 修复：register 页面整体改造为「邀约注册制」提示页
//
// 原问题：
//   1. 前端 `min(6)` 与后端 `passwordSchema`（8 位+大小写+数字+特殊字符）不一致
//   2. `onSubmit` 直接 `setSubmitError("邀约注册制下...")` 但仍展示完整注册表单，
//      用户填写后才在提交时发现无法注册，体验断裂
//
// 新逻辑：
//   邀约注册制下，账户由管理员在 /invite-campaigns/applications 审批通过后自动创建
//   （统一初始密码 Orrix@123456），用户登录后强制改密码完成邀约闭环。
//   /register 页面不再展示任何表单，仅显示邀约注册制提示卡片 + 登录入口。
//
// 兼容性：
//   - 若 URL 含 `?invite=xxx`（邀约链接进入），仍展示同一提示卡片，
//     避免出现"已废弃表单 + 提交报错"的死循环体验。
//   - 邀约兑换实际通过 /invite/[code] → /login 完成，不再经过 /register。

export default function RegisterPage() {
  return (
    <div className="space-y-6">
      {/* 标题 */}
      <div className="text-center lg:text-left select-none">
        <div className="text-foreground text-2xl font-bold tracking-tight">
          邀约注册制
        </div>
        <div className="text-muted-foreground text-xs mt-1">
          测试阶段暂未开放个人注册
        </div>
      </div>

      {/* 邀约注册制提示卡片（项目记忆要求的标准文案） */}
      <div
        data-testid="register-invite-notice"
        className="rounded-lg text-left border border-brand/35 bg-brand/8 p-5 space-y-3"
      >
        <div className="flex items-center gap-2 text-brand text-[10px] font-bold uppercase tracking-[.12em]">
          <span className="bg-brand rounded-full" style={{ width: 6, height: 6 }} />
          邀约注册制
        </div>
        <p className="text-foreground text-sm font-semibold leading-relaxed">
          测试阶段，暂时不对外开放个人注册，实施邀约注册制，有需要请与管理员联系。
        </p>
        <p className="text-muted-foreground text-xs leading-relaxed">
          受邀用户将由管理员审批后创建账户，使用统一初始密码登录并强制修改密码完成邀约，
          自动获得隔离的测试工作区与场景化引导。
        </p>
      </div>

      {/* 跳转登录 */}
      <div className="text-center text-xs select-none">
        <span className="text-muted-foreground">已有账号？</span>
        <Link href="/login" className="text-brand hover:underline font-semibold ml-1">
          登录
        </Link>
      </div>

      {/* 服务条款 & 隐私政策 */}
      <div className="text-center text-[10px] text-muted-foreground/40 leading-normal pt-2 select-none">
        <Link href="/terms" className="text-brand/60 hover:text-brand transition-colors">服务条款</Link>
        与
        <Link href="/privacy" className="text-brand/60 hover:text-brand transition-colors ml-1">隐私政策</Link>
      </div>
    </div>
  );
}
