param([string]$Maven = 'D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd', [switch]$SkipBuild)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$config=Get-Content -LiteralPath (Join-Path $projectRoot '.local/runtime.json') -Raw -Encoding utf8 | ConvertFrom-Json
$env:DB_URL="jdbc:mysql://127.0.0.1:$($config.dbPort)/fujian_tourism?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8"
$env:DB_USER='fujian_app';$env:DB_PASSWORD=$config.dbPassword
$env:MEDIA_SECRET=$config.mediaSecret;$env:BOOTSTRAP_PASSWORD=$config.adminPassword;$env:BOOTSTRAP_ADMIN=$config.adminUser
$env:MEDIA_DIR=Join-Path $projectRoot '.local/media'
. (Join-Path $PSScriptRoot 'Load-WechatConfig.ps1')
. (Join-Path $PSScriptRoot 'Load-OrderConfig.ps1')
Push-Location (Join-Path $projectRoot 'backend')
try {
    if (!$SkipBuild) { & $Maven -B verify;if ($LASTEXITCODE -ne 0) { throw '后端构建失败。' } }
    java -jar target/tourism-0.1.0.jar
    if ($LASTEXITCODE -ne 0) { throw '后端启动或运行失败，请检查控制台日志。' }
} finally { Pop-Location }
