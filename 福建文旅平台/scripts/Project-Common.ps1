# 只通过本项目记录的PID和启动时间识别进程，避免误操作端口上的其他程序。
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
$statePath = Join-Path $localRoot 'project-processes.json'
$pwshPath = Join-Path $PSHOME 'pwsh.exe'
New-Item -ItemType Directory -Force -Path $localRoot | Out-Null

function Open-ProjectLock {
    try { return [IO.File]::Open((Join-Path $localRoot 'project-launch.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
    catch { throw '另一个启动或停止操作正在执行，请等待其结束后重试。' }
}
function Read-ProjectState {
    if (Test-Path -LiteralPath $statePath) { return Get-Content -LiteralPath $statePath -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable }
    return @{}
}
function Save-ProjectState { $script:projectState | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding utf8 }
function Get-PortListeners([int]$Port) {
    @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
}
function Test-ProjectLoopbackBind([int]$Port) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try {
        $listener.ExclusiveAddressUse = $true
        $listener.Start()
        return $true
    } catch [Net.Sockets.SocketException] {
        if ($_.Exception.SocketErrorCode -in @('AccessDenied', 'AddressAlreadyInUse')) { return $false }
        throw
    } finally {
        $listener.Stop()
    }
}
function Select-ProjectBackendPort([int]$PreferredPort=8081, [int]$FallbackPort=18081) {
    if (Test-ProjectLoopbackBind $PreferredPort) { return $PreferredPort }
    if (Test-ProjectLoopbackBind $FallbackPort) { return $FallbackPort }
    throw "后端端口 $PreferredPort 和 $FallbackPort 均无法绑定。请释放其中一个端口后重试。"
}
function Test-ProjectProcess($Record) {
    if (!$Record) { return $false }
    try {
        $process = Get-Process -Id ([int]$Record.processId) -ErrorAction SilentlyContinue
        if (!$process) { return $false }
        # Reused/protected PIDs can exist but expose no readable StartTime.
        $started = $process.StartTime
        if ($null -eq $started) { return $false }
        # PowerShell较新版本会把JSON的ISO日期自动转成DateTime，统一后再比较。
        $savedTime = if ($Record.startedAt -is [DateTime]) { $Record.startedAt.ToUniversalTime().ToString('O') } else { [string]$Record.startedAt }
        return $started.ToUniversalTime().ToString('O') -eq $savedTime
    } catch { return $false }
}
function Register-ProjectProcess([string]$Name, $Process, [int]$Port, [int]$UpstreamPort) {
    $Process.Refresh()
    $record = @{ processId=$Process.Id; startedAt=$Process.StartTime.ToUniversalTime().ToString('O'); port=$Port }
    if ($UpstreamPort) { $record.upstreamPort = $UpstreamPort }
    $script:projectState[$Name] = $record
    Save-ProjectState
}
function Assert-ProjectPort([string]$Name, [int]$Port) {
    $listeners = @(Get-PortListeners $Port)
    if (!$listeners.Count) { return }
    $record = $script:projectState[$Name]
    if (!(Test-ProjectProcess $record) -or @($listeners | Where-Object OwningProcess -NE ([int]$record.processId)).Count) {
        throw "端口${Port}已被未登记为本项目的进程占用。请先核对并关闭原程序，启动器不会结束该进程。"
    }
}
function Stop-ProjectProcess([string]$Name) {
    $record = $script:projectState[$Name]
    if (Test-ProjectProcess $record) {
        Stop-Process -Id ([int]$record.processId)
        $process = Get-Process -Id ([int]$record.processId) -ErrorAction SilentlyContinue
        if ($process) { $process.WaitForExit(10000) | Out-Null }
    }
    $script:projectState.Remove($Name) | Out-Null
    Save-ProjectState
}
function Wait-ProjectService([string]$Name, [string]$Url, [int]$TimeoutSeconds, [switch]$Backend) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (!(Test-ProjectProcess $script:projectState[$Name])) { throw "$Name 服务进程已退出，请查看.local/logs中的对应日志。" }
        try {
            if ($Backend) {
                $health = Invoke-RestMethod -Uri $Url -TimeoutSec 2 -NoProxy
                if ($health.status -eq 'UP') { return }
            } else {
                $response = Invoke-WebRequest -Uri $Url -TimeoutSec 2 -NoProxy
                if ($response.StatusCode -eq 200) { return }
            }
        } catch { }
        Start-Sleep -Milliseconds 500
    }
    throw "$Name 服务就绪检查超时，请查看.local/logs中的对应日志。"
}
