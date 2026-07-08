import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

describe("seed.ts 安全基线", () => {
  const seedPath = path.resolve(__dirname, "../../../../prisma/seed.ts");
  const source = fs.readFileSync(seedPath, "utf-8");

  it("不应包含已泄露的默认管理员密码", () => {
    expect(source).not.toContain("hermesclaw2026");
  });

  it("应从 ADMIN_PASSWORD 环境变量读取管理员密码", () => {
    expect(source).toContain("process.env.ADMIN_PASSWORD");
  });
});
