# ADB reverse keeps the backend on the computer's loopback interface.
function Invoke-AndroidDebugAdb {
    param([string]$Adb, [string[]]$Arguments)
    $lines = @(& $Adb @Arguments 2>&1)
    [pscustomobject]@{ Output=$lines; ExitCode=$LASTEXITCODE }
}

function Get-AndroidDebugDevices {
    param([Parameter(Mandatory)][string]$Adb, [switch]$TrackOwnership)
    $arguments = @('devices')
    $rowPattern = '^(\S+)\s+(device|unauthorized|offline|recovery|sideload)\s*$'
    if ($TrackOwnership) {
        $arguments += '-l'
        $rowPattern = '^(\S+)\s+(device|unauthorized|offline|recovery|sideload)(?:\s+(.*))?\s*$'
    }
    $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments $arguments
    if ($result.ExitCode -ne 0) { throw '无法读取 Android 设备，请检查 ADB 安装。' }
    foreach ($line in $result.Output) {
        if ([string]$line -notmatch $rowPattern) { continue }
        $device = [pscustomobject]@{ Serial=$Matches[1]; State=$Matches[2] }
        if ($TrackOwnership) {
            $details = [string]$Matches[3]
            $ids = @($details -split '\s+' | Where-Object { $_ -clike 'transport_id:*' })
            $id = if ($ids.Count -eq 1 -and $ids[0] -cmatch '^transport_id:([1-9][0-9]*)$') { $Matches[1] }
            $device | Add-Member -NotePropertyName TransportId -NotePropertyValue $id
        }
        $device
    }
}

function Get-AndroidReverseTarget {
    param([Parameter(Mandatory)][string]$Adb, [Parameter(Mandatory)][string]$Serial, [int]$Port, [string]$TransportId)
    $selector = if ($TransportId) { @('-t',$TransportId) } else { @('-s',$Serial) }
    $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments ($selector + @('reverse','--list'))
    if ($result.ExitCode -ne 0) { throw '无法读取手机端口转发，请重新连接已授权的手机。' }
    $targets = @($result.Output | ForEach-Object {
        if ([string]$_ -match ('^\S+\s+tcp:' + $Port + '\s+(\S+)\s*$')) { $Matches[1] }
    })
    if ($targets.Count -gt 1) { throw '手机端口存在多条转发记录，请先人工检查，未覆盖已有映射。' }
    if ($targets.Count -eq 1) { return $targets[0] }
    return $null
}

function Select-AndroidDebugDevice {
    param(
        [Parameter(Mandatory)][string]$Adb,
        [string]$Serial='',
        [switch]$TrackOwnership
    )
    if (!(Test-Path -LiteralPath $Adb -PathType Leaf)) { throw '未找到 ADB，请用 -Adb 指定微信开发者工具的 adb.exe。' }
    $devices = @(Get-AndroidDebugDevices -Adb $Adb -TrackOwnership:$TrackOwnership)
    if ($Serial) {
        $selected = @($devices | Where-Object { $_.Serial -ceq $Serial })
        if ($selected.Count -ne 1) { throw '未找到指定的 Android 手机，请检查 USB 连接和 -AndroidSerial。' }
    } else {
        if ($devices.Count -gt 1) { throw '检测到多台 Android 设备，请用 -AndroidSerial 指定目标手机；没有修改任何转发。' }
        $selected = @($devices | Where-Object State -eq 'device')
        if (!$selected.Count) {
            if (@($devices | Where-Object State -eq 'unauthorized').Count) { throw '手机尚未授权 USB 调试，请在手机上确认这台电脑后重新启动。' }
            if ($devices.Count) { throw 'Android 设备当前离线或未正常启动，请重新连接后重试。' }
            throw '没有检测到 Android 手机。请用 USB 数据线连接，开启 USB 调试并在手机上授权，再双击启动真机调试.bat。移动数据扫码无法访问电脑本地后端。'
        }
    }
    $device = $selected[0]
    if ($device.State -ne 'device') { throw '指定手机尚未完成 USB 调试授权或处于离线状态，请在手机上处理后重试。' }
    if ($TrackOwnership -and (!$device.TransportId -or @($devices | Where-Object TransportId -CEQ $device.TransportId).Count -ne 1)) {
        throw '无法唯一确认已授权手机的 ADB transport_id。'
    }
    $device
}

function Connect-AndroidDebugBackend {
    param(
        [Parameter(Mandatory)][string]$Adb,
        [string]$Serial='',
        [ValidateRange(1024,65535)][int]$Port=8081,
        [switch]$TrackOwnership,
        [ValidatePattern('^[1-9][0-9]*$')][string]$ExpectedTransportId
    )
    if ($ExpectedTransportId -and !$TrackOwnership) { throw '指定预期 transport_id 时需要启用转发所有权跟踪。' }
    $device = Select-AndroidDebugDevice -Adb $Adb -Serial $Serial -TrackOwnership:$TrackOwnership
    if ($ExpectedTransportId -and $device.TransportId -cne $ExpectedTransportId) {
        throw '原 ADB 连接已更换，请重新确认此轮测试设备。'
    }
    $readTarget = @{Adb=$Adb; Serial=$device.Serial; Port=$Port}
    $selector = @('-s',$device.Serial)
    if ($TrackOwnership) {
        $readTarget.TransportId = $device.TransportId
        $selector = @('-t',$device.TransportId)
    }
    $expected = 'tcp:' + $Port
    $target = Get-AndroidReverseTarget @readTarget
    if ($target -and $target -cne $expected) { throw "手机 $Port 端口已转发给其他服务，未覆盖现有映射。" }
    $reused = $target -ceq $expected
    $connection = [pscustomobject]@{ Serial=$device.Serial; Port=$Port; Reused=$reused }
    if ($TrackOwnership) { $connection | Add-Member -NotePropertyName TransportId -NotePropertyValue $device.TransportId }
    if (!$reused) {
        $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments ($selector + @('reverse','--no-rebind',$expected,$expected))
        if ($result.ExitCode -ne 0) { throw '建立 USB 端口转发失败，请检查手机连接；未强制覆盖已有映射。' }
    }
    try { $verifiedTarget = Get-AndroidReverseTarget @readTarget }
    catch {
        $verifyError = $_.Exception.Message
        if ($TrackOwnership -and !$reused) {
            try { $null = Disconnect-AndroidDebugBackend -Adb $Adb -Connection $connection }
            catch { throw "$verifyError 本轮映射收尾未确认：$($_.Exception.Message)" }
        }
        throw $verifyError
    }
    if ($verifiedTarget -cne $expected) {
        throw '未能确认 USB 端口转发成功，请重新连接手机后重试。'
    }
    $connection
}

function Disconnect-AndroidDebugBackend {
    param([Parameter(Mandatory)][string]$Adb, [Parameter(Mandatory)]$Connection)
    if ($Connection.Reused -isnot [bool] -or !$Connection.Serial -or
        [string]$Connection.TransportId -cnotmatch '^[1-9][0-9]*$' -or
        $Connection.Port -isnot [int] -or $Connection.Port -lt 1024 -or $Connection.Port -gt 65535) {
        throw '缺少有效的 ADB 转发所有权记录。'
    }
    if ($Connection.Reused) { return [pscustomobject]@{ Status='reused'; Removed=$false } }
    if ($Connection.PSObject.Properties['CleanupComplete']) { return [pscustomobject]@{ Status='already-absent'; Removed=$false } }
    if ($Connection.PSObject.Properties['OwnershipLost']) { throw '本轮已放弃发生变化的转发，保留当前映射。' }
    $readTarget = @{ Adb=$Adb; Serial=$Connection.Serial; Port=$Connection.Port; TransportId=$Connection.TransportId }
    $device = Select-AndroidDebugDevice -Adb $Adb -Serial $Connection.Serial -TrackOwnership
    if ($device.TransportId -cne $Connection.TransportId) {
        $Connection | Add-Member -NotePropertyName OwnershipLost -NotePropertyValue $true
        throw '原 ADB 连接已更换，保留当前手机的转发。'
    }
    $expected = 'tcp:' + $Connection.Port
    $current = Get-AndroidReverseTarget @readTarget
    if ($current -and $current -cne $expected) {
        $Connection | Add-Member -NotePropertyName OwnershipLost -NotePropertyValue $true
        throw '手机端口已转发给其他服务，保留当前映射。'
    }
    if (!$current) {
        $Connection | Add-Member -NotePropertyName CleanupComplete -NotePropertyValue $true
        return [pscustomobject]@{ Status='already-absent'; Removed=$false }
    }
    if ($Connection.PSObject.Properties['RemoveIssued']) { throw '此前已执行移除，端口又有映射，保留当前映射。' }
    # A failed command can also lose its reply after it reached the phone.
    # Any later retry may verify absence, but must never issue a second remove.
    $Connection | Add-Member -NotePropertyName RemoveIssued -NotePropertyValue $true
    $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments @('-t',$Connection.TransportId,'reverse','--remove',$expected)
    if ($result.ExitCode -ne 0) { throw '移除本轮 USB 端口转发失败。' }
    if (Get-AndroidReverseTarget @readTarget) { throw '移除后该端口仍有映射，无法确认端口已释放。' }
    $Connection | Add-Member -NotePropertyName CleanupComplete -NotePropertyValue $true
    [pscustomobject]@{ Status='removed'; Removed=$true }
}
