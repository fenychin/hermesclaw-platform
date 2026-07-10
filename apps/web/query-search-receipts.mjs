import pkg from 'pg';
const { Client } = pkg;

const client = new Client({
  connectionString: 'postgresql://postgres:postgres@localhost:5432/hermesclaw'
});

await client.connect();

// 查询最新的搜索任务及其执行回执
const taskRes = await client.query(`
  SELECT
    st."taskId",
    st."query",
    st."executionStatus",
    st."lastFailureReason",
    st."lastErrorMessage",
    st.attempts,
    st."createdAt",
    st."completedAt",
    json_agg(
      json_build_object(
        'receiptId', sar."receiptId",
        'engineType', sar."engineType",
        'outcome', sar.outcome,
        'failureReason', sar."failureReason",
        'errorMessage', sar."errorMessage",
        'durationMs', sar."durationMs",
        'executedAt', sar."executedAt"
      )
      ORDER BY sar."executedAt"
    ) as receipts
  FROM search_task st
  LEFT JOIN "SearchActionReceipt" sar ON sar."searchTaskId" = st.id
  WHERE st."taskId" = 'search-91407246-0df3-490e-b702-e28b91c824f5'
  GROUP BY st.id, st."taskId", st."query", st."executionStatus",
           st."lastFailureReason", st."lastErrorMessage", st.attempts,
           st."createdAt", st."completedAt"
`);

console.log(JSON.stringify(taskRes.rows[0], null, 2));

await client.end();
