/**
 * [只读侦察] default workspace 退役前盘点
 * 1) 所有含 workspace_id 列的表  2) 每表 workspace_id='default' 行数  3) FK 约束情况
 */
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  const cols: any[] = await prisma.$queryRaw`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'workspaceId'
    ORDER BY table_name`;
  console.log(`含 workspace_id 列的表共 ${cols.length} 个\n`);

  const fks: any[] = await prisma.$queryRaw`
    SELECT tc.table_name, tc.constraint_name, ccu.table_name AS ref_table
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = 'public'
      AND ccu.column_name = 'id' AND ccu.table_name = 'Workspace'`;
  const fkByTable = new Map(fks.map((f) => [f.table_name, f.constraint_name]));

  console.log('表名'.padEnd(32) + "default行数".padEnd(12) + "FK→Workspace");
  for (const c of cols) {
    const t = c.table_name;
    const cnt: any[] = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS n FROM "${t}" WHERE "workspaceId" = 'default'`,
    );
    const fk = fkByTable.has(t) ? '✅ ' + fkByTable.get(t) : '— 无FK';
    console.log(t.padEnd(32) + String(cnt[0].n).padEnd(12) + fk);
  }

  const ws: any[] = await prisma.$queryRaw`
    SELECT id, name, status, kind FROM "Workspace" ORDER BY "createdAt"`;
  console.log('\n当前 Workspace 行:');
  for (const w of ws) console.log(`  ${w.id}  status=${w.status} kind=${w.kind}`);
}

main()
  .catch((e) => { console.error('侦察失败:', e); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
