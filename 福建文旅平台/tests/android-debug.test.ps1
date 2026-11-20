param([Parameter(Mandatory)][string]$ReportPath)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$source=Join-Path $projectRoot 'scripts/Android-Debug.ps1'
. $source
$fakeAdb=$PSCommandPath
$checks=[Collections.Generic.List[object]]::new()

# Replace only the native ADB boundary. No device, server, process or mapping is touched.
function Reset-AdbFixture {
    $script:responses=[Collections.Generic.Queue[object]]::new()
    $script:calls=[Collections.Generic.List[object]]::new()
}
function Add-AdbResponse {
    param([string[]]$Arguments,[string[]]$Output=@(),[int]$ExitCode=0)
    $script:responses.Enqueue([pscustomobject]@{Arguments=$Arguments;Output=$Output;ExitCode=$ExitCode})
}
function Invoke-AndroidDebugAdb {
    param([string]$Adb,[string[]]$Arguments)
    $script:calls.Add([pscustomobject]@{Adb=$Adb;Arguments=$Arguments})
    if (!$script:responses.Count) { throw 'Fixture received an unexpected ADB call' }
    $response=$script:responses.Dequeue()
    if (($response.Arguments | ConvertTo-Json -Compress) -cne ($Arguments | ConvertTo-Json -Compress)) {
        throw 'Fixture received unexpected ADB arguments'
    }
    [pscustomobject]@{Output=$response.Output;ExitCode=$response.ExitCode}
}
function Assert-True([bool]$Condition,[string]$Message) { if (!$Condition) { throw $Message } }
function Assert-NoBind {
    Assert-True (@($script:calls | Where-Object { $_.Arguments -contains '--no-rebind' }).Count -eq 0) 'Rejected preflight must not create a mapping'
}
function Assert-Failure([scriptblock]$Action,[string]$Pattern) {
    $caught=$null
    try { $null=& $Action } catch { $caught=$_ }
    Assert-True ($null -ne $caught) 'Expected connection rejection'
    Assert-True ($caught.Exception.Message -match $Pattern) ('Unexpected error: '+$caught.Exception.Message)
}
function Add-Devices([string[]]$Rows,[int]$ExitCode=0) {
    Add-AdbResponse -Arguments @('devices') -Output (@('List of devices attached','')+$Rows) -ExitCode $ExitCode
}
function Add-List([string[]]$Rows=@(),[string]$Serial='phoneA',[int]$Port=8081,[int]$ExitCode=0) {
    Add-AdbResponse -Arguments @('-s',$Serial,'reverse','--list') -Output $Rows -ExitCode $ExitCode
}
function Add-Bind([string]$Serial='phoneA',[int]$Port=8081,[int]$ExitCode=0) {
    Add-AdbResponse -Arguments @('-s',$Serial,'reverse','--no-rebind',('tcp:'+$Port),('tcp:'+$Port)) -ExitCode $ExitCode
}
function Check-Case([string]$Name,[scriptblock]$Action) {
    Reset-AdbFixture
    try {
        $null=& $Action
        Assert-True ($script:responses.Count -eq 0) 'Fixture responses were left unobserved'
        $checks.Add(@{name=$Name;passed=$true;adbCalls=$script:calls.Count})
    } catch {
        $checks.Add(@{name=$Name;passed=$false;error=$_.Exception.Message;adbCalls=$script:calls.Count})
    }
}

Check-Case 'ADB路径不存在时不调用任何命令' {
    Assert-Failure { Connect-AndroidDebugBackend -Adb (Join-Path $PSScriptRoot 'missing-adb-for-fixture.exe') } '未找到 ADB'
    Assert-True ($script:calls.Count -eq 0) 'Missing executable must not run'
}
Check-Case '没有USB设备时明确拒绝且不建立映射' {
    Add-Devices @()
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '没有检测到 Android 手机.*移动数据扫码'
    Assert-NoBind
}
Check-Case '未授权设备提示手机授权且不建立映射' {
    Add-Devices @("phoneA`tunauthorized")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '尚未授权 USB 调试'
    Assert-NoBind
}
Check-Case '离线设备不作为已连接手机' {
    Add-Devices @("phoneA`toffline")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '离线或未正常启动'
    Assert-NoBind
}
Check-Case '恢复模式设备不作为已授权可用手机' {
    Add-Devices @("phoneA`trecovery")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '离线或未正常启动'
    Assert-NoBind
}
Check-Case '多台可用手机没有指定目标时不任意选择' {
    Add-Devices @("phoneA`tdevice","phoneB`tdevice")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '多台 Android 设备'
    Assert-NoBind
}
Check-Case '指定手机不存在时不退回其他设备' {
    Add-Devices @("phoneA`tdevice")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Serial 'phoneB' } '未找到指定'
    Assert-NoBind
}
Check-Case '设备序号匹配区分大小写' {
    Add-Devices @("phoneA`tdevice")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Serial 'PhoneA' } '未找到指定'
    Assert-NoBind
}
Check-Case '指定未授权手机时不改用另一台已授权手机' {
    Add-Devices @("phoneA`tunauthorized","phoneB`tdevice")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Serial 'phoneA' } '尚未完成 USB 调试授权'
    Assert-NoBind
}
Check-Case '设备列表命令失败不能被当成空设备成功' {
    Add-Devices @('adb fixture failure') 1
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '无法读取 Android 设备'
    Assert-NoBind
}
Check-Case '读取转发列表失败时不盲目建立映射' {
    Add-Devices @("phoneA`tdevice")
    Add-List -ExitCode 1
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '无法读取手机端口转发'
    Assert-NoBind
}
Check-Case '手机8081已转发到其他服务时保留现有映射' {
    Add-Devices @("phoneA`tdevice")
    Add-List @('UsbFfs tcp:8081 tcp:9090')
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '已转发给其他服务'
    Assert-NoBind
}
Check-Case '重复目标端口记录不被任意采用' {
    Add-Devices @("phoneA`tdevice")
    Add-List @('UsbFfs tcp:8081 tcp:8081','UsbFfs tcp:8081 tcp:9090')
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '多条转发记录'
    Assert-NoBind
}
Check-Case '已有正确映射时只复核不重复绑定' {
    Add-Devices @("phoneA`tdevice")
    Add-List @('UsbFfs tcp:8081 tcp:8081')
    Add-List @('UsbFfs tcp:8081 tcp:8081')
    $result=Connect-AndroidDebugBackend -Adb $fakeAdb
    Assert-True ($result.Serial -ceq 'phoneA' -and $result.Port -eq 8081 -and $result.Reused) 'Expected reused connection result'
    Assert-NoBind
}
Check-Case '已有映射在复核前消失时不声称连接成功' {
    Add-Devices @("phoneA`tdevice")
    Add-List @('UsbFfs tcp:8081 tcp:8081')
    Add-List
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '未能确认 USB 端口转发成功'
    Assert-NoBind
}
Check-Case '空映射时使用no-rebind并再次读取确认' {
    Add-Devices @("phoneA`tdevice")
    Add-List
    Add-Bind
    Add-List @('UsbFfs tcp:8081 tcp:8081')
    $result=Connect-AndroidDebugBackend -Adb $fakeAdb
    Assert-True ($result.Serial -ceq 'phoneA' -and $result.Port -eq 8081 -and !$result.Reused) 'Expected newly created connection result'
    Assert-True ($script:calls.Count -eq 4) 'Expected devices/list/bind/list sequence'
}
Check-Case '指定多设备中的目标时所有转发命令只使用该序号' {
    Add-Devices @("phoneA`tdevice","phoneB`tdevice")
    Add-List -Serial 'phoneB'
    Add-Bind -Serial 'phoneB'
    Add-List -Rows @('UsbFfs tcp:8081 tcp:8081') -Serial 'phoneB'
    $result=Connect-AndroidDebugBackend -Adb $fakeAdb -Serial 'phoneB'
    Assert-True ($result.Serial -ceq 'phoneB') 'Wrong target selected'
    Assert-True (@($script:calls | Where-Object { $_.Arguments -contains 'phoneA' }).Count -eq 0) 'Other device must not receive commands'
}
Check-Case '已授权与未授权设备混合存在时仍要求显式选定目标' {
    Add-Devices @("phoneB`tunauthorized","phoneA`tdevice")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '多台 Android 设备'
    Assert-NoBind
}
Check-Case '已授权与离线设备混合存在时不任意选择' {
    Add-Devices @("phoneB`toffline","phoneA`tdevice")
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '多台 Android 设备'
    Assert-NoBind
}
Check-Case '混合授权状态时显式指定已授权目标可建立映射' {
    Add-Devices @("phoneB`tunauthorized","phoneA`tdevice")
    Add-List
    Add-Bind
    Add-List @('UsbFfs tcp:8081 tcp:8081')
    $result=Connect-AndroidDebugBackend -Adb $fakeAdb -Serial 'phoneA'
    Assert-True ($result.Serial -ceq 'phoneA') 'Expected explicit authorized target'
}
Check-Case '建立映射命令失败时不返回连接成功' {
    Add-Devices @("phoneA`tdevice")
    Add-List
    Add-Bind -ExitCode 1
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '建立 USB 端口转发失败'
}
Check-Case '建立命令成功但查无映射时仍失败' {
    Add-Devices @("phoneA`tdevice")
    Add-List
    Add-Bind
    Add-List
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '未能确认 USB 端口转发成功'
}
Check-Case '建立后映射目标不符时仍失败' {
    Add-Devices @("phoneA`tdevice")
    Add-List
    Add-Bind
    Add-List @('UsbFfs tcp:8081 tcp:9999')
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '未能确认 USB 端口转发成功'
}
Check-Case '建立后复核命令失败时仍失败' {
    Add-Devices @("phoneA`tdevice")
    Add-List
    Add-Bind
    Add-List -ExitCode 1
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb } '无法读取手机端口转发'
}
Check-Case '其他端口的已有映射既不阻挡也不被删除' {
    Add-Devices @("phoneA`tdevice")
    Add-List @('UsbFfs tcp:18087 tcp:18087','UsbFfs tcp:80810 tcp:9090')
    Add-Bind
    Add-List @('UsbFfs tcp:18087 tcp:18087','UsbFfs tcp:8081 tcp:8081')
    $result=Connect-AndroidDebugBackend -Adb $fakeAdb
    Assert-True (!$result.Reused) 'Unrelated port must not be treated as the requested mapping'
    Assert-True (@($script:calls | Where-Object { $_.Arguments -contains '--remove' -or $_.Arguments -contains '--remove-all' }).Count -eq 0) 'Existing ports must not be removed'
}
Check-Case '非默认端口在绑定和复核中保持一致' {
    Add-Devices @("phoneA`tdevice")
    Add-List -Port 18087
    Add-Bind -Port 18087
    Add-List -Rows @('UsbFfs tcp:18087 tcp:18087') -Port 18087
    $result=Connect-AndroidDebugBackend -Adb $fakeAdb -Port 18087
    Assert-True ($result.Port -eq 18087) 'Expected selected port'
}
foreach ($badPort in @(1023,65536)) {
    Check-Case ("端口越界$badPort 在任何ADB调用前拒绝") {
        Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Port $badPort } 'Port|ValidateRange|范围|range'
        Assert-True ($script:calls.Count -eq 0) 'Invalid port must not reach ADB'
    }
}

function Add-TrackedDevices([string[]]$Rows=@('phoneA device product:fixture transport_id:17')) {
    Add-AdbResponse -Arguments @('devices','-l') -Output (@('List of devices attached')+$Rows)
}
function Add-TrackedList([string[]]$Rows=@(), [int]$ExitCode=0) {
    Add-AdbResponse -Arguments @('-t','17','reverse','--list') -Output $Rows -ExitCode $ExitCode
}
function Add-TrackedBind([int]$ExitCode=0) {
    Add-AdbResponse -Arguments @('-t','17','reverse','--no-rebind','tcp:18098','tcp:18098') -ExitCode $ExitCode
}
function Add-TrackedRemove([int]$ExitCode=0) {
    Add-AdbResponse -Arguments @('-t','17','reverse','--remove','tcp:18098') -ExitCode $ExitCode
}
function New-TrackedConnection {
    Add-TrackedDevices
    Add-TrackedList
    Add-TrackedBind
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    Connect-AndroidDebugBackend -Adb $fakeAdb -Serial phoneA -Port 18098 -TrackOwnership -ExpectedTransportId '17'
}

Check-Case '带所有权的预检可在多台设备中读取指定手机的连接标识' {
    Add-TrackedDevices @('phoneB unauthorized transport_id:19','phoneA device model:fixture transport_id:17')
    $selected=Select-AndroidDebugDevice -Adb $fakeAdb -Serial phoneA -TrackOwnership
    Assert-True ($selected.Serial -ceq 'phoneA' -and $selected.State -ceq 'device' -and $selected.TransportId -ceq '17') 'Wrong selected transport'
}
foreach ($row in @('phoneA device model:x','phoneA device transport_id:17 transport_id:23','phoneA device transport_id:x')) {
    Check-Case ("无法唯一读取所选手机 transport_id 则不创建转发 " + $row) {
        Add-TrackedDevices @($row)
        Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Port 18098 -TrackOwnership } '无法唯一确认'
        Assert-NoBind
    }
}
Check-Case '连接标识指向多台设备时不选择任何一个' {
    Add-TrackedDevices @('phoneA device transport_id:17','phoneB device transport_id:17')
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Serial phoneA -Port 18098 -TrackOwnership } '无法唯一确认'
    Assert-NoBind
}
Check-Case '隔离服务启动期间同序号手机重连时不向新连接建立转发' {
    Add-TrackedDevices @('phoneA device transport_id:18')
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Serial phoneA -Port 18098 -TrackOwnership -ExpectedTransportId '17' } '原 ADB 连接已更换'
    Assert-NoBind
}
Check-Case '创建时读回映射，收尾仅移除原连接上本轮建立的18098' {
    $connection=New-TrackedConnection
    Assert-True ($connection.Serial -ceq 'phoneA' -and $connection.TransportId -ceq '17' -and $connection.Port -eq 18098 -and !$connection.Reused) 'Missing ownership'
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:8081 tcp:8081','UsbFfs tcp:18098 tcp:18098')
    Add-TrackedRemove
    Add-TrackedList @('UsbFfs tcp:8081 tcp:8081')
    $result=Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection
    Assert-True ($result.Status -ceq 'removed' -and $result.Removed) 'Removal did not verify'
    $again=Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection
    Assert-True (!$again.Removed) 'Repeated release acted twice'
}
Check-Case '正确的既有映射仅复用，清理不会发出删除命令' {
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    $connection=Connect-AndroidDebugBackend -Adb $fakeAdb -Port 18098 -TrackOwnership
    $result=Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection
    Assert-True ($connection.Reused -and $result.Status -ceq 'reused' -and !$result.Removed) 'Reused mapping touched'
}
Check-Case '连接消失、同序号重连时不会向旧设备或替代设备发送删除命令' {
    $connection=New-TrackedConnection
    Add-TrackedDevices @()
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '未找到指定'
    Add-TrackedDevices @('phoneA device transport_id:18')
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '原 ADB 连接已更换'
}
Check-Case '同一连接上的映射已改向时保留新映射并放弃旧所有权' {
    $connection=New-TrackedConnection
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18098 tcp:9090')
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '已转发给其他服务'
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '已放弃'
}
Check-Case '原映射已经消失时清理幂等，其他端口不会受到影响' {
    $connection=New-TrackedConnection
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18099 tcp:18098')
    $result=Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection
    Assert-True ($result.Status -ceq 'already-absent' -and !$result.Removed) 'Missing mapping must be left alone'
}
Check-Case '绑定后第一次读回失败时，重新确认原连接和目标后撤销本轮映射' {
    Add-TrackedDevices
    Add-TrackedList
    Add-TrackedBind
    Add-TrackedList -ExitCode 1
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    Add-TrackedRemove
    Add-TrackedList
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Port 18098 -TrackOwnership } '无法读取手机端口转发'
}
Check-Case '绑定后明确查到替换目标时直接失败并保留替换后的映射' {
    Add-TrackedDevices
    Add-TrackedList
    Add-TrackedBind
    Add-TrackedList @('UsbFfs tcp:18098 tcp:9090')
    Assert-Failure { Connect-AndroidDebugBackend -Adb $fakeAdb -Port 18098 -TrackOwnership } '未能确认 USB'
}
Check-Case '移除后的读取失败可重新只读核对，不能二次删除' {
    $connection=New-TrackedConnection
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    Add-TrackedRemove
    Add-TrackedList -ExitCode 1
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '无法读取手机端口转发'
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '此前已执行移除'
}
Check-Case '移除命令返回失败时重新清理只能核对，已消失则确认无需操作' {
    $connection=New-TrackedConnection
    Add-TrackedDevices
    Add-TrackedList @('UsbFfs tcp:18098 tcp:18098')
    Add-TrackedRemove -ExitCode 1
    Assert-Failure { Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection } '端口转发失败'
    Add-TrackedDevices
    Add-TrackedList
    $result=Disconnect-AndroidDebugBackend -Adb $fakeAdb -Connection $connection
    Assert-True ($result.Status -ceq 'already-absent' -and !$result.Removed) 'Failed removal should only be rechecked'
}

$report=@{at=[DateTimeOffset]::Now.ToString('O');scope='ADB boundary substitutes only; no real devices, mappings, servers or business requests';sourceSha256=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant();testSha256=(Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant();checks=$checks.ToArray()}
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ReportPath -Encoding utf8
@{passed=@($checks | Where-Object passed).Count;total=$checks.Count;report=[IO.Path]::GetFileName($ReportPath)} | ConvertTo-Json -Compress
if (@($checks | Where-Object { !$_.passed }).Count) { exit 1 }
