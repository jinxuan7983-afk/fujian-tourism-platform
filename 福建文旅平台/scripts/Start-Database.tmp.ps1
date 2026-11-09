param([string]$MySqlHome = 'D:/Program Files/MySQL/MySQL Server 26.7')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
$pathHash = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.Text.Encoding]::UTF8.GetBytes($projectRoot))).Substring(0,12).ToLowerInvariant()
# mysqld的Windows参数解析对中文datadir不可靠，独立实例使用当前用户的ASCII路径。
$mysqlRuntime = Join-Path $env:LOCALAPPDATA "FujianTourismDev/$pathHash"
$dataRoot = Join-Path $mysqlRuntime 'mysql-data'
$runtimeFile = Join-Path $localRoot 'runtime.json'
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
if ($config.PSObject.Properties.Name -contains 'mysqlDataRoot' -and $config.mysqlDataRoot) {
    $configuredDataRoot = [IO.Path]::GetFullPath([string]$config.mysqlDataRoot)
    $allowedDataPrefix = [IO.Path]::GetFullPath($mysqlRuntime).TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
    if (!$configuredDataRoot.StartsWith($allowedDataPrefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'mysqlDataRoot必须位于本项目独立MySQL运行目录内。' }
    $dataRoot = $configuredDataRoot
}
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
    if ($ownedProcessId -ne $listenerIds[0]) {
        . (Join-Path $PSScriptRoot 'Database-Identity.ps1')
        Assert-ProjectDatabaseIdentity -ListenerProcessId $listenerIds[0] -Port $port -MySqlHome $MySqlHome -DataRoot $dataRoot -PidFile $pidFile -DbPassword $config.dbPassword
        Set-Content -LiteralPath $pidFile -Value ([string]$listenerIds[0]) -Encoding ascii
        Write-Output '已核实数据库程序、独立数据目录与应用连接，更新过期的PID记录。'
    }
    Write-Output "项目数据库已监听127.0.0.1:$port；未修改系统MySQL服务。"
    exit 0
}
if (!(Test-Path -LiteralPath (Join-Path $dataRoot 'mysql'))) {
    New-Item -ItemType Directory -Force -Path $dataRoot | Out-Null
    & $mysqld --no-defaults --initialize-insecure "--basedir=$MySqlHome" "--datadir=$dataRoot" *> (Join-Path $mysqlRuntime 'mysql-init.log')
    if ($LASTEXITCODE -ne 0) { throw "数据库初始化失败，请检查$mysqlRuntime/mysql-init.log。" }
}
$argumentList = @('--no-defaults', "--basedir=`"$MySqlHome`"", "--datadir=`"$dataRoot`"", "--port=$port", '--bind-address=127.0.0.1', '--mysqlx=0', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci', "--log-error=`"$(Join-Path $mysqlRuntime 'mysql.log')`"", "--pid-file=`"$(Join-Path $mysqlRuntime 'mysql.pid')`"")
$process = Start-Process -FilePath $mysqld -ArgumentList $argumentList -WindowStyle Hidden -PassThru
$ready = $false
for ($attempt=0; $attempt -lt 40; $attempt++) {
    if ($process.HasExited) { throw "独立MySQL进程退出，请检查$mysqlRuntime/mysql.log。" }
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { $ready=$true;break }
    Start-Sleep -Milliseconds 500
}
if (!$ready) { throw "数据库启动超时，请检查$mysqlRuntime/mysql.log。" }
$initialized = Join-Path $mysqlRuntime 'database-ready'
if (!(Test-Path -LiteralPath $initialized)) {
    $sql = "CREATE DATABASE IF NOT EXISTS fujian_tourism CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER IF NOT EXISTS 'fujian_app'@'127.0.0.1' IDENTIFIED BY '$($config.dbPassword)'; GRANT ALL PRIVILEGES ON fujian_tourism.* TO 'fujian_app'@'127.0.0.1'; ALTER USER 'root'@'localhost' IDENTIFIED BY '$($config.rootPassword)';"
    $sql | & $mysql --no-defaults --protocol=TCP -h 127.0.0.1 "--port=$port" -u root --default-character-set=utf8mb4
    if ($LASTEXITCODE -ne 0) { throw '项目数据库账号初始化失败。' }
    Set-Content -LiteralPath $initialized -Value 'initialized' -Encoding utf8
}
Write-Output "项目数据库已启动：127.0.0.1:$port；数据目录：$dataRoot；凭证位于项目.local/runtime.json；未改动3306服务。"

