import pg from "pg";
const { Pool } = pg;
const pool = new Pool({ connectionString: "postgresql://postgres:postgres@localhost:5432/hermesclaw" });

try {
  const r = await pool.query(`
INSERT INTO "Workflow" (id, "workspaceId", name, description, status, nodes, edges, "createdAt", "updatedAt")
VALUES ('auto-schedule-default', 'ws-system', '自动化调度执行', '自动化定时任务的默认Workflow', 'active',
  '[{"id":"entry","kind":"noop","name":"调度入口","config":{}},{"id":"execute","kind":"noop","name":"业务执行","config":{}},{"id":"complete","kind":"noop","name":"完成","config":{}}]',
  '[{"from":"entry","to":"execute"},{"from":"execute","to":"complete"}]',
  NOW(), NOW()
) ON CONFLICT (id) DO UPDATE SET status = 'active', "updatedAt" = NOW()
RETURNING id, name`);
  console.log("CREATED:", r.rows[0]);
} catch (e) {
  console.error(e.message);
}
await pool.end();
