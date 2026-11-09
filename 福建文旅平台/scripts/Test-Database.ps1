param([string]$Maven='D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd',[string]$Tests='DatabaseTransactionTest,MediaCleanupTest,WechatUserTest,AdminUserTest,ContentTest,BehaviorTest,UserMediaCleanupTest,MediaScheduleTest,M1ContractTest')
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$config=Get-Content -LiteralPath (Join-Path $projectRoot '.local/runtime.json') -Raw -Encoding utf8 | ConvertFrom-Json
if (!(Get-NetTCPConnection -State Listen -LocalPort ([int]$config.dbPort) -ErrorAction SilentlyContinue)) { throw '请先运行Start-Database.ps1启动项目数据库，再执行数据库测试。' }
if (!(Test-Path -LiteralPath $Maven)) { throw '请通过-Maven指定mvn.cmd路径。' }
$savedEnvironment=@{}
foreach ($name in @('DB_URL','DB_USER','DB_PASSWORD','MEDIA_SECRET','MEDIA_DIR')) { $savedEnvironment[$name]=[Environment]::GetEnvironmentVariable($name,'Process') }
try {
    $env:DB_URL="jdbc:mysql://127.0.0.1:$($config.dbPort)/fujian_tourism?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8"
    $env:DB_USER='fujian_app';$env:DB_PASSWORD=$config.dbPassword
    $env:MEDIA_SECRET=$config.mediaSecret;$env:MEDIA_DIR=Join-Path $projectRoot '.local/media'
    & $Maven -B -f (Join-Path $projectRoot 'backend/pom.xml') '-Ddatabase.tests=true' "-Dtest=$Tests" test
    if ($LASTEXITCODE -ne 0) { throw '数据库测试未通过，请查看backend/target/surefire-reports。' }
} finally {
    foreach ($entry in $savedEnvironment.GetEnumerator()) { [Environment]::SetEnvironmentVariable($entry.Key,$entry.Value,'Process') }
}
