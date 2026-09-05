# 手机验证码 + 微信扫码登录部署指南（P3）

> **版本**：v0.2-draft（2026-09-04）
>
> **覆盖范围**：阿里云短信真实通道（SMS\_PROVIDER=aliyun）、微信开放平台扫码登录真实通道（WECHAT\_PROVIDER=wechat），从环境准备、平台侧资质申请到切换上线与生产验证的完整流程。
>
> **代码位置**：`apps/web/src/lib/server/`（sms.ts / wechat.ts / verification-code.ts / otp-ticket.ts / turnstile-verify.ts）、`apps/web/src/app/api/auth/sms/`（send / login）、`apps/web/src/app/api/auth/wechat/`（qr / status / mock-confirm / callback / bind / unbind）。
>
> **当前实现状态（部署前必读）**：
>
> > ⚠️ **2026-09-04 变更**：手机/微信登录入口**暂未开放**（登录页两 Tab 显示「邀请测试中，暂不开放个人注册登录，敬请期待！」；设置页微信绑定同步关闭）。后端能力与下方真实通道部署流程保留，后续开放时按 §7 验证清单走即可。
>
> | 通道           | 状态              | 说明                                                                                      |
> | ------------ | --------------- | --------------------------------------------------------------------------------------- |
> | 手机验证码 · mock | ✅ 代码可用（入口关闭）    | 验证码仅输出服务端日志，不落前端；联调用                                                                    |
> | 手机验证码 · 阿里云  | ⚠️ **未实现**      | `sendViaAliyun` 为 fail-closed 占位，`SMS_PROVIDER=aliyun` 时发码直接 502。**上线前必须先实现 §4.5 代码待办** |
> | 微信扫码 · mock  | ✅ 代码可用（入口关闭）    | 本地二维码 + 模拟扫码确认，固定 mock 身份保证绑定→登出→登录链路可复现                                                |
> | 微信扫码 · 真实通道  | ✅ **已实现**（入口关闭） | `exchangeWechatCode` + qrconnect + 回调双模式回跳（login/bind）均已就绪，配置环境变量即可切换                   |

***

## 1. 架构总览

```
┌─ 手机验证码登录 ────────────────────────────────┐
│  前端（/login 手机Tab）                          │
│    POST /api/auth/sms/send   （发码）           │
│    POST /api/auth/sms/login  （验码+签发票据）   │
│        │                                        │
│        ▼                                        │
│  Turnstile 校验（S-R3 fail-closed）             │
│  IP 3/min + 手机号 1/60s + 5/天（send）         │
│  IP 5/min + 手机号 5/15min（login）             │
│  LoginAttempt 锁定链路（近 5 次全失败锁 15 分钟）│
│        │                                        │
│        ▼                                        │
│  verifyAndConsumeSmsCode（哈希比对/单次消费/5次尝试）│
│  sendSmsCode → SMS_PROVIDER=mock | aliyun       │
└────────────────────────────────────────────────┘
         │
         ▼  验码通过 → 邀约制 fail-closed（仅已邀约账户）
         │  → ensurePostLoginProvisioning（零成员建沙箱）
         ▼
  createOtpTicket(userId)（HMAC-SHA256，60s，绑定用户）
         │
         ▼  前端 signIn("credentials", { email, otpTicket })
  auth.ts credentials provider 凭票据建立 JWT 会话

┌─ 微信扫码登录 ──────────────────────────────────┐
│  登录页（/login 微信Tab） / 设置页（绑定）        │
│    POST /api/auth/wechat/qr  （创建会话）        │
│        │                                        │
│        ▼                                        │
│  mock：本地渲染二维码 → /mock-confirm 推进        │
│  real：整页跳转 open.weixin.qq.com qrconnect    │
│        → 用户扫码 → 302 /api/auth/wechat/callback│
│        → state 置 CONFIRMED                     │
│        → login 模式回 /login?wechat_state=       │
│           bind 模式回 /settings/security?wechat_state=│
│        │                                        │
│        ▼                                        │
│  GET /api/auth/wechat/status（2s 轮询）         │
│    CONFIRMED → 邀约制 fail-closed（未绑定 DENIED）│
│    → 原子消费（并发仅一个请求成功）               │
│    → ensurePostLoginProvisioning → createOtpTicket│
└────────────────────────────────────────────────┘
```

- 两通道均不新增注册路径：微信/手机号仅是**已邀约账户的替代登录凭证**（决策 3A，fail-closed）。

- 登录凭证统一为一次性 `otpTicket`（HMAC 签名 + 60s 有效 + 绑定 userId），前端经 `signIn("credentials", { email, otpTicket })` 建立 JWT 会话，不经过密码。

- 微信扫码状态机：`PENDING → CONFIRMED → CONSUMED`（5 分钟未确认视为 `EXPIRED`）。

## 2. 环境变量

| 变量                                                    | 必填         | 说明                                                                   |
| ----------------------------------------------------- | ---------- | -------------------------------------------------------------------- |
| `SMS_PROVIDER`                                        | ✅          | `mock`（默认）/ `aliyun`。**aliyun 前必须先实现 §4.5**                          |
| `SMS_SIGN_NAME`                                       | aliyun 时必填 | 阿里云短信签名（如 `ORRIX`），需与平台审核通过的签名一致                                     |
| `SMS_TEMPLATE_CODE`                                   | aliyun 时必填 | 阿里云验证码模板 CODE（形如 `SMS_123456`）                                       |
| `SMS_ACCESS_KEY_ID` / `SMS_ACCESS_KEY_SECRET`         | aliyun 时必填 | RAM 用户 AccessKey（最小权限 `AliyunDysmsFullAccess`）                       |
| `WECHAT_PROVIDER`                                     | ✅          | `mock`（默认）/ `wechat`。`wechat` 且已配置凭证 → 真实通道                          |
| `WECHAT_CLIENT_ID` / `WECHAT_CLIENT_SECRET`           | wechat 时必填 | 开放平台网站应用的 AppID / AppSecret                                          |
| `WECHAT_REDIRECT_URI`                                 | 可选         | 回调地址，默认 `{origin}/api/auth/wechat/callback`；需与开放平台授权回调域**完全一致**（含路径） |
| `TURNSTILE_SECRET_KEY`                                | 生产必填       | Cloudflare Turnstile 服务端密钥；**未配置且生产环境直接抛错（fail-closed）**             |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`                      | 生产必填       | Turnstile 前端 siteKey（登录页渲染人机验证）                                      |
| `DISABLE_TURNSTILE`                                   | 可选         | `true` 时仅非生产环境跳过人机验证（S-R3，生产强制不生效）                                   |
| `AUTH_SECRET`                                         | ✅          | JWT 签名密钥，生产强制 ≥32 字符（P0-005）；更换会使所有存量会话失效                            |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | 可选         | 分布式限流存储；未配置降级单实例内存限流（多副本部署建议配置）                                      |
| `TRUSTED_PROXY_HOPS`                                  | 反代部署必填     | 反向代理/隧道层数，影响限流键 `sms:send:ip:{ip}`、`wechat:qr:ip:{ip}` 取到真实客户端 IP    |

## 3. 前置条件（两通道公共）

1. **公网 HTTPS + ICP 备案域名**：微信回调域名必须为已 ICP 备案（主体与开放平台注册主体一致）的 HTTPS 域名；阿里云短信本身不要求回调，但服务入口（发码/登录）建议同样走 HTTPS。`localhost`/局域网 IP 无法完成微信真实通道联调（与 IM webhook 同约束）。
2. **Turnstile 已配置**：登录/发码均需人机验证。开发环境可用 `DISABLE_TURNSTILE=true` 跳过，生产必须配置。
3. **限流存储**：多副本部署确认 `UPSTASH_REDIS_REST_URL/TOKEN` 已配置，否则降级为单实例内存限流（多副本下配额不共享）。
4. **数据库迁移已应用**：`prisma migrate deploy` 已执行 `20260904000000_sms_wechat_login`（VerificationCode / WechatLoginState 表 + User 微信绑定字段），并重新 `prisma generate` + 重启服务。

## 4. 阿里云短信通道接入

### 4.1 平台侧准备（一次性）

1. **企业认证**：阿里云账号需完成企业认证。**个人认证账号无法通过短信签名实名制报备**（验证码类短信也强制企业资质）。
2. **开通短信服务**：[短信服务控制台](https://dysms.console.aliyun.com/) 免费开通（按条计费或购套餐）。
3. **申请资质**：`国内消息 → 资质管理 → 新增资质 → 自用资质`，提交营业执照、法人/经办人身份证。审核 1 小时 \~ 1 个工作日。
4. **申请签名**：`国内消息 → 签名管理 → 添加签名`。签名类型选「企业」，内容形如 `【ORRIX】`（公司全称/简称），来源选「企业全称」。审核通过后记下**签名名称**（不含【】）。
5. **申请验证码模板**：`国内消息 → 模板管理 → 添加模板`。模板类型「验证码」，内容仅支持**一个变量**（如 `您的验证码为${code}，5分钟内有效，请勿泄露。`）。模板必须包含「验证码/注册码/校验码」等词，并体现平台用途与失效时间。审核通过后记下 **TemplateCode**（形如 `SMS_123456`）。
6. **创建 RAM 用户 + AccessKey**：RAM 控制台创建用户（「使用永久 AccessKey 访问」）→ 授权 `AliyunDysmsFullAccess` → 生成并保存 `AccessKey ID / Secret`。

### 4.2 环境变量注入

```bash
SMS_PROVIDER=aliyun
SMS_SIGN_NAME=ORRIX
SMS_TEMPLATE_CODE=SMS_123456
SMS_ACCESS_KEY_ID=LTAI5t...
SMS_ACCESS_KEY_SECRET=...
```

> 生产环境建议通过密钥管理服务/部署平台的 Secrets 注入，禁止写入仓库或硬编码。

### 4.3 切换后预期行为

- `SMS_PROVIDER=aliyun` 生效后，登录页「手机登录」发码走真实短信；`maskPhone` 日志脱敏（`138****8000`），明文验证码不回前端。

- 防枚举文案不变：无论号码是否受邀，接口均返回统一提示。

### 4.4 阿里云通道回滚

- 将 `SMS_PROVIDER` 改回 `mock`（或删除）并重启即可回滚到开发态；不涉及数据迁移。

### 4.5 ⚠️ 代码待办：实现 `sendViaAliyun`（上线前必须完成）

当前 `apps/web/src/lib/server/sms.ts` 的 `sendViaAliyun` 为 fail-closed 占位：

```typescript
async function sendViaAliyun(_phone: string, _code: string): Promise<void> {
  // 决策 1A：aliyun 通道待接入（签名/模板审核通过后实现 Dysmsapi SendSms）
  // fail-closed：未接入前显式报错，不允许静默降级导致用户收不到验证码
  throw new Error("SMS_PROVIDER=aliyun 通道尚未接入，请改用 SMS_PROVIDER=mock 或完成阿里云短信集成");
}
```

**实现要求**（参考阿里云 Node SDK `@alicloud/dysmsapi20170525`）：

```bash
npm install @alicloud/dysmsapi20170525 @alicloud/openapi-client
```

```typescript
// sendViaAliyun 实现草案
async function sendViaAliyun(phone: string, code: string): Promise<void> {
  const { default: Dysmsapi20170525 } = await import("@alicloud/dysmsapi20170525");
  const OpenApi = await import("@alicloud/openapi-client");
  const client = new Dysmsapi20170525(new OpenApi.Config({
    accessKeyId: process.env.SMS_ACCESS_KEY_ID,
    accessKeySecret: process.env.SMS_ACCESS_KEY_SECRET,
    endpoint: "dysmsapi.aliyuncs.com",
  }));
  await client.sendSms({
    phoneNumbers: phone,
    signName: process.env.SMS_SIGN_NAME,
    templateCode: process.env.SMS_TEMPLATE_CODE,
    templateParam: JSON.stringify({ code }),
  });
}
```

实现后需补充：

- 缺失环境变量的显式校验（fail-closed：缺 `SMS_SIGN_NAME`/`SMS_TEMPLATE_CODE`/AK 时抛错，不允许静默失败）。

- 发送失败抛错（由上层 `/api/auth/sms/send` 统一返回 502 并记录日志）。

- 单测覆盖 `sendSmsCode` 在 aliyun 分支的调参（见 `src/lib/server/__tests__/sms.test.ts` 现有 mock 分支扩展）。

## 5. 微信开放平台真实通道接入

### 5.1 平台侧准备（一次性）

1. **注册开放平台开发者账号**：[微信开放平台](https://open.weixin.qq.com/)（open.weixin.qq.com）邮箱注册。
2. **开发者资质认证**：创建网站应用后需完成开发者认证（企业资质：营业执照盖公章、《微信开放平台网站信息登记表》、300 元认证费 + 公对公小额转账验证，约 1 个工作日人工审核）。**未认证无法调用** **`qrconnect`** **微信登录接口**。
3. **创建网站应用**：`管理中心 → 网站应用 → 创建网站应用`，提交域名、ICP 备案号、运营承诺书，等待审核（1\~3 个工作日）。
4. **配置授权回调域**：应用详情填写授权回调域，**域名（可带端口），须与** **`WECHAT_REDIRECT_URI`** **完全一致**（如 `https://your-domain.com`）。该域必须已 ICP 备案且与开放平台主体一致，否则微信会**静默丢弃**回调。
5. **申请微信登录接口权限**：应用审核通过后，「接口信息 → 微信登录 → 申请开通」→ 需开发者认证通过。
6. 审核通过后，在应用详情获取 **AppID / AppSecret**。

### 5.2 环境变量注入

```bash
WECHAT_PROVIDER=wechat
WECHAT_CLIENT_ID=wxa1b2c3...
WECHAT_CLIENT_SECRET=...
# 可选：默认 {origin}/api/auth/wechat/callback
WECHAT_REDIRECT_URI=https://your-domain.com/api/auth/wechat/callback
```

### 5.3 回调与回跳

- 授权回调地址：`https://<域名>/api/auth/wechat/callback`（须与 5.1 授权回调域匹配）。

- 登录模式（登录页发起）：微信扫码 → 回调校验 code+state → 302 回 `/login?wechat_state={state}` → 登录页恢复轮询完成登录。

- 绑定模式（设置页发起）：微信扫码 → 302 回 `/settings/security?wechat_state={state}` → 设置页自动落库绑定。

- 失败路径统一 302 回 `/login?error=wechat-callback|wechat-expired`，不向回调 URL 泄露细节。

### 5.4 unionid 与绑定键

- `unionid` 仅在开放平台账号与公众号/服务号等**完成绑定后**才有；未绑定时微信接口不返回 `unionid`。

- 本项目代码已回退处理：`unionId = data.unionid ?? data.openid`（见 `wechat.ts exchangeWechatCode`），因此即使单网站应用场景也能用 `openid` 作为稳定绑定键。

- 若期望跨应用（公众号+网站+小程序）统一用户身份，需在开放平台完成主体下账号绑定后使用 `unionid`。

### 5.5 真实通道回滚

- 将 `WECHAT_PROVIDER` 改回 `mock`（或删除 `WECHAT_CLIENT_ID/SECRET`）并重启即可回滚到本地二维码模拟；已落库的微信绑定关系（`User.wechatUnionId/openId`）不受影响。

## 6. 安全机制清单

- **免密登录不绕过密码态**：otpTicket 为 HMAC-SHA256 签名 + 60s TTL + 绑定 userId + `timingSafeEqual` 恒时比对，不可伪造、不可跨账户复用、不可重放（signIn 后即失效）。

- **邀约制 fail-closed（决策 3A）**：短信仅向已存在且 `ACTIVE` 账户发码（未受邀统一文案防枚举）；微信扫码未绑定账户一律 `DENIED`，绑定入口仅在已登录的设置页开放。

- **防枚举**：发码响应统一文案（不泄露号码是否受邀）；验证码明文不落库（sha256）、不返回前端；手机号日志 `maskPhone` 脱敏。

- **暴力防护**：验证码 5 次尝试上限 + 单次消费 + 5 分钟时效；手机号登录 5 次/15 分钟限流 + 近 5 次全失败锁定 15 分钟（LoginAttempt）。

- **限流前置**：发码/登录/二维码/状态轮询全部在业务逻辑前限流（IP 维度 + 手机号维度），状态轮询放宽至 60/min 适配 2s 轮询。

- **CSRF**：微信绑定/解绑/回调均校验 Origin（写操作）与 64 位随机 state（扫码会话不可枚举）。

- **原子消费**：微信登录/绑定用 `updateMany where status=CONFIRMED` 原子推进，并发轮询仅一个请求能签发凭证（DB 唯一约束兜底并发换绑冲突）。

## 7. 生产上线验证清单

### 7.1 手机验证码（阿里云）

**A. 前置校验（本地可测）**

- [ ] `npx vitest run src/lib/server/__tests__/sms.test.ts` 全绿（provider 判定 / maskPhone / mock 发码 / aliyun fail-closed）

- [ ] `npx vitest run src/lib/server/__tests__/verification-code.test.ts` 全绿（签发哈希 / 状态机 / 尝试计数 / 单次消费）

- [ ] `npx vitest run src/lib/server/__tests__/otp-ticket.test.ts` 全绿（签名 / 绑定 / 过期 / 防篡改）

- [ ] `SMS_PROVIDER=mock` 下登录页发码，服务端日志出现 `[sms:mock] 发送验证码至 138****8000`

- [ ] 限流验证：1 分钟内对同号码二次发码返回 429「请 1 分钟后再试」

**B. 阿里云真实通道（代码待办完成后）**

- [ ] `SMS_PROVIDER=aliyun` 且完成 §4.5 实现后，登录页发码，手机真实收到验证码短信

- [ ] 用收到的验证码完成登录，跳转 `/workspace/chat`

- [ ] 错误验证码 5 次后提示「验证码错误或已过期」，且再次校验返回 `max_attempts`

- [ ] 检查服务日志：手机号掩码显示、验证码明文不回前端、AccessKey 不入日志

- [ ] 连发 5 次验证码触发手机号维度日限 → 429「今日验证码发送次数已达上限」

### 7.2 微信扫码（真实通道）

**A. 前置校验（本地 / mock 可测）**

- [ ] `npm run test -- src/lib/server/__tests__/wechat.test.ts` 全绿（mock 判定各分支 / qrconnect URL / 过期判定）

- [ ] mock 链路：登录页微信 Tab → 本地二维码 → 模拟扫码确认 → 未绑定账户 `DENIED`

- [ ] mock 绑定链路：设置页 → 绑定微信 → 模拟扫码确认 → 绑定成功 → 登出 → 登录页扫码 → 登录成功

**B. 真实通道（需公网 HTTPS + 已备案域名）**

- [ ] 开放平台回调域与 `WECHAT_REDIRECT_URI` 完全一致；回调域名已 ICP 备案且证书链完整（自签名/中间证书缺失会导致微信静默丢弃回调）

- [ ] 登录页微信 Tab → 跳转 `open.weixin.qq.com` qrconnect → 手机微信扫码 → 确认登录 → 回跳 `/login?wechat_state=...` → 完成登录

- [ ] 未绑定账户扫码 → 明确提示「该微信未绑定有效账户」并引导去设置页绑定

- [ ] 设置页绑定 → 扫码 → 回跳 `/settings/security?wechat_state=...` → 自动绑定成功

- [ ] 已绑定账户再次登录：扫码 → 登录成功；解除绑定后扫码 → `DENIED`

- [ ] 回调并发：两标签页同时轮询同一 state → 仅一个成功（原子消费），另一个 `CONSUMED`

- [ ] 状态过期：生成二维码后 5 分钟不扫码 → 前端显示「二维码已过期」并可刷新

### 7.3 公共

- [ ] 生产环境 `DISABLE_TURNSTILE` 未设置（或已移除），人机验证强制生效

- [ ] `AUTH_SECRET` ≥32 字符且与部署环境一致（更换会使存量 JWT 会话失效）

- [ ] 多副本部署已配置 `UPSTASH_REDIS_REST_URL/TOKEN`，限流配额全局共享

## 8. 故障排查速查

| 现象                              | 排查                                                                     |
| ------------------------------- | ---------------------------------------------------------------------- |
| `SMS_PROVIDER=aliyun` 发码 502    | §4.5 `sendViaAliyun` 尚未实现（fail-closed 预期行为）；或 AK/签名/模板未通过平台审核          |
| 手机收不到验证码                        | 确认签名/模板审核通过、AK 权限为 `AliyunDysmsFullAccess`；查服务日志 `[sms:...]` 是否走了 mock |
| 登录页点发码无响应                       | Turnstile 未配置或验证失败（S-R3）；`TURNSTILE_SECRET_KEY` 生产缺失会抛错                |
| 微信二维码页面打不开                      | 开发者认证未完成 / 网站应用未审核通过 / AppID 非正式（测试号不可用）                               |
| 扫码后无任何跳转（静默失败）                  | 回调域名未 ICP 备案 / 备案主体不一致 / 域名未在开放平台提交并审核通过 / HTTPS 证书链不完整 / CDN 缓存了 302  |
| 回调报 `redirect_uri domain error` | `WECHAT_REDIRECT_URI` 与开放平台授权回调域不完全一致（协议/端口/路径逐字符匹配）                   |
| 微信登录提示「该应用未获得授权」                | 未申请/未通过微信登录接口权限；或 scope 非 `snsapi_login`                               |
| 绑定后扫码仍 `DENIED`                 | mock 通道身份为固定值，真实通道需重新绑定；确认 `User.wechatUnionId/openId` 已落库             |
| 两标签页同时登录成功                      | 应只有一个成功；查 `WechatLoginState.status` 是否被原子消费为 `CONSUMED`                |

## 9. 版本记录

| 版本         | 日期         | 变更                                                                                                                                                 |
| ---------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| v0.1-draft | 2026-09-04 | 初稿：阿里云短信（含 §4.5 代码待办）、微信开放平台真实通道部署流程、环境变量、安全清单、生产验证清单                                                                                              |
| v0.2-draft | 2026-09-04 | 记录前端入口调整：手机/微信登录暂未开放（登录页两 Tab 与设置页微信绑定均显示「邀请测试中，暂不开放个人注册登录，敬请期待」）；后端能力与下方部署流程保留；登录页已移除 `wechat_state` 回跳消费（SmsLoginForm / WechatQrPanel 组件保留待后续开放） |

