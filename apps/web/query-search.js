import pg from 'pg';
const { Client } = pg;

const client = new Client({
  connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw'
});

await client.connect();
const res = await client.query(
  'SELECT "taskId", "query", "executionStatus", "lastFailureReason", "lastErrorMessage", attempts, "createdAt" FROM search_task ORDER BY "createdAt" DESC LIMIT 1'
);
console.log(JSON.stringify(res.rows[0], null, 2));
await client.end();
