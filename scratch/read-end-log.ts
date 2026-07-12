import fs from "fs";
import { join } from "path";

function printLastLines() {
  const filePath = join(process.cwd(), ".dev-stdout.log");
  if (!fs.existsSync(filePath)) {
    console.log("Log file not found");
    return;
  }
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  const tail = lines.slice(-200);
  console.log(`--- Last 200 lines of log ---`);
  tail.forEach((line, idx) => {
    console.log(`${lines.length - 200 + idx}: ${line}`);
  });
}

printLastLines();
