# Projection UI Gate — CI 验收门禁

PR-1B 浏览器投影验收门禁。三层防护确保对话输出容器的安全与渲染质量成为不可绕过的合并门禁。

## 闭环链路

```
PR
→ CI isolated PostgreSQL
→ Prisma migration (db push)
→ static leak scan (Layer 1)
→ ESLint 投影规则 (Layer 2)
→ Web server (dev mode)
→ browser Projection API request
→ typed-block renderer
→ screenshot / report artifact
→ required status check
→ 合并或阻断
```

## 三层防护

| Layer | 工具 | 检测内容 | 失败退出码 |
|-------|------|----------|------------|
| 1 | `scan-projection-fact-leak.mjs` | P0 字符串事实回流（content: JSON.stringify(workflowRun) 等） | 1 |
| 2 | ESLint `no-restricted-syntax` | 敏感字段（errorMessage/outputData/reasoning/receipt）传入渲染组件 | 1 |
| 3 | Playwright UI E2E（5 条） | typed-block 渲染 + sentinel 不泄露到 DOM | 1 |

## 5 条 Playwright 用例

| # | 场景 | 页面断言 | 禁止断言 |
|---|------|----------|----------|
| 1 | 普通回答 | answer Streamdown + MetaBar | reasoning、workflow JSON、tool payload |
| 2 | 工作流成功 | EvidenceCard + summaryId + receipt completeness + trace | outputData、原始 receipt |
| 3 | 高风险待审批 | risk/automation/pending + 审批提示 | checkpointId、lease token、policy JSON |
| 4 | 工作流失败 | 受控说明 + 非成功状态 + 审计入口 | errorMessage、stack、connector 参数 |
| 5 | Projection API 失败 | FallbackNotice + answer 降级 | 执行 JSON、内部错误、空白崩溃页 |

## 失败排查

### Layer 1 静态扫描失败

**症状**：`P0 阻断：发现 N 处字符串事实回流`

**常见原因**：
- `useChat.ts` 中 `content: JSON.stringify(workflowRun)` — 应使用 `execution_summary` block + `summaryId`
- `conversation-blocks-renderer.tsx` 中 `<MarkdownRenderer content={errorMessage} />` — 应使用 `redacted_notice` block
- `<Streamdown>{outputData}</Streamdown>` — 应使用 `ExecutionEvidenceCard`

**修复**：按扫描输出的 `hint` 字段指引，将执行事实迁移到对应的 typed block。

### Layer 2 ESLint 失败

**症状**：`禁止把执行事实（errorMessage/outputData/reasoning/receipt/payload）直接传给渲染组件`

**常见原因**：与 Layer 1 类似，但 ESLint 能检测更多语法变体（如 JSX 属性名匹配）。

**修复**：参考 `eslint.config.mjs` 中的 `no-restricted-syntax` 规则。

### Layer 3 Playwright 失败

**症状 1**：`expect(locator).not.toContainText(sentinel)` 失败

**原因**：sentinel 敏感字段（如 `__DO_NOT_RENDER_STACK_42__`）泄露到 DOM。

**排查**：
1. 下载 `playwright-failure-artifacts` artifact
2. 查看 `trace.zip`（`npx playwright show-trace trace.zip`）
3. 检查 `error-context.md` 中的 DOM snapshot
4. 定位泄露源头：通常在渲染器中直接渲染了 `outputData` / `errorMessage` / `reasoning`

**症状 2**：`waitForResponse` 超时

**原因**：dev server 启动失败或 projection API 路由错误。

**排查**：
1. 下载 `dev-server-log` artifact
2. 检查 server 是否成功启动（搜索 `Ready`）
3. 检查 `playwright-log` 中的 API 调用

**症状 3**：`toBeVisible` 超时

**原因**：typed block 未渲染（API 返回错误 JSON 或渲染器分流逻辑错误）。

**排查**：
1. 检查 `playwright-log` 中的 projection API response
2. 确认 `blocks[].kind` 与渲染器的 `data-testid` 映射

## 本地复现

```bash
# 1. 启动测试数据库
docker run --rm -d --name pg-test -p 55432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=hermesclaw_test \
  postgres:15-bookworm

# 2. 设置环境变量
export DATABASE_URL=postgresql://postgres:postgres@localhost:55432/hermesclaw_test
export DEV_BYPASS_AUTH=true
export NODE_ENV=development
export OPENCLAW_USE_MOCK=true

# 3. 准备 schema
pnpm -F @hermesclaw/web exec prisma generate
pnpm -F @hermesclaw/web exec prisma db push

# 4. Layer 1: 静态扫描
pnpm -F @hermesclaw/web scan:projection-fact-leak

# 5. Layer 2: ESLint
pnpm -F @hermesclaw/web lint

# 6. Layer 3: Playwright（需要先启动 dev server）
pnpm -F @hermesclaw/web dev &
sleep 15  # 等待首次编译
pnpm -F @hermesclaw/web e2e:projection
```

## artifact 说明

| artifact | 内容 | 触发条件 |
|----------|------|----------|
| `playwright-screenshots` | 5 条场景全页 PNG | always |
| `playwright-failure-artifacts` | trace.zip / video.webm / error-context.md | failure |
| `dev-server-log` | dev server 启动日志 | always |
| `leak-scan-report` | 静态扫描完整输出 | always |
| `eslint-report` | ESLint 违规详情 | always |
| `playwright-log` | Playwright 完整日志 | always |

## 合并门槛

PR-1B 的最终状态：
- 服务、契约、静态泄露防护：通过
- 浏览器投影验收：通过

只有以下全部满足，才进入 PR-2 `skill_activity`：
1. 测试库与运行库 schema drift 修复
2. 四类服务层投影链路通过
3. summaryId 指向真实 ExecutionSummary
4. workspace 拒绝审计包含明确 reasonCode
5. P0 字符串事实泄露扫描与 ESLint 规则通过
6. 五条 Playwright UI E2E 通过
7. 每条有截图与失败 trace 产物
8. 真实页面未泄露 sentinel 敏感字段
9. 页面网络中确认调用真实 Projection API
10. Playwright 结果纳入 CI required check
