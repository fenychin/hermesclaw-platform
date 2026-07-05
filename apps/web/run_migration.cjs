const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'prisma', 'migrations', '20260705_add_session_triad', 'migration.sql'), 'utf-8');

(async () => {
  const pp = new Pool({
    connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw'
  });
  try {
    await pp.query('BEGIN');
    const result = await pp.query(sql);
    await pp.query('COMMIT');
    console.log('Migration applied successfully.');
    console.log('Result:', JSON.stringify(result.slice(0, 3)));
  } catch(e) {
    await pp.query('ROLLBACK');
    console.error('Migration FAILED:', e.message);
    process.exit(1);
  } finally {
    await pp.end();
  }
})();
