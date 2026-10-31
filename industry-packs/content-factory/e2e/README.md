# content-factory E2E（官方插件自有测试）

本目录测试 **content-factory 官方插件**（含 M1–M6、P10 全景），不属于底座基础 e2e：

```bash
# 需先起生产服务器（BASE_URL），并准备测试库
cd apps/web
pnpm exec playwright test --project=chromium-content-factory
```

Playwright project 的 `testDir` 已指向本目录；底座 `apps/web/e2e` 不再包含插件专属用例。
