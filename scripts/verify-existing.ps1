$urls = @('api/openclaw/mcp', 'api/openclaw/channels', 'api/models', 'api/tools')
foreach ($u in $urls) {
  $r = Invoke-WebRequest -Uri ('http://localhost:3000/' + $u) -UseBasicParsing -TimeoutSec 12 -ErrorAction SilentlyContinue
  $code = $r.StatusCode
  $body = ''
  if ($r.Content) { $body = ($r.Content).Substring(0, [Math]::Min(120, $r.Content.Length)) }
  Write-Host "[$code] /$u"
  if ($body) { Write-Host "  body: $body" }
}
