import fs from "fs";
import { join } from "path";

function tailFile(filename: string, lineCount: number = 100) {
  const filePath = join(process.cwd(), filename);
  if (!fs.existsSync(filePath)) {
    console.log(`${filename} does not exist`);
    return;
  }
  const buffer = fs.readFileSync(filePath);
  const lines = buffer.toString().split("\n");
  const tailLines = lines.slice(-lineCount);
  console.log(`--- Last ${lineCount} lines of ${filename} ---`);
  console.log(tailLines.join("\n"));
}

tailFile(".dev-stdout.log", 100);
