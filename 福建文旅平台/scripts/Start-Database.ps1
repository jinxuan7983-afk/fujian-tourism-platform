param([string]$MySqlHome = 'D:/Program Files/MySQL/MySQL Server 26.7')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
$pathHash = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($projectRoot))).Substring(0,12).ToLowerInvariant()
# MySQL 的 PID、日志和用于启动的 ASCII 路径保存在本用户的独立运行目录。
$mysqlRuntime = Join-Path $env:LOCALAPPDATA "FujianTourismDev/$pathHash"
$dataRoot = Join-Path $mysqlRuntime 'mysql-data'
$runtimeFile = Join-Path $localRoot 'runtime.json'
$hadRuntimeConfig=Test-Path -LiteralPath $runtimeFile
New-Item -ItemType Directory -Force -Path $localRoot | Out-Null
New-Item -ItemType Directory -Force -Path $mysqlRuntime | Out-Null
$mysqld = Join-Path $MySqlHome 'bin/mysqld.exe'
$mysql = Join-Path $MySqlHome 'bin/mysql.exe'
if (!(Test-Path -LiteralPath $mysqld)) { throw '请通过-MySqlHome指定MySQL安装目录。' }
if (!(Test-Path -LiteralPath $runtimeFile)) {
    $config = [ordered]@{
        dbPort = 3307
        dbPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
        rootPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
        mediaSecret = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        adminUser = 'admin'
        adminPassword = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(12))
    }
    $config | ConvertTo-Json | Set-Content -LiteralPath $runtimeFile -Encoding utf8
}
$config = Get-Content -LiteralPath $runtimeFile -Raw -Encoding utf8 | ConvertFrom-Json
$wasRegistered=$hadRuntimeConfig -and !!$config.mysqlDataRoot
. (Join-Path $PSScriptRoot 'Database-Location.ps1')
$location=Resolve-ProjectDatabaseLocation -ProjectRoot $projectRoot -ConfiguredDataRoot $config.mysqlDataRoot -ConfiguredRuntime $config.mysqlRuntime
$mysqlRuntime=$location.Runtime; $dataRoot=$location.DataRoot; $launchDataRoot=$location.LaunchDataRoot
New-Item -ItemType Directory -Force -Path $mysqlRuntime | Out-Null
if ($launchDataRoot -ne $dataRoot) {
    if (!(Test-Path -LiteralPath (Join-Path $dataRoot 'mysql') -PathType Container)) { throw '项目内的数据库目录缺少系统表，请先确认迁移结果。' }
    if (!(Get-Item -LiteralPath $launchDataRoot -Force -ErrorAction SilentlyContinue)) {
        New-Item -ItemType Junction -Path $launchDataRoot -Target $dataRoot | Out-Null
    }
    Assert-DatabaseLaunchPath $location
}
$config | Add-Member -NotePropertyName mysqlDataRoot -NotePropertyValue $dataRoot -Force
$config | Add-Member -NotePropertyName mysqlRuntime -NotePropertyValue $mysqlRuntime -Force
$config | Add-Member -NotePropertyName mysqlHome -NotePropertyValue $MySqlHome -Force
$config | ConvertTo-Json | Set-Content -LiteralPath $runtimeFile -Encoding utf8
$port = [int]$config.dbPort
$listeners = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
if ($listeners) {
    $pidFile=Join-Path $mysqlRuntime 'mysql.pid'
    $listenerIds=@($listeners.OwningProcess | Select-Object -Unique)
    if ($listenerIds.Count -ne 1) { throw "数据库端口$port存在多个监听进程，请先核对。" }
    $ownedProcessId=0
    if (Test-Path -LiteralPath $pidFile) {
        [int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(),[ref]$ownedProcessId) | Out-Null
    }
    . (Join-Path $PSScriptRoot 'Database-Identity.ps1')
    Assert-ProjectDatabaseIdentity -ListenerProcessId $listenerIds[0] -Port $port -MySqlHome $MySqlHome -DataRoot $launchDataRoot -PhysicalDataRoot $dataRoot -PidFile $pidFile -DbPassword $config.dbPassword
    if ($ownedProcessId -ne $listenerIds[0]) {
        Set-Content -LiteralPath $pidFile -Value ([string]$listenerIds[0]) -Encoding ascii
        Write-Output '已核实数据库程序、独立数据目录与应用连接，更新过期的PID记录。'
    }
    Set-Content -LiteralPath $location.Marker -Value 'verified' -Encoding ascii
    Write-Output "项目数据库已监听127.0.0.1:$port；未修改系统MySQL服务。"
    exit 0
}
$didInitialize=$false
if (!(Test-Path -LiteralPath (Join-Path $dataRoot 'mysql'))) {
    if ($wasRegistered) { throw '已登记的数据目录缺少MySQL系统表，已停止以防误建空库。请先核对数据目录或备份。' }
    New-Item -ItemType Directory -Force -Path $dataRoot | Out-Null
    & $mysqld --no-defaults --initialize-insecure "--basedir=$MySqlHome" "--datadir=$launchDataRoot" *> (Join-Path $mysqlRuntime 'mysql-init.log')
    if ($LASTEXITCODE -ne 0) { throw "数据库初始化失败，请检查$mysqlRuntime/mysql-init.log。" }
    $didInitialize=$true
}
$argumentList = @('--no-defaults', "--basedir=`"$MySqlHome`"", "--datadir=`"$launchDataRoot`"", "--port=$port", '--bind-address=127.0.0.1', '--mysqlx=0', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci', "--log-error=`"$(Join-Path $mysqlRuntime 'mysql.log')`"", "--pid-file=`"$(Join-Path $mysqlRuntime 'mysql.pid')`"")
$process = Start-Process -FilePath $mysqld -ArgumentList $argumentList -WindowStyle Hidden -PassThru
$ready = $false
for ($attempt=0; $attempt -lt 40; $attempt++) {
    if ($process.HasExited) { throw "独立MySQL进程退出，请检查$mysqlRuntime/mysql.log。" }
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { $ready=$true;break }
    Start-Sleep -Milliseconds 500
}
if (!$ready) { throw "数据库启动超时，请检查$mysqlRuntime/mysql.log。" }
$initialized = $location.Marker
. (Join-Path $PSScriptRoot 'Database-Identity.ps1')
$activeListeners=@(Get-NetTCPConnection -State Listen -LocalPort $port)
if ($activeListeners.Count -ne 1) { throw '数据库监听数量异常，已保留数据和进程。' }
$databaseListenerId=$activeListeners[0].OwningProcess
function Assert-NewDatabaseProcessOwnership {
    $process.Refresh()
    if ($process.HasExited) {
        throw '数据库监听不属于本轮启动进程，已停止，未初始化账号。'
    }
    $started=Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)" -ErrorAction Stop
    $listening=Get-CimInstance Win32_Process -Filter "ProcessId=$databaseListenerId" -ErrorAction Stop
    # Windows MySQL may launch a direct child which owns the listening socket.
    if (!$started -or !$listening -or
        [Math]::Abs(($started.CreationDate.ToUniversalTime()-$process.StartTime.ToUniversalTime()).TotalSeconds) -gt 1 -or
        ($databaseListenerId -ne $process.Id -and
            ($listening.ParentProcessId -ne $process.Id -or $listening.CreationDate -lt $started.CreationDate))) {
        throw '数据库监听不属于本轮启动进程，已停止，未初始化账号。'
    }
    Assert-ProjectDatabaseProcessIdentity -ListenerProcessId $process.Id -Port $port -MySqlHome $MySqlHome -DataRoot $launchDataRoot -PidFile (Join-Path $mysqlRuntime 'mysql.pid')
    Assert-ProjectDatabaseProcessIdentity -ListenerProcessId $databaseListenerId -Port $port -MySqlHome $MySqlHome -DataRoot $launchDataRoot -PidFile (Join-Path $mysqlRuntime 'mysql.pid')
}
# 进程归属失败不能被应用账号尚未创建的分支吞掉。
Assert-NewDatabaseProcessOwnership
$connectionReady=$false
try {
    Assert-ProjectDatabaseIdentity -ListenerProcessId $databaseListenerId -Port $port -MySqlHome $MySqlHome -DataRoot $launchDataRoot -PhysicalDataRoot $dataRoot -PidFile (Join-Path $mysqlRuntime 'mysql.pid') -DbPassword $config.dbPassword
    $connectionReady=$true
} catch {
    if (!$didInitialize) { throw '已有数据库的路径或账号验证失败，数据保留；请核对.local/runtime.json，不会自动初始化空库。' }
}
if (!$connectionReady) {
    $currentListeners=@(Get-NetTCPConnection -State Listen -LocalPort $port)
    if ($currentListeners.Count -ne 1 -or $currentListeners[0].OwningProcess -ne $databaseListenerId) {
        throw '数据库监听已变化，未初始化账号。'
    }
    Assert-NewDatabaseProcessOwnership
    $sql = "CREATE DATABASE IF NOT EXISTS fujian_tourism CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER IF NOT EXISTS 'fujian_app'@'127.0.0.1' IDENTIFIED BY '$($config.dbPassword)'; GRANT ALL PRIVILEGES ON fujian_tourism.* TO 'fujian_app'@'127.0.0.1'; ALTER USER 'root'@'localhost' IDENTIFIED BY '$($config.rootPassword)';"
    $sql | & $mysql --no-defaults --no-login-paths --protocol=TCP -h 127.0.0.1 "--port=$port" -u root --default-character-set=utf8mb4
    if ($LASTEXITCODE -ne 0) { throw '项目数据库账号初始化失败。' }
    Assert-ProjectDatabaseIdentity -ListenerProcessId $databaseListenerId -Port $port -MySqlHome $MySqlHome -DataRoot $launchDataRoot -PhysicalDataRoot $dataRoot -PidFile (Join-Path $mysqlRuntime 'mysql.pid') -DbPassword $config.dbPassword
}
Set-Content -LiteralPath $initialized -Value 'verified' -Encoding ascii
Write-Output "项目数据库已启动：127.0.0.1:$port；数据目录：$dataRoot；凭证位于项目.local/runtime.json；未改动3306服务。"
