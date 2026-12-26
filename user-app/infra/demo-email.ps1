$ErrorActionPreference = 'Stop'
$demoRoot = Split-Path $PSScriptRoot -Parent
$configPath = Join-Path $demoRoot '.local/demo/config.json'
if (-not (Test-Path -LiteralPath $configPath)) { throw 'Run npm run demo:prepare first.' }
$demoConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$gmailAddress = Read-Host 'Gmail address'
if ($gmailAddress -notmatch '^[^\s@]+@[^\s@]+\.[^\s@]+$') { throw 'Enter a valid Gmail address.' }
$gmailSecret = Read-Host 'Gmail app password (masked)' -AsSecureString
$secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($gmailSecret)
try {
    $appPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer).Replace(' ', '')
    if ($appPassword.Length -ne 16) { throw 'Gmail app passwords contain 16 characters.' }
    $demoConfig | Add-Member -NotePropertyName smtp -NotePropertyValue @{ username = $gmailAddress; password = $appPassword } -Force
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($configPath, ($demoConfig | ConvertTo-Json -Depth 8), $utf8)
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
    $appPassword = $null
    $gmailSecret.Dispose()
}
& node (Join-Path $PSScriptRoot 'demo.mjs') check-email
if ($LASTEXITCODE -ne 0) { throw 'Gmail verification failed. Re-run this command with a valid Gmail app password.' }
