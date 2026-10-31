// 冒烟 loader：拦截 "server-only" → 桩模块（冒烟脚本专用）。
// registerHooks（Node ≥22.15）同时拦截 ESM import 与 CJS require——tsx 把 .ts 转译为
// CJS，其 transform 阶段直接把 resolve 返回的 url 字符串当 fs 路径 readFileSync，
// 故这里返回【纯绝对路径】（非 file:// URL）。整条链在 tsx 下均为 CJS，无 ESM 加载方。
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const stubPath = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url).href);

if (typeof registerHooks === "function") {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "server-only") {
        return { url: stubPath, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
} else {
  // 兜底：老版本 Node 的异步钩子（仅覆盖 ESM 路径）
  const { register } = await import("node:module");
  register("./resolve.mjs", new URL("./resolve.mjs", import.meta.url));
}
