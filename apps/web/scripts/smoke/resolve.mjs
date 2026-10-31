// resolve 钩子：拦截 "server-only" → 桩模块；其余交还默认/tsx 解析链
export async function resolve(specifier, context, next) {
  if (specifier === "server-only") {
    return { url: pathToFileURLStub(), shortCircuit: true };
  }
  return next(specifier, context);
}

function pathToFileURLStub() {
  const { pathToFileURL } = import("node:url");
  // 同步场景避免顶层 await：用内联 data URL 承载桩
  return `data:text/javascript,${encodeURIComponent("export const __serverOnlyStub = true;")}`;
}
