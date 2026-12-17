#requires -Version 7.0
param(
    [switch]$CheckDevice,
    [switch]$StartupProbe,
    [switch]$NaturalExpiryProbe,
    [switch]$ManualQr,
    [string]$TrustedProject,
    [string]$AndroidSerial = '',
    [string]$Adb = 'D:/Program Files/微信web开发者工具/resources/app.asar.unpacked/bin/adb-win/adb.exe',
    [string]$CliRoot = 'D:/Program Files/微信web开发者工具',
    [ValidateRange(1024,65535)][int]$IdePort = 27669,
    [switch]$AutoPortCompat,
    [string]$Python = '',
    [string]$Node = '',
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$ExpectedJarSha256
)

function Select-TC31PhysicalDevice {
    param([string]$Adb, [string]$Serial = '', [string]$ExpectedTransportId = '')
    # DevTools remote control does not accept an ADB serial. Require a single
    # eligible transport even when the caller supplies the expected serial.
    try {
        $device = Select-AndroidDebugDevice -Adb $Adb -TrackOwnership
    } catch {
        if ($_.Exception.Message -like '检测到多台 Android 设备*') {
            throw 'TC31 真机调试只允许 ADB 列表中有一台手机，请先断开其他设备或模拟器。'
        }
        if ($_.Exception.Message -like '没有检测到 Android 手机*') {
            throw '没有检测到 Android 手机。请用 USB 数据线连接，开启 USB 调试并在手机上授权。'
        }
        throw
    }
    if ($Serial -and $device.Serial -cne $Serial) { throw '当前手机与 -AndroidSerial 指定的设备不符。' }
    if ($ExpectedTransportId -and $device.TransportId -cne $ExpectedTransportId) {
        throw '原 ADB 连接已更换，请重新启动本轮验收。'
    }
    if ($device.Serial -clike 'emulator-*') { throw 'TC31 需要通过 USB 连接的实体 Android 手机。' }
    $usb = Invoke-AndroidDebugAdb -Adb $Adb -Arguments @('-d','get-serialno')
    if ($usb.ExitCode -ne 0 -or ($usb.Output -join "`n").Trim() -cne $device.Serial) {
        throw '无法确认本轮设备是唯一通过 USB 连接的 Android 手机。'
    }
    foreach ($property in 'ro.kernel.qemu', 'ro.boot.qemu') {
        $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments @('-t',$device.TransportId,'shell','getprop',$property)
        if ($result.ExitCode -ne 0 -or ($result.Output -join "`n").Trim() -notin '', '0', 'false') {
            throw '无法排除 Android 模拟器，请连接实体手机。'
        }
    }
    return $device
}

function Test-TC31NoReparsePoint {
    param([string]$Path)
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    return ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0
}

function Get-TC31TrustedProject {
    param([string]$LocalRoot, [string]$TrustedProject)
    if (!$TrustedProject) {
        throw '需要通过 -TrustedProject 指定已在开发者工具中信任的项目私有副本。'
    }
    $item = Get-Item -LiteralPath $TrustedProject -ErrorAction Stop
    $directory = $item.FullName
    $root = [IO.Path]::GetFullPath($LocalRoot).TrimEnd('\','/')
    $config = Join-Path $directory 'project.config.json'
    if (!$item.PSIsContainer -or !$directory.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -or
        !(Test-Path -LiteralPath $config -PathType Leaf) -or !(Test-TC31NoReparsePoint -Path $config)) {
        throw '-TrustedProject 必须是项目 .local 下已有的小程序私有副本。'
    }
    for ($current = $directory.TrimEnd('\','/'); $current.Length -ge $root.Length; $current = Split-Path -Parent $current) {
        if (!(Test-TC31NoReparsePoint -Path $current)) { throw 'TC31 项目私有路径不能是链接或重解析点。' }
    }
    return $directory
}

function Get-OwnedTC31AndroidRun {
    param([string]$LocalRoot, [int]$RunnerPid, [string]$LauncherId, [string]$RunId = '', [switch]$Finished,
        [switch]$NaturalExpiryProbe)
    try {
        if ($LauncherId -cnotmatch '^[0-9a-f]{32}$' -or !(Test-TC31NoReparsePoint -Path $LocalRoot)) { return }
        $active = $null
        if (!$RunId) {
            $activeFile = Join-Path $LocalRoot 'resilience-active.json'
            if (!(Test-TC31NoReparsePoint -Path $activeFile)) { return }
            $active = Get-Content -Raw -LiteralPath $activeFile -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
            $RunId = $active.runId
        }
        if ($RunId -cnotmatch '^\d{8}T\d{6}\+0800-[a-z0-9]{8}$') { return }
        $directory = Join-Path $LocalRoot ('resilience-' + $RunId)
        if ($active -and [IO.Path]::GetFullPath($active.directory) -ne [IO.Path]::GetFullPath($directory)) { return }
        $networkFile = Join-Path $directory 'network.json'
        if (!(Test-TC31NoReparsePoint -Path $directory) -or !(Test-TC31NoReparsePoint -Path $networkFile)) { return }
        $network = Get-Content -Raw -LiteralPath $networkFile -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
        $phase = if ($NaturalExpiryProbe) { 'ANDROID_RESPONSE_CAPPED_' } else { 'ANDROID_SHARED_FIXED_' }
        $mode = if ($NaturalExpiryProbe) { 'fixed_per_response_with_shared_ceiling' } else { 'fixed_per_run_shared_token_bucket' }
        if ($network.runId -cne $RunId -or [bool]$network.finishedAt -ne [bool]$Finished -or
            $network.androidBandwidth.runnerPid -ne $RunnerPid -or
            $network.androidBandwidth.launcherId -cne $LauncherId -or
            $network.androidBandwidth.phase -cne ($phase + $RunId) -or
            $network.androidBandwidth.mode -cne $mode -or
            !($network.events | Where-Object kind -eq 'ready' | Select-Object -First 1)) { return }
        [pscustomobject]@{ Id = $RunId; Directory = $directory; Network = $network }
    } catch {
        # The runner publishes these files atomically. A transient or malformed read is not readiness.
        return
    }
}

function Assert-TC31AndroidJarReceipt {
    param([pscustomobject]$Run, [string]$ExpectedJarSha256)
    if (!$Run) { throw '未找到本轮隔离代理的运行包回执。' }
    $bandwidth = $Run.Network.androidBandwidth
    $prepared = @($Run.Network.events | Where-Object kind -ceq 'androidSharedBandwidthPrepared')
    if ($Run.Network.jarSha256 -cne $ExpectedJarSha256 -or
        $bandwidth.jarSha256 -cne $ExpectedJarSha256 -or $bandwidth.expectedJarSha256 -cne $ExpectedJarSha256 -or
        $bandwidth.backendPid -le 0 -or $prepared.Count -ne 1 -or
        $prepared[0].jarSha256 -cne $ExpectedJarSha256 -or $prepared[0].expectedJarSha256 -cne $ExpectedJarSha256 -or
        $prepared[0].backendPid -ne $bandwidth.backendPid -or $prepared[0].phase -cne $bandwidth.phase -or
        $prepared[0].launcherId -cne $bandwidth.launcherId -or $prepared[0].runnerPid -ne $bandwidth.runnerPid) {
        throw '本轮隔离代理的运行包回执与验收目标 SHA-256 不符。'
    }
}

function Assert-TC31LoopbackPortFree {
    param([int]$Port)
    $test = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try { $test.ExclusiveAddressUse = $true; $test.Start() }
    catch { throw "端口 $Port 不可用，请先结束占用它的测试或开发者工具会话。" }
    finally { $test.Stop() }
}

function Wait-TC31AndroidProxy {
    param([string]$LocalRoot, [Diagnostics.Process]$Runner, [string]$LauncherId, [string]$ExpectedJarSha256,
        [switch]$NaturalExpiryProbe)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $healthError = ''
    while ($clock.Elapsed.TotalSeconds -lt 180) {
        if ($Runner.HasExited) { throw "隔离服务在启动时退出，退出码 $($Runner.ExitCode)。" }
        $run = Get-OwnedTC31AndroidRun -LocalRoot $LocalRoot -RunnerPid $Runner.Id -LauncherId $LauncherId -NaturalExpiryProbe:$NaturalExpiryProbe
        if ($run) {
            $listeners = @(Get-NetTCPConnection -LocalPort 18098 -State Listen -ErrorAction SilentlyContinue)
            if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or $listeners[0].OwningProcess -ne $Runner.Id) {
                throw '18098 已有监听，但归属或绑定地址与本轮隔离代理不符。'
            }
            try {
                $health = Invoke-RestMethod -Uri 'http://127.0.0.1:18098/actuator/health' -NoProxy -MaximumRedirection 0 -TimeoutSec 5
            } catch {
                $healthError = $_.Exception.Message
                Start-Sleep -Milliseconds 400
                continue
            }
            if ($health.status -ne 'UP') { throw '隔离代理的后端健康检查未通过。' }
            Assert-TC31AndroidJarReceipt -Run $run -ExpectedJarSha256 $ExpectedJarSha256
            return $run
        }
        Start-Sleep -Milliseconds 400
    }
    throw "等待本轮隔离代理就绪超时。$healthError"
}

function Stop-OwnedTC31AndroidRunner {
    param([string]$LocalRoot, [Diagnostics.Process]$Runner, [string]$LauncherId, [string]$RunId,
        [switch]$NaturalExpiryProbe)
    if ($Runner.HasExited) {
        throw "独立运行器提前退出，退出码 $($Runner.ExitCode)。"
    }
    $stopError = ''
    try {
        $run = Get-OwnedTC31AndroidRun -LocalRoot $LocalRoot -RunnerPid $Runner.Id -LauncherId $LauncherId -RunId $RunId -NaturalExpiryProbe:$NaturalExpiryProbe
        if ($run) {
            $stop = Join-Path $run.Directory 'STOP'
            if (!(Test-Path -LiteralPath $stop)) { [IO.File]::Open($stop, [IO.FileMode]::CreateNew).Dispose() }
            if ($Runner.WaitForExit(180000)) {
                if ($Runner.ExitCode -ne 0) { throw "隔离服务收尾失败，退出码 $($Runner.ExitCode)。" }
                return
            }
        }
    } catch {
        $stopError = $_.Exception.Message
    }
    # The runner installs its own kill-on-close Job before creating children.
    # Terminate the process handle we started even when no ready run exists.
    if (!$Runner.HasExited) {
        $Runner.Kill()
        if (!$Runner.WaitForExit(10000)) { throw '未能确认本轮隔离进程已退出。' }
    }
    throw "本轮隔离进程已结束，未能确认正常收尾。$stopError"
}

function Invoke-OwnedTC31AndroidDriver {
    param([string]$Node, [string]$ProjectRoot, [string]$LogDirectory, [switch]$StartupProbe,
        [switch]$NaturalExpiryProbe, [switch]$ManualQr,
        [string]$Adb, [string]$TransportId,
        [ValidateRange(1, 1800000)][int]$TimeoutMilliseconds = 1800000)

    $driverArguments = @('tests/tc31_android_ui.cjs')
    if ($StartupProbe -and $NaturalExpiryProbe) { throw '起播对照和自然到期专项须分开执行。' }
    if ($StartupProbe) { $driverArguments += '--startup-probe' }
    if ($NaturalExpiryProbe) { $driverArguments += '--natural-expiry-probe' }
    if ($ManualQr) { $driverArguments += '--manual-qr' }
    if ($Adb -and $TransportId -match '^[1-9][0-9]*$') {
        $adbPath = (Get-Command $Adb -CommandType Application -ErrorAction Stop).Source
        $driverArguments += @('--adb', ('"{0}"' -f $adbPath), '--transport-id', $TransportId)
    }
    $driver = Start-Process -FilePath $Node -ArgumentList $driverArguments -WorkingDirectory $ProjectRoot `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $LogDirectory 'driver.log') `
        -RedirectStandardError (Join-Path $LogDirectory 'driver.err.log')
    try {
        if (!$driver.WaitForExit($TimeoutMilliseconds)) {
            throw 'TC31 真机驱动超过本轮的总等待上限，请查看私有驱动日志。'
        }
        if ($driver.ExitCode -ne 0) {
            throw "TC31 真机驱动退出码 $($driver.ExitCode)，请查看本轮验收记录与私有驱动日志。"
        }
    } finally {
        try {
            if (!$driver.HasExited) {
                try { $driver.Kill() } catch { if (!$driver.HasExited) { throw } }
                if (!$driver.WaitForExit(10000)) { throw '未能确认本轮真机驱动进程已退出。' }
            }
        } finally {
            $driver.Dispose()
        }
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
. (Join-Path $projectRoot 'scripts/Android-Debug.ps1')
$runner = $null
$run = $null
$connection = $null
$jarStream = $null
$exitCode = 0
try {
    if ($StartupProbe -and $NaturalExpiryProbe) { throw '起播对照和自然到期专项须分开执行。' }
    $device = Select-TC31PhysicalDevice -Adb $Adb -Serial $AndroidSerial
    if ($CheckDevice) {
        Write-Host '已找到授权的 Android 设备，等待启动 TC31 隔离环境。'
        exit 0
    }
    $TrustedProject = Get-TC31TrustedProject -LocalRoot $localRoot -TrustedProject $TrustedProject
    if (!$Python) {
        $bundledPython = Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'
        $Python = if (Test-Path -LiteralPath $bundledPython -PathType Leaf) { $bundledPython } else { (Get-Command python.exe).Source }
    }
    if (!$Node) { $Node = (Get-Command node.exe).Source }
    if (!(Test-Path -LiteralPath $Python -PathType Leaf) -or !(Test-Path -LiteralPath $Node -PathType Leaf)) {
        throw '未找到 Python 或 Node.js。'
    }
    if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules/miniprogram-automator/package.json') -PathType Leaf)) {
        throw '缺少 miniprogram-automator，请先在 tests 目录按锁文件安装依赖。'
    }
    if (!(Test-Path -LiteralPath (Join-Path $CliRoot '微信开发者工具.exe') -PathType Leaf)) {
        throw '未找到微信开发者工具，请核对 -CliRoot。'
    }
    $main = Invoke-RestMethod -Uri 'http://127.0.0.1:8081/actuator/health' -NoProxy -MaximumRedirection 0 -TimeoutSec 5
    if ($main.status -ne 'UP') { throw '主项目需要保持运行，供独立测试核对数据库和配置摘要。' }
    foreach ($port in 18095, 15179, 18097, 18098, 19449) { Assert-TC31LoopbackPortFree -Port $port }

    # Keep the bytes behind the Demo status hash fixed while Java uses this JAR.
    $jarPath = Join-Path $projectRoot 'backend/target/tourism-0.1.0.jar'
    $jarStream = [IO.File]::Open($jarPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $localJarSha256 = (Get-FileHash -Algorithm SHA256 -InputStream $jarStream).Hash.ToLowerInvariant()
    $ExpectedJarSha256 = if ($ExpectedJarSha256) { $ExpectedJarSha256.ToLowerInvariant() } else { $localJarSha256 }
    if ($localJarSha256 -cne $ExpectedJarSha256) { throw '本机运行包与验收目标 SHA-256 不符。' }

    $launcherId = [guid]::NewGuid().ToString('N')
    $logDirectory = Join-Path $localRoot ('tc31-android-' + $launcherId)
    New-Item -Path $logDirectory -ItemType Directory | Out-Null
    Write-Host "启动 TC31 隔离环境，运行日志位于 $logDirectory"
    $runtimeArguments = @('-X','utf8','tests/tc31_android_runtime.py','--launcher-id',$launcherId,
        '--expected-jar-sha256',$ExpectedJarSha256)
    if ($NaturalExpiryProbe) { $runtimeArguments += '--natural-expiry-probe' }
    $runner = Start-Process -FilePath $Python -ArgumentList $runtimeArguments -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDirectory 'runtime.log') -RedirectStandardError (Join-Path $logDirectory 'runtime.err.log')
    $run = Wait-TC31AndroidProxy -LocalRoot $localRoot -Runner $runner -LauncherId $launcherId -ExpectedJarSha256 $ExpectedJarSha256 -NaturalExpiryProbe:$NaturalExpiryProbe

    $prepare = @('-X','utf8',(Join-Path $PSScriptRoot 'tc31_prepare_gui.py'),'--run-id',$run.Id,'--trusted-project',$TrustedProject,'--cli-root',$CliRoot,'--ide-port',"$IdePort")
    if ($AutoPortCompat) { $prepare += '--auto-port-compat' }
    & $Python @prepare
    if ($LASTEXITCODE -ne 0) { throw '微信开发者工具未准备好，详情见本轮私有日志。' }

    $sameDevice = @{ Adb=$Adb; Serial=$device.Serial; ExpectedTransportId=$device.TransportId }
    $null = Select-TC31PhysicalDevice @sameDevice
    $connection = Connect-AndroidDebugBackend @sameDevice -Port 18098 -TrackOwnership
    $null = Select-TC31PhysicalDevice @sameDevice
    Write-Host '请保持 USB 连接，并在手机上进入微信开发者工具的真机调试会话。'
    Invoke-OwnedTC31AndroidDriver -Node $Node -ProjectRoot $projectRoot -LogDirectory $logDirectory -StartupProbe:$StartupProbe -Adb $Adb -TransportId $device.TransportId `
        -NaturalExpiryProbe:$NaturalExpiryProbe -ManualQr:$ManualQr
    $null = Select-TC31PhysicalDevice @sameDevice
} catch {
    Write-Host "TC31 启动或验收失败。$($_.Exception.Message)" -ForegroundColor Red
    $exitCode = 1
} finally {
    try {
        if ($connection) { Disconnect-AndroidDebugBackend -Adb $Adb -Connection $connection | Out-Null }
    } catch {
        Write-Warning "无法确认本轮手机转发的清理结果。$($_.Exception.Message)"
        $exitCode = 1
    }
    try {
        if ($runner) {
            Stop-OwnedTC31AndroidRunner -LocalRoot $localRoot -Runner $runner -LauncherId $launcherId -RunId $run.Id -NaturalExpiryProbe:$NaturalExpiryProbe
            if ($run) {
                $finished = Get-OwnedTC31AndroidRun -LocalRoot $localRoot -RunnerPid $runner.Id -LauncherId $launcherId -RunId $run.Id -Finished -NaturalExpiryProbe:$NaturalExpiryProbe
                Assert-TC31AndroidJarReceipt -Run $finished -ExpectedJarSha256 $ExpectedJarSha256
            }
        }
    } catch {
        Write-Warning $_.Exception.Message
        $exitCode = 1
    } finally {
        if ($jarStream) { $jarStream.Dispose() }
    }
}
exit $exitCode
