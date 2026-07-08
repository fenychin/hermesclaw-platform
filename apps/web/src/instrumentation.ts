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
}
