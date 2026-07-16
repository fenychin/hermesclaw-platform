import fs from "fs";
import { join } from "path";

function findChatLogs() {
  const filePath = join(process.cwd(), ".dev-stdout.log");
  if (!fs.existsSync(filePath)) {
    console.log("Log file not found");
    return;
  }
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  const occurrences: { line: number; text: string }[] = [];
  lines.forEach((line, idx) => {
    if (line.includes("/api/chat")) {
      occurrences.push({ line: idx, text: line });
    }
  });

  console.log(`Found ${occurrences.length} occurrences:`);
  occurrences.forEach((occ) => {
    console.log(`Line ${occ.line}: ${occ.text}`);
  });
}

findChatLogs();
