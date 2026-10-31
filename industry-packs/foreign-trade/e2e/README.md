# foreign-trade E2E（行业包自有测试）

本目录测试 **foreign-trade 行业包**，不属于底座基础测试：

- `foreign-trade-smoke.test.ts`：行业员工/行业包快速冒烟
- `install-chain-real.test.ts`：真实 PG 安装链路校验

运行方式（在 apps/web 下，按需配置 DATABASE_URL 后）：

```bash
pnpm -F @hermesclaw/web exec vitest run ../../industry-packs/foreign-trade/e2e/foreign-trade-smoke.test.ts
```

底座测试集不再包含行业包专属用例。
