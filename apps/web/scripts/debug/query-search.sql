SELECT
  "taskId",
  "query",
  "executionStatus",
  "lastFailureReason",
  "lastErrorMessage",
  "attempts",
  "createdAt",
  "completedAt"
FROM "search_task"
ORDER BY "createdAt" DESC
LIMIT 1;
