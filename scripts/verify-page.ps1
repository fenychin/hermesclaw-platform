$r = Invoke-WebRequest -Uri 'http://localhost:3000/settings/runtime' -UseBasicParsing -TimeoutSec 15
Write-Host ("Page: " + $r.StatusCode + " | length: " + $r.Content.Length)
