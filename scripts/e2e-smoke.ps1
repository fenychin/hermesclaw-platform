$urls = @(
  'api/supermemory/status',
  'api/memory/search?q=test',
  'api/receipts',
  'api/skill-drafts',
  'api/devices',
  'api/openclaw/mcp',
  'api/openclaw/channels',
  'api/models',
  'api/tools',
  'api/schedules',
  'api/schedules/templates',
  'api/cron/user-cron-tick',
  'brain/supermemory',
  'brain/memory?view=admin',
  'settings/audit/receipts',
  'brain/skill-drafts',
  'settings/models',
  'settings/devices',
  'settings/mcp-servers',
  'settings/channels',
  'workspace/automations'
)

$results = @()
foreach ($u in $urls) {
  $code = 'ERR'
  $body = ''
  try {
    $r = Invoke-WebRequest -Uri ('http://localhost:3000/' + $u) -UseBasicParsing -TimeoutSec 8 -ErrorAction SilentlyContinue
    $code = $r.StatusCode
    $body = ($r.Content | Out-String).Substring(0, [Math]::Min(80, $r.Content.Length))
  } catch {
    $code = $_.Exception.Response.StatusCode.value__
    if (-not $code) { $code = 'CONN' }
  }
  '{0,4}  /{1}' -f $code, $u
}
