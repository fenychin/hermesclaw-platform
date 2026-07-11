import { verifyRequiredEnv } from "@/lib/env";

export async function register() {
  // 生产环境启动期强制校验关键环境变量与安全开关
  if (process.env.NODE_ENV === "production") {
    const errors = verifyRequiredEnv();
    if (errors.length > 0) {
      const message = `Startup env validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`;
      console.error(message);
      throw new Error(message);
    }
  }

  // dev 模式：服务端预热 auth 端点，提前触发 Turbopack 冷编译
  // —— 客户端 DevAuthGate 会轮询确认就绪，这里提前 2s 发起可减少客户端等待
  if (process.env.NODE_ENV === "development") {
    const port = process.env.PORT || 3000;
    setTimeout(() => {
      fetch(`http://localhost:${port}/api/auth/session`)
        .then(async (r) => {
          const text = await r.text();
          if (text.trimStart().startsWith("{")) {
            console.log("[instrumentation] auth endpoint pre-warmed");
          }
        })
        .catch(() => {
          /* 服务端预热失败无所谓，客户端 DevAuthGate 会兜底轮询 */
        });
    }, 2000);
  }
}
