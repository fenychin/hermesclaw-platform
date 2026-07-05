const { Pool } = require('pg');
(async () => {
  const pp = new Pool({ connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw_dev' });
  try {
    const r = await pp.query("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY tablename");
    console.log('Tables found:', r.rows.length);
    r.rows.forEach(x => console.log('  ' + x.tablename));
  } finally {
    await pp.end();
  }
})();
