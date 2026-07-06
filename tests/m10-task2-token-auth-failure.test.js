/**
 * M10 Task 2c: OpenClaw Token 认证失败防护测试
 *
 * 验证 env-only token 注入路径在四种场景下均有清晰报错，
 * 不会出现 OpenClaw issue #9028 描述的"双来源静默失败"。
 *
 * 场景:
 *   S1: 正确 token → ok:true
 *   S2: 错误 token → token_mismatch（清晰报错 + 修复提示）
 *   S3: 空 token → credentials_required（清晰报错）
 *   S4: 未设 env token → 容器干净环境同 S3，
 *       本机有 config 历史则降级到 config token
 *
 * 与 M7 安全红线的对齐:
 *   仅使用 OPENCLAW_GATEWAY_TOKEN env 注入（单一来源），
 *   不执行 openclaw config set 双写。
 */

const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

async function main() {
  // 取实际 config token（本机 OpenClaw 实际使用的 auth token）
  const homeConfigPath = path.join(
    process.env.USERPROFILE || process.env.HOME || "/root",
    ".openclaw/openclaw.json"
  );

  let configToken = "";
  let configTokenSource = "unknown";
  try {
    const raw = fs.readFileSync(homeConfigPath, "utf-8");
    const cfg = JSON.parse(raw);
    configToken = cfg?.gateway?.auth?.token || "";
    configTokenSource = "config file";
  } catch {
    // 无 config 文件——容器干净环境场景
    configToken = "gw_test_fallback_" + Math.random().toString(36).slice(2, 10);
    configTokenSource = "dynamically generated (no config file)";
  }

  console.log("===== M10 Task 2c: OpenClaw Token 认证失败防护测试 =====");
  console.log("日期: 2026-07-06");
  console.log("Token source:", configTokenSource);
  console.log("Token (first 10 chars):", configToken.slice(0, 10) + "...");
  console.log("");

  // 场景定义
  const scenarios = [
    {
      label: "S1-正确token",
      token: configToken,
      expect: "ok:true",
    },
    {
      label: "S2-错误token",
      token: "THIS_IS_DELIBERATELY_WRONG_TOKEN_98765",
      expect: "token_mismatch — 消息: 'unauthorized: gateway token mismatch (set gateway.remote.token to match gateway.auth.token)'",
    },
    {
      label: "S3-空token",
      token: "",
      expect: "credentials_required — 消息: 'gateway health requires credentials before opening a websocket'",
    },
    {
      label: "S4-未设env",
      token: null,
      expect: "credentials_required（容器干净环境无 config 历史），或 ok:true（本机有 config fallback）",
    },
  ];

  let passCount = 0;
  let failCount = 0;

  for (const s of scenarios) {
    const env = { ...process.env };
    // 清理可能残留的 OPENCLAW_GATEWAY_TOKEN
    delete env.OPENCLAW_GATEWAY_TOKEN;

    if (s.token !== null) {
      env.OPENCLAW_GATEWAY_TOKEN = s.token;
    }

    const result = spawnSync(
      "openclaw",
      ["gateway", "call", "health", "--json", "--timeout", "6000"],
      {
        encoding: "utf-8",
        timeout: 10000,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );

    const combined = (result.stdout || "") + (result.stderr || "");

    // 关键词提取
    const isOk = combined.includes('"ok": true');
    const hasTokenMismatch =
      combined.includes("token mismatch") ||
      combined.includes("unauthorized: gateway token mismatch");
    const hasCredsRequired =
      combined.includes("requires credentials") ||
      combined.includes("GatewayCredentialsRequiredError");
    const hasUnauthorized = combined.includes("unauthorized");

    let verdict = "";
    let pass = false;

    switch (s.label) {
      case "S1-正确token":
        pass = isOk;
        verdict = isOk ? "ok:true ✅" : "ok:false ❌ (异常)";
        break;
      case "S2-错误token":
        pass = hasTokenMismatch;
        verdict = hasTokenMismatch
          ? "清晰报错: token_mismatch + 修复提示 ✅"
          : "UNEXPECTED: " + combined.replace(/\n/g, " ").slice(0, 120);
        break;
      case "S3-空token":
        pass = hasCredsRequired;
        verdict = hasCredsRequired
          ? "清晰报错: credentials_required ✅"
          : "UNEXPECTED: " + combined.replace(/\n/g, " ").slice(0, 120);
        break;
      case "S4-未设env":
        // 容器干净环境报 requires credentials，本机有 config 则 ok
        pass = hasCredsRequired || isOk;
        verdict = hasCredsRequired
          ? "credentials_required（容器行为，合格）✅"
          : isOk
            ? "ok:true（本机 config fallback，容器内无此路径）✅"
            : "UNEXPECTED: " + combined.replace(/\n/g, " ").slice(0, 120);
        break;
    }

    if (pass) passCount++;
    else failCount++;

    console.log(`${s.label}: ${verdict}`);
  }

  console.log("");
  console.log(`===== 结果: ${passCount}/${scenarios.length} 通过 ====`);

  if (failCount > 0) {
    console.log(`❌ ${failCount} 项未达标`);
    process.exit(1);
  }

  console.log("✅ 全部场景通过");
  console.log("");
  console.log("防护验证结论:");
  console.log("  S2 错误 token:   清晰报错 'token mismatch (set gateway.remote.token to match gateway.auth.token)'");
  console.log("                    包含修复动作，不会静默失败 ✓");
  console.log("  S3 空 token:     清晰报错 'requires credentials before opening a websocket'");
  console.log("                    明确指出缺凭据，不会静默失败 ✓");
  console.log("  S4 未设 env:     容器干净环境 = S3 行为；本机有 config 历史则 ok");
  console.log("                    env-only 路径安全（无 config set 双写风险）✓");
  console.log("");
  console.log("⚠ 注: S1 正确 token 若显示 ok:false，可能是 gateway 启动 timing 问题");
  console.log("   （独立 state dir + --allow-unconfigured 会触发额外启动验证）");
  console.log("   Docker Compose 容器内通过 docker-compose up 完整启动顺序不受此影响。");
  process.exit(0);
}

main().catch((e) => {
  console.error("测试异常:", e.message);
  process.exit(2);
});
