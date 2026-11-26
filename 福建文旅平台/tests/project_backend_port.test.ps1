#requires -Version 7.0
param([string]$ReportPath)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/Project-Common.ps1')

Get-Command Test-ProjectLoopbackBind, Select-ProjectBackendPort -ErrorAction Stop | Out-Null
$checks = [Collections.Generic.List[object]]::new()

function New-BoundSocket {
    $socket = [Net.Sockets.Socket]::new([Net.Sockets.AddressFamily]::InterNetwork, [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Tcp)
    try {
        $socket.ExclusiveAddressUse = $true
        $socket.Bind([Net.IPEndPoint]::new([Net.IPAddress]::Loopback, 0))
        return $socket
    } catch {
        $socket.Dispose()
        throw
    }
}

function Check-PortCase([string]$Name, [scriptblock]$Condition) {
    try {
        $checks.Add(@{ name = $Name; passed = ((& $Condition) -eq $true) })
    } catch {
        $checks.Add(@{ name = $Name; passed = $false; error = $_.Exception.Message })
    }
}

$preferredSocket = $null
$fallbackSocket = $null
try {
    $preferredSocket = New-BoundSocket
    $fallbackSocket = New-BoundSocket
    $preferred = $preferredSocket.LocalEndPoint.Port
    $fallback = $fallbackSocket.LocalEndPoint.Port

    Check-PortCase '已绑定端口尚未监听，旧检查查不到当前套接字' {
        @(Get-PortListeners $preferred | Where-Object OwningProcess -eq $PID).Count -eq 0
    }
    Check-PortCase '独占绑定检查能发现尚未监听的套接字' { !(Test-ProjectLoopbackBind -Port $preferred) }
    Check-PortCase '两个端口均无法绑定时拒绝选择' {
        try {
            $null = Select-ProjectBackendPort -PreferredPort $preferred -FallbackPort $fallback
            return $false
        } catch { return $true }
    }

    $fallbackSocket.Dispose()
    $fallbackSocket = $null
    Check-PortCase '默认端口已绑定时选定可用的备用端口' {
        (Select-ProjectBackendPort -PreferredPort $preferred -FallbackPort $fallback) -eq $fallback
    }

    $preferredSocket.Dispose()
    $preferredSocket = $null
    Check-PortCase '默认端口释放后优先使用默认端口' {
        (Select-ProjectBackendPort -PreferredPort $preferred -FallbackPort $fallback) -eq $preferred
    }
} finally {
    if ($preferredSocket) { $preferredSocket.Dispose() }
    if ($fallbackSocket) { $fallbackSocket.Dispose() }
}

$report = @{ scope = 'OS-assigned IPv4 loopback sockets with Bind but no Listen'; checks = $checks.ToArray() }
if ($ReportPath) { $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ReportPath -Encoding utf8 }
$report | ConvertTo-Json -Depth 5 -Compress
if (@($checks | Where-Object { !$_.passed }).Count) { exit 1 }
