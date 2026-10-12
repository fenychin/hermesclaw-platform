// stop-db.ts — 停止本地 PostgreSQL（pgdata-v3）
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import path from "path";
import os from "os";

const PG_CTL = path.resolve(
  __dirname,
  "../../../node_modules/.pnpm/@embedded-postgres+darwin-x64@18.4.0-beta.17/node_modules/@embedded-postgres/darwin-x64/native/bin/pg_ctl",
);

const DATA_DIR = path.join(os.homedir(), ".local", "share", "pgdata-v3");

function main() {
  if (!existsSync(PG_CTL)) {
    console.error("❌ pg_ctl 未找到:", PG_CTL);
    process.exit(1);
  }

  if (!existsSync(DATA_DIR)) {
    console.log("⚠️  数据目录不存在，无需停止");
    return;
  }

  const status = spawnSync(PG_CTL, ["-D", DATA_DIR, "status"], {
    stdio: "pipe",
  });

  if (status.status !== 0) {
    console.log("⚠️  PostgreSQL 未在运行");
    return;
  }

  console.log("🛑 正在停止 PostgreSQL ...");
  const result = spawnSync(PG_CTL, ["-D", DATA_DIR, "stop"], {
    stdio: "inherit",
  });

  if (result.status === 0) {
    console.log("✅ PostgreSQL 已停止");
  } else {
    console.error("❌ 停止失败，请手动检查");
    process.exit(1);
  }
}

main();