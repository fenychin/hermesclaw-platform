$r = Invoke-WebRequest -Uri 'http://localhost:3000/settings/runtime' -UseBasicParsing -TimeoutSec 15
Write-Host "Page: $($r.StatusCode)"
$c = $r.Content
if ($c -match 'data-status="(\w+)"') {
  Write-Host "Status attribute: $($matches[1])"
}
if ($c -match 'data-testid="event-stream-status-dot"') {
  Write-Host "Dot element present: YES"
}
