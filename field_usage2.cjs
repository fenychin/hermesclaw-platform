const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const lines = fs.readFileSync('prisma/schema.prisma', 'utf8').split('\n');
const models = ['Memory','Skill','Connector','ActionReceipt','ExecutionSummary','CapabilityVersion','RuntimeLease','RuntimeIncident','HermesCognitiveSession','OpenClawDeliverySession','WorkflowSession','OrchestrationSession','SubAgentTask'];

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

function toCamel(s) { return s[0].toLowerCase() + s.slice(1); }

// 用 ripgrep 已安装的，需找 rg 命令
function rgCount(pattern, paths) {
  // 直接用 Node fs 扫描
  let total = 0;
  const files = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    const s = fs.statSync(dir);
    if (s.isFile()) { files.push(dir); return; }
    if (s.isDirectory()) {
      for (const f of fs.readdirSync(dir)) {
        const fp = path.join(dir, f);
        if (fp.includes('node_modules') || fp.includes('.next') || fp.includes('__tests__') || fp.includes('.test.')) continue;
        walk(fp);
      }
    }
  }
  for (const p of paths) walk(p);
  const re = new RegExp(pattern);
  for (const f of files) {
    try {
      const content = fs.readFileSync(f, 'utf8');
      const matches = content.match(new RegExp(pattern, 'g'));
      if (matches) total += matches.length;
    } catch(e) {}
  }
  return total;
}

const appDirs = ['apps/web/src/lib/server', 'apps/web/src/app/api', 'packages/event-contracts/src', 'packages/hermes-kernel/src', 'packages/openclaw-adapter/src', 'packages/industry-pack-sdk/src'];
for (const dir of appDirs) {
  if (!fs.existsSync(dir)) continue;
}

console.log('======= 字段在业务代码中的真实读写次数 =======\n');
for (const m of models) {
  const fields = (schemaFieldsMap[m] || []).filter(f => f !== 'id');
  const camel = toCamel(m);
  console.log(`\n========== ${m} ==========`);
  for (const f of fields) {
    // 查找 prisma.{camel}.X({...f...} 模式
    const readPattern = `prisma\.${camel}\.[a-zA-Z]+[^,)]*${f}`;
    const writePattern = `(create|update|upsert)\s*\(\s*\{[^}]*${f}`;
    const reads = rgCount(readPattern, appDirs.filter(p => fs.existsSync(p)));
    const writes = rgCount(writePattern, appDirs.filter(p => fs.existsSync(p)));
    const total = reads + writes;
    const marker = total === 0 ? '⚠️ 未使用' : `✅ ${reads}R/${writes}W`;
    console.log(`  ${f.padEnd(28)} ${marker}`);
  }
}
