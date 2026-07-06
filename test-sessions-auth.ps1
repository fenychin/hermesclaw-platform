$ProgressPreference = 'SilentlyContinue'
$base = 'http://localhost:3000'
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession

try {
  # 1) Get CSRF token
  $csrfResp = Invoke-WebRequest -Uri "$base/api/auth/csrf" -Method GET -WebSession $session -UseBasicParsing
  $csrfObj = $csrfResp.Content | ConvertFrom-Json
  $csrfToken = $csrfObj.csrfToken
  Write-Host "CSRF token: $csrfToken"

  # 2) Login via credentials provider
  $body = @{
    csrfToken   = $csrfToken
    email       = 'admin@hermesclaw.ai'
    password    = 'hermesclaw2026'
    callbackUrl = 'http://localhost:3000'
    json        = 'true'
  }
  $loginResp = Invoke-WebRequest -Uri "$base/api/auth/callback/credentials" -Method POST -Body $body -WebSession $session -UseBasicParsing -ErrorAction Stop
  Write-Host "Login status: $($loginResp.StatusCode)"

  # Show cookies
  Write-Host "Cookies after login:"
  foreach ($c in $session.Cookies.GetCookies($base)) {
    $valPreview = if ($c.Value.Length -gt 40) { $c.Value.Substring(0,40) } else { $c.Value }
    Write-Host "  $($c.Name)=$valPreview..."
  }

  # 3) POST /api/sessions
  $sessBody = @{
    agentId     = 'agent-001'
    workspaceId = 'default'
    goal        = 'test-persistence-from-http'
  } | ConvertTo-Json
  Write-Host ""
  Write-Host "POST /api/sessions body: $sessBody"

  $sessResp = Invoke-WebRequest -Uri "$base/api/sessions" -Method POST -Body $sessBody -ContentType 'application/json' -WebSession $session -UseBasicParsing -ErrorAction Stop
  Write-Host ""
  Write-Host "Session create status: $($sessResp.StatusCode)"
  Write-Host "Session create response:"
  Write-Host $sessResp.Content
} catch {
  Write-Host "ERROR: $_"
  if ($_.Exception.Response) {
    $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    Write-Host $reader.ReadToEnd()
  }
}
