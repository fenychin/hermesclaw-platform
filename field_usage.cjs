const fs = require('fs');
const { execSync } = require('child_process');
const lines = fs.readFileSync('prisma/schema.prisma', 'utf8').split('\n');
const models = ['Memory','Skill','Connector','ActionReceipt','ExecutionSummary','CapabilityVersion','RuntimeLease','RuntimeIncident','HermesCognitiveSession','OpenClawDeliverySession','WorkflowSession','OrchestrationSession','SubAgentTask'];

// 收集每个 model 的所有字段
const schemaFieldsMap = {};
let curModel = null, depth = 0;
for (const l of lines) {
  const stripped = l.trim().replace(/\/\/.*$/, '').trim();
  const m1 = stripped.match(/^model\s+(\w+)\s*\{/);
  if (m1) { curModel = m1[1]; depth = 1; schemaFieldsMap[curModel] = []; continue; }
  if (curModel) {
    if (stripped.includes('{')) depth++;
    if (stripped.includes('}')) { depth--; if (depth === 0) { curModel = null; continue; } }
    if (depth >= 1 && !stripped.startsWith('@@')) {
      const fm = stripped.match(/^(\w+)\s+/);
      if (fm && !stripped.includes('@relation')) {
        schemaFieldsMap[curModel].push(fm[1]);
      }
    }
  }
}

// 把 camelCase 转回 PascalCase 用于 grep
function toModelName(pascal) {
  return pascal[0].toLowerCase() + pascal.slice(1);
}

for (const m of models) {
  const fields = (schemaFieldsMap[m] || []).filter(f => f !== 'id');
  const camel = toModelName(m);
  console.log(`\n========== ${m} (${fields.length} fields) ==========`);
  console.log('字段名 | 是否在业务代码中读写（grep 结果数）');
  for (const f of fields) {
    // 在 prisma.X.<field>: 或 prisma.X.create({data:{<field>: 或 prisma.X.findMany({where:{<field>: 等模式中查找
    let reads = 0, writes = 0;
    try {
      reads = parseInt(execSync(`grep -rE "prisma\.${camel}\.[a-zA-Z]+\([^)]*\b${f}\b" apps/web/src/lib/server/ apps/web/src/app/api/ packages/ 2>/dev/null | grep -v __tests__ | grep -v ".test." | wc -l`, {encoding:'utf8'}).trim()) || 0;
    } catch(e) { reads = -1; }
    try {
      writes = parseInt(execSync(`grep -rE "(create|update|upsert)\(\s*\{[^}]*\b${f}\b" apps/web/src/lib/server/ apps/web/src/app/api/ packages/ 2>/dev/null | grep -v __tests__ | grep -v ".test." | wc -l`, {encoding:'utf8'}).trim()) || 0;
    } catch(e) { writes = -1; }
    const total = reads + writes;
    if (total > 0) {
      console.log(`  ${f.padEnd(28)} ✅ ${total} 次 (读${reads}/写${writes})`);
    } else {
      console.log(`  ${f.padEnd(28)} ⚠️ 未发现`);
    }
  }
}
