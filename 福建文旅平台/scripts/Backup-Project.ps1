param(
    [ValidateSet('backup', 'restore', 'verify', 'watch')]
    [string]$Action = 'backup',
    [switch]$PauseBackend,
    [string]$Batch,
    [ValidateRange(1, 168)][int]$Hours = 24
)
$ErrorActionPreference = 'Stop'
if (($PSBoundParameters.ContainsKey('Batch') -and ($Action -ne 'restore' -or $Batch -cnotmatch '^[0-9]{8}T[0-9]{6}-[0-9]{6}Z-[a-f0-9]{8}$')) -or
    ($PSBoundParameters.ContainsKey('Hours') -and $Action -ne 'watch') -or ($PauseBackend -and $Action -ne 'backup')) {
    Write-Host '请核对参数。仅 restore 接受批次目录名 -Batch，仅 watch 接受校验间隔 -Hours，仅 backup 可使用 -PauseBackend。'
    exit 1
}
$manager = Join-Path $PSScriptRoot 'backup_manager.py'
$python = (Get-Command python.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (!$python) {
    Write-Host '未找到 Python，请安装 Python 3.11 或更高版本和 scripts/requirements-backup.txt 中的依赖。'
    exit 1
}
& $python -X utf8 -c 'import sys, cryptography; sys.exit(int(sys.version_info < (3, 11)))' 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host '需要 Python 3.11 或更高版本。请在项目目录执行 python -m pip install -r scripts/requirements-backup.txt。'
    exit 1
}
Write-Host '备份含业务数据和私有配置，请妥善保管，不要上传或转发。'
if ($Action -ne 'backup') {
    # These actions never pause the project or read a live database connection.
    $extra = @()
    if ($Action -eq 'watch') { $extra = @('--hours', $Hours) }
    if ($Batch) { $extra = @('--batch', $Batch) }
    & $python -X utf8 $manager $Action @extra
    exit $LASTEXITCODE
}

. (Join-Path $PSScriptRoot 'Project-Common.ps1')
. (Join-Path $PSScriptRoot 'Database-Location.ps1')
. (Join-Path $PSScriptRoot 'Database-Identity.ps1')
$projectLock = $null
$resumeBackend = $false
$startedDatabase = $false
$code = 1
$step = '已登记的项目配置、备份依赖或启动锁'
try {
    $projectLock = Open-ProjectLock
    & $python -X utf8 $manager preflight
    if ($LASTEXITCODE -ne 0) { throw 'preflight' }
    $config = Get-Content -LiteralPath (Join-Path $localRoot 'runtime.json') -Raw -Encoding utf8 | ConvertFrom-Json
    $location = Resolve-ProjectDatabaseLocation -ProjectRoot $projectRoot -ConfiguredDataRoot $config.mysqlDataRoot -ConfiguredRuntime $config.mysqlRuntime
    if ($config.dbPort -ne 3307 -or !(Test-Path -LiteralPath (Join-Path $location.DataRoot 'mysql') -PathType Container)) {
        throw 'unregistered'
    }

    $step = '8081、18081 端口与启动器进程归属'
    $script:projectState = Read-ProjectState
    $running = Test-ProjectProcess $script:projectState.backend
    foreach ($port in @(8081, 18081)) { Assert-ProjectPort 'backend' $port }
    if ($running) {
        Assert-ProjectPort 'admin' 5173
        if ($script:projectState.backend.port -notin @(8081, 18081)) { throw 'unknown backend' }
        if (!$PauseBackend) {
            $step = '未同意暂停后端，请先停止项目再备份'
            if ($env:FUJIAN_NO_PAUSE -or (Read-Host '备份需短暂停止本项目后端，完成或失败后将重新启动项目。请先结束业务操作和外部写入，输入 Y 继续') -ne 'Y') {
                throw 'not confirmed'
            }
        }
    }

    $step = '项目数据库 3307 的监听进程、连接和数据目录'
    if (!@(Get-PortListeners 3307).Count) {
        if ($running) { throw 'missing database' }
        Write-Host '正在启动已登记的项目数据库，备份后将恢复停止状态。'
        & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Start-Database.ps1') -MySqlHome $config.mysqlHome *> $null
        if ($LASTEXITCODE -ne 0) { throw 'database start' }
        $startedDatabase = $true
    }
    $listeners = @(Get-PortListeners 3307)
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'listener' }
    Assert-DatabaseLaunchPath $location
    Assert-ProjectDatabaseIdentity -ListenerProcessId $listeners[0].OwningProcess -Port 3307 -MySqlHome $config.mysqlHome -DataRoot $location.LaunchDataRoot -PhysicalDataRoot $location.DataRoot -PidFile (Join-Path $location.Runtime 'mysql.pid') -DbPassword $config.dbPassword
    if ($running) {
        $step = '暂停项目后端'
        $resumeBackend = $true
        Stop-ProjectProcess 'backend'
    }
    $step = '备份和完整性校验'
    Write-Host '正在备份数据库、媒体及同批配置，请勿关闭此窗口或写入数据库。'
    & $python -X utf8 $manager backup
    $code = $LASTEXITCODE
} catch {
    Write-Host "操作未完成，请检查 $step。" -ForegroundColor Red
} finally {
    try {
        if ($startedDatabase) {
            & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Stop-Database.ps1') *> $null
            if ($LASTEXITCODE -ne 0) { throw 'database stop' }
        }
    } catch {
        $code = 1
        Write-Host '未确认临时启动的项目数据库正常停止，请核对 3307。' -ForegroundColor Red
    } finally {
        if ($projectLock) { $projectLock.Dispose() }
    }
    if ($resumeBackend) {
        Write-Host '正在恢复项目运行状态。'
        & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Start-Project.ps1') -NoBrowser -MySqlHome $config.mysqlHome *> $null
        if ($LASTEXITCODE -ne 0) {
            $code = 1
            Write-Host '项目未能自动重新启动，请检查 .local/logs 并重新启动项目。' -ForegroundColor Red
        } else { Write-Host '项目已重新启动。' }
    }
}
exit $code
