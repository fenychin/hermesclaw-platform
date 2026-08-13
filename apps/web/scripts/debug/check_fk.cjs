const { Pool } = require('pg');
const pp = new Pool({ connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw' });
(async () => {
  const sql = `
    SELECT
      tc.constraint_name,
      tc.table_name,
      kcu.column_name,
      ccu.table_name AS foreign_table_name,
      ccu.column_name AS foreign_column_name
    FROM information_schema.table_constraints AS tc
    JOIN information_schema.key_column_usage AS kcu
      ON tc.constraint_name = kcu.constraint_name
    JOIN information_schema.constraint_column_usage AS ccu
      ON ccu.constraint_name = tc.constraint_name
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_name IN ('HermesCognitiveSession', 'OpenClawDeliverySession', 'WorkflowSession')
  `;
  const r = await pp.query(sql);
  r.rows.forEach(x => console.log(JSON.stringify(x)));
  await pp.end();
})();
