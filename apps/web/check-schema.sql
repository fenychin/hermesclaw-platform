-- 创建临时表记录字段检查结果
DROP TABLE IF EXISTS _schema_check;
CREATE TABLE _schema_check (table_name TEXT, column_name TEXT, exists_at INTEGER);

-- 检查 WorkflowRun.stepLogs
INSERT INTO _schema_check (table_name, column_name, exists_at)
SELECT 'WorkflowRun', 'stepLogs', COUNT(*)::INTEGER
FROM information_schema.columns
WHERE table_name = 'WorkflowRun' AND column_name = 'stepLogs';

-- 检查 ActionReceipt.traceId
INSERT INTO _schema_check (table_name, column_name, exists_at)
SELECT 'ActionReceipt', 'traceId', COUNT(*)::INTEGER
FROM information_schema.columns
WHERE table_name = 'ActionReceipt' AND column_name = 'traceId';

-- 检查所有 WorkflowRun 字段
INSERT INTO _schema_check (table_name, column_name, exists_at)
SELECT 'WorkflowRun_all', column_name, 1
FROM information_schema.columns
WHERE table_name = 'WorkflowRun';

-- 检查所有 ActionReceipt 字段
INSERT INTO _schema_check (table_name, column_name, exists_at)
SELECT 'ActionReceipt_all', column_name, 1
FROM information_schema.columns
WHERE table_name = 'ActionReceipt';
