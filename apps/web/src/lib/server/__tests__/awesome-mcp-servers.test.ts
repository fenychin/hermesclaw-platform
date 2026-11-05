/**
 * Awesome MCP Servers 目录回归测试（2026-11-05 修复批次）
 *
 * 红线场景（对应「Awesome 目录点击响应很慢 / 加入表单无反应」修复）：
 *  1. 多源并行竞速：主源慢/失败时不得阻塞其余源（串行 3×8s → 并行竞速）
 *  2. 缓存过期 stale-while-revalidate：立即返回旧目录，后台刷新，不阻塞请求
 *  3. 全源失败 + 无缓存 → degraded 空目录（不抛错）
 *  4. 全源失败 + 有缓存 → 返回旧缓存并标记 degraded
 *  5. manual 条目解析：无 npm/PyPI 推导时 installTemplate=manual（前端按钮可点、预填名称）
 *
 * getAwesomeMcpCatalog 依赖模块级缓存态（cacheSlot/refreshInFlight），
 * 每个用例通过 vi.resetModules() + 动态 import 取得全新模块实例，互不污染。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAwesomeReadme } from "../awesome-mcp-servers";

const NOW = new Date("2026-11-05T12:00:00Z").getTime();

const README_MD = `# Awesome MCP Servers

## Contents

- [Aggregators](#aggregators)

## Server Implementations

### 🔗 <a name="aggregators"></a>Aggregators

- [Acme/npx-tools](https://github.com/Acme/npx-tools) 📇 🏠 - Run it via \`npx -y @acme/npx-tools\`. Aggregates servers.
- [PyLab/uvx-tools](https://github.com/PyLab/uvx-tools) 🐍 ☁️ - Available via \`uvx pylab-uvx-tools\`. Remote tools.
- [Plain/manual-entry](https://github.com/Plain/manual-entry) 🍎 🪟 🐧 - A plain server without embedded install command.
`;

/** mock 全局 fetch：按 URL 前缀返回/抛错 */
function stubFetch(impl: (url: string) => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request) =>
      impl(String(input instanceof Request ? input.url : input))
    )
  );
}

/** 取得全新模块实例（隔离模块级缓存态） */
async function freshModule() {
  vi.resetModules();
  return await import("../awesome-mcp-servers");
}

describe("parseAwesomeReadme", () => {
  it("解析分类、条目与安装命令推导（npm/pypi/manual）", () => {
    const catalog = parseAwesomeReadme(README_MD, "2026-11-05T00:00:00Z");
    expect(catalog.entries).toHaveLength(3);
    expect(catalog.categories).toContain("Aggregators");

    const npmEntry = catalog.entries.find((e) => e.name === "Acme/npx-tools");
    expect(npmEntry?.installTemplate).toBe("npm");
    expect(npmEntry?.npmPackage).toBe("@acme/npx-tools");
    expect(npmEntry?.suggestedCommand).toBe("npx");
    expect(npmEntry?.suggestedArgs).toEqual(["-y", "@acme/npx-tools"]);

    const pypiEntry = catalog.entries.find((e) => e.name === "PyLab/uvx-tools");
    expect(pypiEntry?.installTemplate).toBe("pypi");
    expect(pypiEntry?.pypiPackage).toBe("pylab-uvx-tools");

    // manual 条目：无推导命令（前端按钮可点，仅预填名称 + repoUrl）
    const manualEntry = catalog.entries.find((e) => e.name === "Plain/manual-entry");
    expect(manualEntry?.installTemplate).toBe("manual");
    expect(manualEntry?.suggestedCommand).toBeNull();
    expect(manualEntry?.repoUrl).toBe("https://github.com/Plain/manual-entry");
  });
});

describe("getAwesomeMcpCatalog 缓存与降级", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("[长期红线] 多源并行竞速：主源挂起时其余源立即成功（不被首源阻塞）", async () => {
    stubFetch(async (url) => {
      if (url.includes("cdn.jsdelivr.net")) {
        // 主源挂起 60s（fake timer 永不触发）——竞速下不得拖慢整体
        await new Promise((resolve) => setTimeout(resolve, 60_000));
        return okNever();
      }
      return new Response(README_MD, { status: 200 });
    });

    const { getAwesomeMcpCatalog } = await freshModule();
    // 竞速立即由 fastly/raw 源胜出；若实现退化为串行等待主源，此断言将超时失败
    const catalog = await getAwesomeMcpCatalog(true);
    expect(catalog.degraded).toBe(false);
    expect(catalog.entries.length).toBeGreaterThan(0);
  });

  it("[长期红线] 缓存过期走 SWR：立即返回旧目录，不被后台刷新阻塞", async () => {
    stubFetch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      return new Response(README_MD, { status: 200 });
    });

    const { getAwesomeMcpCatalog } = await freshModule();
    // 首次同步抓取建立缓存（推进 fake timer 让 30s 抓取完成）
    const firstPromise = getAwesomeMcpCatalog(true);
    await vi.advanceTimersByTimeAsync(30_100);
    const first = await firstPromise;
    expect(first.degraded).toBe(false);
    expect(first.entries.length).toBeGreaterThan(0);

    // 前进 7h 使缓存过期（TTL 6h）
    vi.setSystemTime(NOW + 7 * 60 * 60 * 1000);

    // 过期后调用：立即返回旧目录（stale），后台刷新挂起也不阻塞本次返回
    const stale = await getAwesomeMcpCatalog(false);
    expect(stale.entries).toHaveLength(first.entries.length);
    expect(stale.entries.length).toBeGreaterThan(0);
    expect(stale.degraded).toBe(false);
  });

  it("[长期红线] 全源失败且无缓存 → degraded 空目录，不抛错", async () => {
    stubFetch(async () => new Response("upstream down", { status: 503 }));
    const { getAwesomeMcpCatalog } = await freshModule();
    const catalog = await getAwesomeMcpCatalog(true);
    expect(catalog.degraded).toBe(true);
    expect(catalog.entries).toHaveLength(0);
    expect(catalog.error).toBeTruthy();
  });

  it("[长期红线] 全源失败但有旧缓存 → 返回旧缓存并标记 degraded", async () => {
    stubFetch(async () => new Response(README_MD, { status: 200 }));
    const { getAwesomeMcpCatalog } = await freshModule();
    const first = await getAwesomeMcpCatalog(true);
    expect(first.degraded).toBe(false);
    expect(first.entries.length).toBeGreaterThan(0);

    // 强制刷新 + 全源失败 → 降级回旧缓存
    stubFetch(async () => new Response("upstream down", { status: 503 }));
    const degraded = await getAwesomeMcpCatalog(true);
    expect(degraded.degraded).toBe(true);
    expect(degraded.entries).toHaveLength(first.entries.length);
    expect(degraded.error).toBeTruthy();
  });
});

/** 不可达占位（保持类型为 Promise<Response>，仅防御性） */
function okNever(): Promise<Response> {
  return new Promise<Response>(() => undefined);
}
