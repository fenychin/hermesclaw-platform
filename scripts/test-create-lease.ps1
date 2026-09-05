$body = '{"workspaceId":"ws-admin","capabilityKey":"default-hermes","leaseMode":"sticky","ttlSec":3600}'
try {
  $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/runtime/leases' -Method POST -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 20
  Write-Host ("[" + $r.StatusCode + "]")
  Write-Host $r.Content
} catch {
  Write-Host ("[ERR] " + $_.Exception.Message)
  if ($_.Exception.Response) {
    $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    Write-Host $reader.ReadToEnd()
  }
}
