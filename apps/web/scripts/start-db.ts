// start-db.ts — 使用 embedded-postgres 启动本地 PostgreSQL（pgdata-v3）
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import path from "path";
import os from "os";

// embedded-postgres 的 pg_ctl 二进制位于 pnpm 的 hoisted node_modules 中
const PG_CTL = path.resolve(
  __dirname,
  "../../../node_modules/.pnpm/@embedded-postgres+darwin-x64@18.4.0-beta.17/node_modules/@embedded-postgres/darwin-x64/native/bin/pg_ctl",
);

// 数据目录：跨设备开发统一使用 ~/.local/share/pgdata-v3
const DATA_DIR = path.join(os.homedir(), ".local", "share", "pgdata-v3");
const LOG_FILE = path.join(DATA_DIR, "logfile");

function main() {
  if (!existsSync(PG_CTL)) {
    console.error("❌ pg_ctl 未找到:", PG_CTL);
    console.error("   请确认 embedded-postgres 已安装: pnpm install");
    process.exit(1);
  }

  if (!existsSync(DATA_DIR)) {
    console.error("❌ 数据目录未找到:", DATA_DIR);
    console.error("   请先运行 seed 初始化数据库");
    process.exit(1);
  }

  // 检查是否已在运行
  const status = spawnSync(PG_CTL, ["-D", DATA_DIR, "status"], {
    stdio: "pipe",
  });

  if (status.status === 0) {
    console.log("✅ PostgreSQL 已在运行");
    console.log(`   数据目录: ${DATA_DIR}`);
    console.log(`   端口: 5432`);
    return;
  }

  console.log("🐘 正在启动 PostgreSQL ...");
  console.log(`   数据目录: ${DATA_DIR}`);
  console.log(`   日志文件: ${LOG_FILE}`);

  const result = spawnSync(
    PG_CTL,
    ["-D", DATA_DIR, "-l", LOG_FILE, "start"],
    { stdio: "inherit" },
  );

  if (result.status === 0) {
    console.log("✅ PostgreSQL 已启动 (端口 5432)");
  } else {
    console.error("❌ PostgreSQL 启动失败，请查看日志:", LOG_FILE);
    process.exit(1);
  }
}

main();