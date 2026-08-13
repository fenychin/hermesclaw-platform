$urls = @(
  'brain/supermemory',
  'brain/memory-search',
  'settings/audit/receipts',
  'brain/skill-drafts',
  'settings/models',
  'settings/devices',
  'settings/mcp-servers',
  'settings/channels',
  'workspace/automations'
)
foreach ($u in $urls) {
  $r = Invoke-WebRequest -Uri ('http://localhost:3000/' + $u) -UseBasicParsing -TimeoutSec 10 -ErrorAction SilentlyContinue
  '{0,4}  /{1}' -f $r.StatusCode, $u
}
