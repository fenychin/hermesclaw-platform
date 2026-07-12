import fs from "fs";
import { join } from "path";

function printErrorLogs() {
  const filePath = join(process.cwd(), ".dev-stdout.log");
  if (!fs.existsSync(filePath)) {
    console.log("Log file not found");
    return;
  }
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  console.log(`--- Context from line 3270 to 3370 ---`);
  for (let i = 3270; i < Math.min(lines.length, 3370); i++) {
    console.log(`${i}: ${lines[i]}`);
  }
}

printErrorLogs();
