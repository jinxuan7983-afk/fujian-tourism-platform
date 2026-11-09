param([string]$Maven='D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd',[switch]$All)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$config=Get-Content -LiteralPath (Join-Path $projectRoot '.local/runtime.json') -Raw -Encoding utf8 | ConvertFrom-Json
$env:DB_URL="jdbc:mysql://127.0.0.1:$($config.dbPort)/fujian_tourism?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8"
$env:DB_USER='fujian_app';$env:DB_PASSWORD=$config.dbPassword;$env:MEDIA_SECRET=$config.mediaSecret
$env:MEDIA_DIR=Join-Path $projectRoot '.local/media'
$env:JAVA_HOME='D:/Program Files/Java/jdk-21.0.12';$env:PATH="$env:JAVA_HOME/bin;$env:PATH"
Push-Location (Join-Path $projectRoot 'backend')
try {
    if($All){ & $Maven -B '-Ddatabase.tests=true' '-Dcontract.report=../验收记录/M4_回归中的M1接口注册矩阵_20261020.json' test }
    else { & $Maven -B '-Ddatabase.tests=true' '-Dtest=M4MediaMapTest' test }
    $testExit=$LASTEXITCODE
} finally { Pop-Location }
exit $testExit
