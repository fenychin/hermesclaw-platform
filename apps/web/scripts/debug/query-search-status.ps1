$connStr = "postgresql://postgres:postgres@localhost:5432/hermesclaw"
$sql = "SELECT `\"taskId`\", `\"query`\", `\"executionStatus`\", `\"lastFailureReason`\", `\"lastErrorMessage`\", attempts FROM search_task ORDER BY `\"createdAt`\" DESC LIMIT 1;"

$env:PGPASSWORD = "postgres"
& "C:\Program Files\PostgreSQL\16\bin\psql.exe" $connStr -c $sql
