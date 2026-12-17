#requires -Version 7.0
param([string]$ReportPath)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/Android-Debug.ps1')
. (Join-Path $PSScriptRoot 'Run-TC31Android.ps1')

$cases = [Collections.Generic.List[object]]::new()
$fakeAdb = $PSCommandPath
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$fixture = Join-Path $tempRoot ('tc31-launcher-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$local = New-Item -ItemType Directory -Path (Join-Path $fixture 'private')
$runId = '20261120T173000+0800-a1b2c3d4'
$launcherId = '1234567890abcdef1234567890abcdef'
$jarSha256 = 'a' * 64
$activeFile = Join-Path $local 'resilience-active.json'
$runDirectory = New-Item -ItemType Directory -Path (Join-Path $local ('resilience-' + $runId))
$networkFile = Join-Path $runDirectory 'network.json'
$stopFile = Join-Path $runDirectory 'STOP'
$pwsh = (Get-Process -Id $PID).Path

function Expect([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Expect-Failure([scriptblock]$Action, [string]$Pattern) {
    $caught = $null
    try { $null = & $Action } catch { $caught = $_ }
    Expect ($null -ne $caught) 'Expected a rejection'
    Expect ($caught.Exception.Message -match $Pattern) ('Unexpected failure: ' + $caught.Exception.Message)
}

function Expect-Adb([string[]]$Arguments, [string[]]$Output = @(), [int]$ExitCode = 0) {
    $script:responses.Enqueue(@{ Arguments=$Arguments; Output=$Output; ExitCode=$ExitCode })
}

function Invoke-AndroidDebugAdb {
    param([string]$Adb,[string[]]$Arguments)
    Expect ($Adb -eq $fakeAdb) 'Unexpected ADB executable'
    Expect ($script:responses.Count -gt 0) 'Unexpected extra ADB call'
    $expected = $script:responses.Dequeue()
    Expect (($Arguments -join '|') -ceq ($expected.Arguments -join '|')) 'Expected only exact queued read commands'
    [pscustomobject]@{ Output=$expected.Output; ExitCode=$expected.ExitCode }
}

function Expect-Devices([string[]]$Rows) {
    Expect-Adb @('devices','-l') (@('List of devices attached','') + $Rows)
}

function Check([string]$Name, [scriptblock]$Action) {
    $script:responses = [Collections.Generic.Queue[object]]::new()
    try {
        $null = & $Action
        Expect ($script:responses.Count -eq 0) 'Unconsumed ADB fixture statements'
        $cases.Add(@{ name=$Name; passed=$true })
    } catch {
        $cases.Add(@{ name=$Name; passed=$false; error=$_.Exception.Message })
    }
}

function Write-Receipt([int]$RunnerPid=$PID, [string]$Owner=$launcherId, [switch]$NotReady, [switch]$Finished,
                       [string]$JarSha256=$script:jarSha256, [string]$PreparedSha256=$JarSha256, [switch]$NaturalExpiryProbe) {
    @{ runId=$runId; directory=$runDirectory.FullName } | ConvertTo-Json | Set-Content -LiteralPath $activeFile
    $bandwidth = @{ runnerPid=$RunnerPid; launcherId=$Owner; phase="ANDROID_SHARED_FIXED_$runId"; mode='fixed_per_run_shared_token_bucket';
        backendPid=123; jarSha256=$JarSha256; expectedJarSha256=$script:jarSha256 }
    if ($NaturalExpiryProbe) {
        $bandwidth.phase = "ANDROID_RESPONSE_CAPPED_$runId"
        $bandwidth.mode = 'fixed_per_response_with_shared_ceiling'
    }
    $prepared = $bandwidth.Clone()
    $prepared.kind = 'androidSharedBandwidthPrepared'
    $prepared.jarSha256 = $PreparedSha256
    $receipt = @{
        runId=$runId
        jarSha256=$JarSha256
        androidBandwidth=$bandwidth
        events=@($prepared)
    }
    if (!$NotReady) { $receipt.events += @{ kind='ready' } }
    if ($Finished) { $receipt.finishedAt = '2026-11-20T17:32:00+08:00' }
    $receipt | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $networkFile
}

function Read-Receipt([string]$RecordedRunId='', [switch]$Finished) {
    Get-OwnedTC31AndroidRun -LocalRoot $local.FullName -RunnerPid $PID -LauncherId $launcherId -RunId $RecordedRunId -Finished:$Finished
}

function Start-TestProcess([string]$Command) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Command))
    Start-Process -FilePath $pwsh -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -WindowStyle Hidden -PassThru
}

$authorized = "phoneA`tdevice product:physical transport_id:21"
Check '无设备时拒绝调试' {
    Expect-Devices @()
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb } '没有检测到 Android 手机'
}
Check '指定序列号也不能跳过多设备防护' {
    Expect-Devices @($authorized, "phoneB`tdevice transport_id:22")
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb -Serial phoneA } '只允许 ADB 列表中有一台'
}
Check '拒绝非预期序列号和重新连接后的 transport_id' {
    Expect-Devices @($authorized)
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb -Serial phoneZ } '设备不符'
    Expect-Devices @($authorized)
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb -ExpectedTransportId 20 } '连接已更换'
}
Check '拒绝模拟器序列号' {
    Expect-Devices @("emulator-5554`tdevice transport_id:21")
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb } '实体 Android 手机'
}
Check '无线 ADB 没有 USB 序列号时拒绝' {
    Expect-Devices @($authorized)
    Expect-Adb @('-d','get-serialno') -ExitCode 1
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb } '唯一通过 USB'
}
Check '不同 USB 序列号时拒绝' {
    Expect-Devices @($authorized)
    Expect-Adb @('-d','get-serialno') @('phoneB')
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb } '唯一通过 USB'
}
Check '拒绝内核和启动属性报告的模拟器' {
    Expect-Devices @($authorized)
    Expect-Adb @('-d','get-serialno') @('phoneA')
    Expect-Adb @('-t','21','shell','getprop','ro.kernel.qemu') @('1')
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb } '无法排除 Android 模拟器'
    Expect-Devices @($authorized)
    Expect-Adb @('-d','get-serialno') @('phoneA')
    Expect-Adb @('-t','21','shell','getprop','ro.kernel.qemu')
    Expect-Adb @('-t','21','shell','getprop','ro.boot.qemu') @('1')
    Expect-Failure { Select-TC31PhysicalDevice -Adb $fakeAdb } '无法排除 Android 模拟器'
}
Check '唯一授权实体 USB 手机匹配预期连接' {
    Expect-Devices @($authorized)
    Expect-Adb @('-d','get-serialno') @('phoneA')
    Expect-Adb @('-t','21','shell','getprop','ro.kernel.qemu') @('')
    Expect-Adb @('-t','21','shell','getprop','ro.boot.qemu') @('0')
    $device = Select-TC31PhysicalDevice -Adb $fakeAdb -Serial phoneA -ExpectedTransportId 21
    Expect ($device.Serial -ceq 'phoneA' -and $device.TransportId -ceq '21') 'Physical USB transport required'
}
Check '启动回执必须匹配当前进程和命令专用标识' {
    Write-Receipt -RunnerPid ($PID + 1)
    Expect ($null -eq (Read-Receipt)) 'Foreign PID matched'
    Write-Receipt -Owner ('0' * 32)
    Expect ($null -eq (Read-Receipt)) 'Reused PID must not match a stale receipt'
    Write-Receipt
    $owned = Read-Receipt
    Expect ($owned.Id -ceq $runId -and $owned.Directory -eq $runDirectory.FullName) 'Expected this runner'
}
Check '分流专项与常规整轮拒绝彼此的就绪回执' {
    Write-Receipt -NaturalExpiryProbe
    Expect ($null -eq (Read-Receipt)) 'Normal mode must not accept natural-only report'
    $request = @{LocalRoot=$local.FullName; RunnerPid=$PID; LauncherId=$launcherId; NaturalExpiryProbe=$true}
    Expect ((Get-OwnedTC31AndroidRun @request).Id -ceq $runId) 'Natural-only run missing'
    Write-Receipt
    Expect ($null -eq (Get-OwnedTC31AndroidRun @request)) 'Normal full-run report accepted as natural-only'
}
Check '拒绝未就绪、已停止、损坏和目录被改写的回执' {
    Write-Receipt -NotReady
    Expect ($null -eq (Read-Receipt)) 'Before-ready window must not be accepted'
    Write-Receipt -Finished
    Expect ($null -eq (Read-Receipt)) 'Finished window must not be accepted'
    Write-Receipt
    Set-Content -LiteralPath $networkFile -Value '{'
    Expect ($null -eq (Read-Receipt)) 'Malformed report must not be accepted'
    Write-Receipt
    @{ runId=$runId; directory=$fixture } | ConvertTo-Json | Set-Content -LiteralPath $activeFile
    Expect ($null -eq (Read-Receipt)) 'Redirected active pointer must not be accepted'
    Expect ((Read-Receipt -RecordedRunId $runId).Id -ceq $runId) 'Known run id is independent of a changed active index'
}
Check '启动和收尾回执绑定同轮实际运行包及目标摘要' {
    Write-Receipt
    Assert-TC31AndroidJarReceipt -Run (Read-Receipt) -ExpectedJarSha256 $jarSha256
    Expect ($null -eq (Read-Receipt -Finished)) 'A ready report cannot be a final receipt'
    Write-Receipt -JarSha256 ('b' * 64)
    Expect-Failure { Assert-TC31AndroidJarReceipt -Run (Read-Receipt) -ExpectedJarSha256 $jarSha256 } '与验收目标 SHA-256 不符'
    Write-Receipt -Finished -PreparedSha256 ('b' * 64)
    Expect-Failure { Assert-TC31AndroidJarReceipt -Run (Read-Receipt -Finished) -ExpectedJarSha256 $jarSha256 } '与验收目标 SHA-256 不符'
    Write-Receipt -Finished
    Assert-TC31AndroidJarReceipt -Run (Read-Receipt -Finished) -ExpectedJarSha256 $jarSha256
}
Check '私有项目目录禁止越界和链接' {
    $inside = New-Item -ItemType Directory -Path (Join-Path $local 'project')
    $outside = New-Item -ItemType Directory -Path (Join-Path $fixture 'outside')
    foreach ($folder in $inside, $outside) {
        New-Item -ItemType File -Path (Join-Path $folder 'project.config.json') | Out-Null
    }
    Expect ((Get-TC31TrustedProject -LocalRoot $local.FullName -TrustedProject $inside.FullName) -eq $inside.FullName) 'Private project mismatch'
    Expect-Failure { Get-TC31TrustedProject -LocalRoot $local.FullName -TrustedProject $outside.FullName } '项目 .local'
    $junction = New-Item -ItemType Junction -Path (Join-Path $local 'junction') -Target $outside.FullName
    try {
        Expect-Failure { Get-TC31TrustedProject -LocalRoot $local.FullName -TrustedProject $junction.FullName } '重解析点'
    } finally {
        [IO.Directory]::Delete($junction.FullName)
    }
}
Check '端口探测保留当前监听者' {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try {
        $listener.ExclusiveAddressUse = $true
        $listener.Start()
        $port = $listener.LocalEndpoint.Port
        Expect-Failure { Assert-TC31LoopbackPortFree -Port $port } "端口 $port 不可用"
        Expect ($listener.LocalEndpoint.Port -eq $port) 'The current port owner was disturbed'
    } finally {
        $listener.Stop()
    }
    Assert-TC31LoopbackPortFree -Port $port
}
Check '正常停止只向已确认归属的隔离轮次写入 STOP' {
    $literalStop = $stopFile.Replace("'", "''")
    $process = Start-TestProcess "for (`$i = 0; `$i -lt 200; `$i++) { if ([IO.File]::Exists('$literalStop')) { exit 0 }; Start-Sleep -Milliseconds 50 }; exit 9"
    try {
        Write-Receipt -RunnerPid $process.Id
        Set-Content -LiteralPath $activeFile -Value '{}'
        Stop-OwnedTC31AndroidRunner -LocalRoot $local.FullName -Runner $process -LauncherId $launcherId -RunId $runId
        Expect (Test-Path -LiteralPath $stopFile) 'Expected a stop marker only in the confirmed run directory'
    } finally {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        if (Test-Path -LiteralPath $stopFile) { Remove-Item -LiteralPath $stopFile }
    }
}
Check '未就绪的启动失败只结束本轮进程且不写旧 STOP' {
    $process = Start-TestProcess 'Start-Sleep -Seconds 15'
    $other = Start-TestProcess 'Start-Sleep -Seconds 15'
    try {
        Write-Receipt -RunnerPid $other.Id
        Expect-Failure { Stop-OwnedTC31AndroidRunner -LocalRoot $local.FullName -Runner $process -LauncherId $launcherId } '未能确认正常收尾'
        Expect ($process.HasExited -and !$other.HasExited) 'Only the just-started runner may be terminated'
        Expect (!(Test-Path -LiteralPath $stopFile)) 'Wrongly wrote a stale run STOP file'
    } finally {
        foreach ($child in $process, $other) {
            if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
        }
    }
}

Check '真机驱动正常退出，保留本轮私有日志' {
    $project = New-Item -ItemType Directory -Path (Join-Path $fixture 'node runner')
    $entries = New-Item -ItemType Directory -Path (Join-Path $project 'tests')
    $script = Join-Path $entries 'tc31_android_ui.cjs'
    Set-Content -LiteralPath $script -Value "console.log('tc31 controlled run')"
    $node = (Get-Command node.exe).Source
    Invoke-OwnedTC31AndroidDriver -Node $node -ProjectRoot $project.FullName -LogDirectory $local.FullName -TimeoutMilliseconds 10000
    Expect ((Get-Content -LiteralPath (Join-Path $local 'driver.log') -Raw).Trim() -eq 'tc31 controlled run') 'Driver log missing'
    Set-Content -LiteralPath $script -Value "console.log(JSON.stringify(process.argv.slice(2)))"
    Invoke-OwnedTC31AndroidDriver -Node $node -ProjectRoot $project.FullName -LogDirectory $local.FullName -TimeoutMilliseconds 10000 -StartupProbe
    Expect ((Get-Content -LiteralPath (Join-Path $local 'driver.log') -Raw).Trim() -eq '["--startup-probe"]') 'Startup flag missing from native driver'
    Invoke-OwnedTC31AndroidDriver -Node $node -ProjectRoot $project.FullName -LogDirectory $local.FullName -TimeoutMilliseconds 10000 -NaturalExpiryProbe -ManualQr
    Expect ((Get-Content -LiteralPath (Join-Path $local 'driver.log') -Raw).Trim() -eq '["--natural-expiry-probe","--manual-qr"]') 'Natural probe arguments missing'
    Expect-Failure { Invoke-OwnedTC31AndroidDriver -StartupProbe -NaturalExpiryProbe } '须分开'
    $hostExe = (Get-Process -Id $PID).Path
    Invoke-OwnedTC31AndroidDriver -Node $node -ProjectRoot $project.FullName -LogDirectory $local.FullName -TimeoutMilliseconds 10000 -Adb $hostExe -TransportId '21'
    $arguments = Get-Content -LiteralPath (Join-Path $local 'driver.log') -Raw | ConvertFrom-Json
    Expect (($arguments -join '|') -ceq ('--adb|' + $hostExe + '|--transport-id|21')) 'Resolved executable and scoped transport must reach the driver unchanged'
    Set-Content -LiteralPath $script -Value 'process.exitCode = 7'
    Expect-Failure { Invoke-OwnedTC31AndroidDriver -Node $node -ProjectRoot $project.FullName -LogDirectory $local.FullName -TimeoutMilliseconds 10000 } '退出码 7'
}

Check '驱动不返回时仅终止本轮启动的驱动进程' {
    $project = New-Item -ItemType Directory -Path (Join-Path $fixture 'hung driver')
    $entries = New-Item -ItemType Directory -Path (Join-Path $project 'tests')
    Set-Content -LiteralPath (Join-Path $entries 'tc31_android_ui.cjs') -Value @'
require('node:fs').writeFileSync('driver.pid', String(process.pid));
setTimeout(() => {}, 30000);
'@
    $node = (Get-Command node.exe).Source
    $other = Start-TestProcess 'Start-Sleep -Seconds 15'
    try {
        Expect-Failure { Invoke-OwnedTC31AndroidDriver -Node $node -ProjectRoot $project.FullName -LogDirectory $local.FullName -TimeoutMilliseconds 3000 } '超过本轮的总等待上限'
        $ownedPid = [int](Get-Content -LiteralPath (Join-Path $project 'driver.pid'))
        Expect (!(Get-Process -Id $ownedPid -ErrorAction SilentlyContinue)) 'Owned driver remained alive'
        Expect (!$other.HasExited) 'A different process was terminated'
    } finally {
        if (!$other.HasExited) { $other.Kill(); $other.WaitForExit() }
    }
}

if ($ReportPath) { $cases | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ReportPath }
$cases | ForEach-Object {
    if ($_.passed) { Write-Host "PASS $($_.name)" }
    else { Write-Host "FAIL $($_.name) $($_.error)" -ForegroundColor Red }
}
$failed = @($cases | Where-Object { !$_.passed }).Count
Write-Host "$($cases.Count - $failed)/$($cases.Count) TC31 launcher checks passed."
$resolved = (Resolve-Path -LiteralPath $fixture).ProviderPath
$expectedParent = $tempRoot.TrimEnd('\','/')
if ((Split-Path -Parent $resolved) -eq $expectedParent -and (Split-Path -Leaf $resolved) -match '^tc31-launcher-test-[0-9a-f]{32}$') {
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
if ($failed) { exit 1 }
