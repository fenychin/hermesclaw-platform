import { createHash } from "node:crypto";
// 模拟 forgot-password 生成逻辑
const rawToken = "test-raw-token-" + Date.now();
const tokenHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
console.log("rawToken:", rawToken);
console.log("hash     :", tokenHash.slice(0, 16) + "...");

// 模拟 reset-password 寻找 token：findUnique({ where: { token: hash } })
// 说明：DB 存的 key 是 hash(rawToken)，客户端提交的是 rawToken（邮件链接里的明文），
// 服务端 hash 后比对。此路径不依赖 email —— 已从代码确认（route.ts:66-70 用 token.userId）。
console.log("\n后端流程（reset-password/route.ts）:");
console.log("1. 客户端提交 rawToken（邮件链接中的明文）");
console.log("2. 服务端 tokenHash = sha256(rawToken)");
console.log("3. prisma findUnique({ where:{ token: tokenHash } }) → 返回 resetToken");
console.log("4. user = findUnique({ where:{ id: resetToken.userId } })  ← 无 email 依赖");
console.log("\n✅ 结论：无 email 参数可完成重置（email 为可选）");
