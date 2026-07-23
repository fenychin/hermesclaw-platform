# 直接通过 WS 发送 navigate 消息测试
# 先获取活跃 session
Write-Output "=== 获取活跃 session ==="
try {
    $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/browser/sessions?status=running' -UseBasicParsing -TimeoutSec 10
    Write-Output "Sessions: $($r.Content)"
} catch {
    Write-Output "Failed: $($_.Exception.Message)"
}

# 测试 navigate API（如果存在）
Write-Output "`n=== 测试 navigate API ==="
try {
    $body = @{ url = 'https://www.youtube.com' } | ConvertTo-Json
    $r2 = Invoke-WebRequest -Uri 'http://localhost:3000/api/agent/browser-tools/navigate' -Method POST -Body $body -ContentType 'application/json' -UseBasicParsing -TimeoutSec 30
    Write-Output "Status: $($r2.StatusCode)"
    Write-Output "Body: $($r2.Content)"
} catch {
    Write-Output "Navigate failed: $($_.Exception.Message)"
    if ($_.Exception.Response) {
        $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
        Write-Output "Error body: $($reader.ReadToEnd())"
    }
}
