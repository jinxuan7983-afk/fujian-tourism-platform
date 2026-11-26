$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$config=Get-Content -LiteralPath (Join-Path $projectRoot '.local/runtime.json') -Raw -Encoding utf8 | ConvertFrom-Json
if (!$config.mysqlRuntime -or !$config.mysqlHome) { throw '请先运行Start-Database.ps1登记项目数据库路径。' }
$pidFile=Join-Path $config.mysqlRuntime 'mysql.pid'
if (!(Test-Path -LiteralPath $pidFile)) { Write-Output '项目数据库当前未运行。';exit 0 }
$ownedProcessId=[int](Get-Content -LiteralPath $pidFile -Raw).Trim()
$listeners=Get-NetTCPConnection -State Listen -LocalPort ([int]$config.dbPort) -ErrorAction SilentlyContinue
if (!$listeners -or $listeners.OwningProcess -notcontains $ownedProcessId) { throw '未找到与项目PID匹配的监听进程，未执行停止。' }
. (Join-Path $PSScriptRoot 'Database-Location.ps1')
$location=Resolve-ProjectDatabaseLocation -ProjectRoot $projectRoot -ConfiguredDataRoot $config.mysqlDataRoot -ConfiguredRuntime $config.mysqlRuntime
Assert-DatabaseLaunchPath $location
. (Join-Path $PSScriptRoot 'Database-Identity.ps1')
Assert-ProjectDatabaseIdentity -ListenerProcessId $ownedProcessId -Port ([int]$config.dbPort) -MySqlHome $config.mysqlHome -DataRoot $location.LaunchDataRoot -PhysicalDataRoot $location.DataRoot -PidFile $pidFile -DbPassword $config.dbPassword
$previousPassword=$env:MYSQL_PWD
try {
    $env:MYSQL_PWD=$config.rootPassword
    & (Join-Path $config.mysqlHome 'bin/mysqladmin.exe') --no-defaults --no-login-paths --protocol=TCP -h 127.0.0.1 "--port=$($config.dbPort)" -u root shutdown
    if ($LASTEXITCODE -ne 0) { throw '项目数据库停止失败。' }
} finally { $env:MYSQL_PWD=$previousPassword }
for ($attempt=0; $attempt -lt 50; $attempt++) {
    $remaining=@(Get-NetTCPConnection -State Listen -LocalPort ([int]$config.dbPort) -ErrorAction SilentlyContinue | Where-Object OwningProcess -EQ $ownedProcessId)
    if (!$remaining.Count) { break }
    Start-Sleep -Milliseconds 100
}
if ($remaining.Count) { throw '数据库关闭尚未确认，已保留进程记录，请检查日志。' }
Write-Output '项目独立数据库已正常停止，数据与凭证保留；未操作系统3306服务。'
