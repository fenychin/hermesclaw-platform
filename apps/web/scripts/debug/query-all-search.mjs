import pkg from 'pg';
const { Client } = pkg;

const client = new Client({
  connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw'
});

await client.connect();

// 查询最近10个搜索任务
const res = await client.query(`
  SELECT
    "taskId",
    "query",
    "executionStatus",
    "lastFailureReason",
    "lastErrorMessage",
    attempts,
    "createdAt"
  FROM search_task
  ORDER BY "createdAt" DESC
  LIMIT 10
`);

console.log(JSON.stringify(res.rows, null, 2));

await client.end();
