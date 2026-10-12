# L.14 完整验证：新建连接 + 断开 + 终止 + 列表
# 全部应返回 200 (dev 模式免认证)

$tests = @(
  @{
    name = "1. 新建连接 (POST /api/runtime/leases)"
    method = "POST"
    url = "http://localhost:3000/api/runtime/leases"
    body = '{"workspaceId":"ws-admin","capabilityKey":"default-hermes","leaseMode":"sticky","ttlSec":3600}'
  }
)

# 先建一个连接拿 leaseId
$r1 = Invoke-WebRequest -Uri $tests[0].url -Method POST -ContentType "application/json" -Body $tests[0].body -UseBasicParsing -TimeoutSec 20
$j1 = $r1.Content | ConvertFrom-Json
$leaseId = $j1.data.leaseId
Write-Host "[1] Status: $($r1.StatusCode) | leaseId: $leaseId"

# 获取 runtimeId (查 SSE 列表)
$r2 = Invoke-WebRequest -Uri "http://localhost:3000/settings/runtime" -UseBasicParsing -TimeoutSec 20
Write-Host "[2] Page: $($r2.StatusCode)"

# 断开 (POST)
if ($leaseId) {
  $body = '{"workspaceId":"ws-admin","reason":"L.14 e2e test"}'
  $encoded = [uri]::EscapeDataString($leaseId)
  $r3 = Invoke-WebRequest -Uri "http://localhost:3000/api/runtime/leases/$encoded/disconnect" -Method POST -ContentType "application/json" -Body $body -UseBasicParsing -TimeoutSec 20
  Write-Host "[3] Disconnect: $($r3.StatusCode) | $($r3.Content.Substring(0, [Math]::Min(150, $r3.Content.Length)))"
}

# 再建一个（验证幂等）
$r4 = Invoke-WebRequest -Uri $tests[0].url -Method POST -ContentType "application/json" -Body $tests[0].body -UseBasicParsing -TimeoutSec 20
$j4 = $r4.Content | ConvertFrom-Json
Write-Host "[4] Re-create: $($r4.StatusCode) | idempotency: $($j4.data.idempotency) | runtimeId: $($j4.data.runtimeId)"
