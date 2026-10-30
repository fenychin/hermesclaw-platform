import { ALL_QUESTIONS } from "@/lib/diagnosis/questions";
import { HR_QUESTIONS, FINANCE_QUESTIONS } from "@/lib/compass/extended-questions";
import { writeFileSync } from "node:fs";
const out: string[] = [];
for (const q of [...ALL_QUESTIONS, ...HR_QUESTIONS, ...FINANCE_QUESTIONS]) {
  out.push(q.title);
  if (q.subtitle) out.push(q.subtitle);
  for (const o of q.options) {
    out.push(o.label);
    if (o.hint) out.push(o.hint);
  }
}
writeFileSync("en-strings-dump.json", JSON.stringify(out, null, 0), "utf-8");
console.log("strings:", out.length);
