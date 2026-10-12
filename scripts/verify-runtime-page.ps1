# L.14 修复：实例状态面板新建连接 - 端到端验证

$tests = @(
  @{ name = "POST /api/runtime/leases (新建连接)"; method = "POST"; url = "http://localhost:3000/api/runtime/leases"; body = '{"workspaceId":"ws-admin","capabilityKey":"default-hermes","leaseMode":"sticky","ttlSec":3600}' }
  @{ name = "GET /api/runtime/instances?workspaceId=ws-admin (列表)"; method = "GET"; url = "http://localhost:3000/api/runtime/instances?workspaceId=ws-admin"; body = $null }
  @{ name = "GET /settings/runtime (页面)"; method = "GET"; url = "http://localhost:3000/settings/runtime"; body = $null }
)

foreach ($t in $tests) {
  Write-Host ""
  Write-Host "=== $($t.name) ==="
  try {
    $params = @{
      Uri = $t.url
      Method = $t.method
      UseBasicParsing = $true
      TimeoutSec = 20
    }
    if ($t.body) {
      $params["Body"] = $t.body
      $params["ContentType"] = "application/json"
    }
    $r = Invoke-WebRequest @params
    Write-Host "Status: $($r.StatusCode)"
    $preview = $r.Content.Substring(0, [Math]::Min(300, $r.Content.Length))
    Write-Host "Body: $preview"
  } catch {
    $code = $_.Exception.Response.StatusCode.value__
    Write-Host "Status: $code"
    $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    Write-Host "Body: $($reader.ReadToEnd())"
  }
}
