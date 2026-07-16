# PR-4B: Artifact Projection Verification Archive

## 元数据

| 项 | 值 |
|---|---|
| feature commit SHA | `cb0a293` |
| contract version | `1.5.0`（CONVERSATION_PROJECTION_VERSION） |
| PR-4A 前置 commit | `08dd3ef1` |
| 分支 | `V3.00.13-beta` |
| 提交日期 | 2026-07-17 |

## 测试结果（151/151 全绿）

| 测试文件 | 测试数 | 范围 |
|---|---|---|
| `packages/event-contracts/src/__tests__/artifact-contract.test.ts` | 38 | PR-4A 契约（无回归） |
| `packages/event-contracts/src/__tests__/artifact-projection-contract.test.ts` | 50 | PR-4B 契约（union / strict / sha256Prefix / sentinel） |
| `apps/web/src/lib/server/__tests__/artifact-service.test.ts` | 50 | PR-4A service（无回归） |
| `apps/web/src/lib/server/__tests__/artifact-projection.test.ts` | 13 | PR-4B 投影单元（映射 / 降级 / leak scan） |
| **总计** | **151** | **全绿** |

## 禁止输出声明

以下字段在对话投影和客户端可见响应中**绝不出现**（leak scan 确认）：

- `storageRef`（不透明内部引用，仅服务端 Prisma select 和 storageAdapter.retrieve 使用）
- 完整 SHA-256（64 字符 hex，仅服务端完整性校验使用；客户端只看到 `sha256Prefix` 前 12 位）
- `presignedUrl` / `bucketKey` / `internalFilePath`
- `rawHtml` / `fileBytes` / `base64`
- `receiptPayload` / `errorStack` / `providerResponsePayload`
- `connectorToken` / `connectorCredential`
- `modelPrompt` / `modelReasoning`
- `originalInputData` / `originalOutputData`

### Leak scan 结果

`storageRef` 只出现在以下位置（均为服务端内部使用，不在客户端响应中）：
- `access/route.ts` Prisma select（`storageRef: true`，注释标注"仅服务端"）
- `access/route.ts` `storageAdapter.retrieve(record.storageRef)`（服务端读取字节）
- 注释中标注"不透明内部引用，绝不进对话投影"

## ArtifactCard 无 fetch / 无 connector 调用证据

`ArtifactCard` 组件（`conversation-blocks-renderer.tsx`）：

- **无 `fetch` 调用**：组件只接收 `block: ArtifactBlockType` props，纯渲染
- **无 connector 调用**：不导入任何 connector / storage adapter
- **无 `useEffect` 数据获取**：不发起任何网络请求
- **操作能力纯展示**：`canPreview` / `canDownload` / `requiresApproval` 只渲染为文本标签（✓/✗）
- **预览/下载通过 Hermes API**：用户需通过 `POST /api/artifacts/[id]/preview|download` 请求 grant

## 受控 access 行为

### Grant 绑定核查（6 项）

`POST /api/artifacts/[artifactId]/access` 在 `consumeAccessGrant()` 前验证：

1. `grant.artifactId === route.artifactId`（路由参数绑定）
2. `grant.workspaceId === authenticatedWorkspaceId`（workspace 绑定）
3. `grant.actor === authenticatedActorId`（actor 绑定）
4. `grant.action === requestedAction`（preview/download 绑定）
5. `grant.status === active`（未消费、未撤销）
6. `grant.expiresAt > now`（未过期）

### Grant 消费时机

grant **仅在**以下条件全部满足后才消费：
1. storage bytes 成功读取（`storageAdapter.retrieve` 未抛异常）
2. SHA-256 验证通过（`computeSha256(bytes) === record.sha256`）

**不消费 grant 的情况**（用户可稍后重试）：
- storage 读取失败（返回 503）
- hash 不匹配（返回 422，触发 quarantine）

### 审计语义拆分

| 动作 | 审计 action | 说明 |
|---|---|---|
| grant 验证失败 | `artifact.access.denied` | grant 无效/过期/已消费/不匹配 |
| artifact 非 ready | `artifact.access.denied` | status 不是 ready |
| storage 读取失败 | `artifact.access.denied` | storage 不可用，grant 未消费 |
| hash 不匹配 | `artifact.access.integrity_failed` | 触发 quarantine，grant 未消费 |
| 成功消费 | `artifact.access.consumed` | bytes 读取 + hash 验证通过后 |

**不再使用** `artifact.download.granted` 记录 access 消费（避免混淆授权与实际读取）。

## 六项前置条件

| # | 前置条件 | 状态 |
|---|---|---|
| 1 | 所属层级：Hermes + Governance Projection | ✅ |
| 2 | 输入契约：已通过 PR-4A ready gate 的 ArtifactRecord | ✅ |
| 3 | 输出契约：`.strict()` 的 ArtifactBlock | ✅ |
| 4 | 审计记录点：projection / preview / download / access | ✅ |
| 5 | 人工审批点：restricted download / HTML 高敏感预览 | ✅ |
| 6 | 失败/降级：异常不生成可下载 URL | ✅ |

## 尚未执行

- **Playwright 浏览器 E2E**（7 条场景 + HTML artifact 测试）
- **GitHub CI required check** 确认

### Playwright E2E 待覆盖场景

1. Ready artifact：文件名、MIME、大小、hash prefix、receipt complete、trace、可用 action
2. Pending artifact：无 preview/download grant，不能伪装 ready
3. Failed artifact：受控 reason code；无 stack、path、provider payload
4. Quarantined artifact：无 preview/download；不能通过 UI 或 access 端点绕过
5. Restricted download：requiresApproval=true；不得返回 grant 或 bytes
6. Grant 成功消费：actor/workspace/action 绑定，首次成功，二次访问拒绝
7. 跨 workspace：projection 与 access 都 404，且写入 denied audit，不泄露对象存在性
8. HTML artifact：只显示 html_sandbox 的 preview capability，不把 raw HTML 塞入 DOM

## 未纳入 PR-4B 的工作区文件清单

以下文件留作 v3.44.x-dev 后续，不纳入 PR-4B：

- `apps/web/src/app/api/chat/route.ts`
- `apps/web/src/components/pages/new/delivery-card.tsx`
- `apps/web/src/lib/server/context-security/*`（broker / capsule-store / exfiltration-detector / output-dlp-gate / prompt-injection-detector）
- `apps/web/public/uploads/default/*`（用户上传的二进制文件）
