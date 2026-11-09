# ADB reverse keeps the backend on the computer's loopback interface.
function Invoke-AndroidDebugAdb {
    param([string]$Adb, [string[]]$Arguments)
    $lines = @(& $Adb @Arguments 2>&1)
    [pscustomobject]@{ Output=$lines; ExitCode=$LASTEXITCODE }
}

function Get-AndroidDebugDevices {
    param([Parameter(Mandatory)][string]$Adb)
    $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments @('devices')
    if ($result.ExitCode -ne 0) { throw '无法读取 Android 设备，请检查 ADB 安装。' }
    foreach ($line in $result.Output) {
        if ([string]$line -match '^(\S+)\s+(device|unauthorized|offline|recovery|sideload)\s*$') {
            [pscustomobject]@{ Serial=$Matches[1]; State=$Matches[2] }
        }
    }
}

function Get-AndroidReverseTarget {
    param([Parameter(Mandatory)][string]$Adb, [Parameter(Mandatory)][string]$Serial, [int]$Port)
    $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments @('-s',$Serial,'reverse','--list')
    if ($result.ExitCode -ne 0) { throw '无法读取手机端口转发，请重新连接已授权的手机。' }
    $targets = @($result.Output | ForEach-Object {
        if ([string]$_ -match ('^\S+\s+tcp:' + $Port + '\s+(\S+)\s*$')) { $Matches[1] }
    })
    if ($targets.Count -gt 1) { throw '手机端口存在多条转发记录，请先人工检查，未覆盖已有映射。' }
    if ($targets.Count -eq 1) { return $targets[0] }
    return $null
}

function Connect-AndroidDebugBackend {
    param(
        [Parameter(Mandatory)][string]$Adb,
        [string]$Serial='',
        [ValidateRange(1024,65535)][int]$Port=8081
    )
    if (!(Test-Path -LiteralPath $Adb -PathType Leaf)) { throw '未找到 ADB，请用 -Adb 指定微信开发者工具的 adb.exe。' }
    $devices = @(Get-AndroidDebugDevices -Adb $Adb)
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
    $expected = 'tcp:' + $Port
    $target = Get-AndroidReverseTarget -Adb $Adb -Serial $device.Serial -Port $Port
    if ($target -and $target -cne $expected) { throw "手机 $Port 端口已转发给其他服务，未覆盖现有映射。" }
    $reused = $target -ceq $expected
    if (!$reused) {
        $result = Invoke-AndroidDebugAdb -Adb $Adb -Arguments @('-s',$device.Serial,'reverse','--no-rebind',$expected,$expected)
        if ($result.ExitCode -ne 0) { throw '建立 USB 端口转发失败，请检查手机连接；未强制覆盖已有映射。' }
    }
    if ((Get-AndroidReverseTarget -Adb $Adb -Serial $device.Serial -Port $Port) -cne $expected) {
        throw '未能确认 USB 端口转发成功，请重新连接手机后重试。'
    }
    [pscustomobject]@{ Serial=$device.Serial; Port=$Port; Reused=$reused }
}
