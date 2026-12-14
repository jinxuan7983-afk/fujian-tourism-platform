param(
    [string]$ListenAddress,
    [ValidateRange(1024,65535)][int]$Port=18082,
    [string]$NodePath,
    [string]$Cli='D:/Program Files/微信web开发者工具/cli.bat',
    [switch]$SkipServices,
    [switch]$NoDevTools,
    [switch]$AllowFirewall
)
. (Join-Path $PSScriptRoot 'Project-Common.ps1')

function Test-LanAddress([string]$Address) {
    $number=$null
    if ($Address -notmatch '^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$' -or
        ![Net.IPAddress]::TryParse($Address,[ref]$number) -or $number.ToString() -cne $Address) { return $false }
    $bytes=$number.GetAddressBytes()
    return $bytes[0] -eq 10 -or ($bytes[0] -eq 172 -and $bytes[1] -in 16..31) -or ($bytes[0] -eq 192 -and $bytes[1] -eq 168)
}

function Select-LanAddress([string]$Address) {
    $usable=@(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred | Where-Object {
        $_.PrefixLength -ge 8 -and $_.PrefixLength -le 30 -and (Test-LanAddress $_.IPAddress)
    })
    if ($Address) {
        $matched=@($usable | Where-Object IPAddress -EQ $Address)
        if ($matched.Count -ne 1) { throw '指定地址须为电脑网卡当前有效的局域网 IPv4 地址。' }
        return $matched[0]
    }
    $physical=@(Get-NetAdapter -Physical | Where-Object Status -EQ 'Up')
    $wifi=@($physical | Where-Object NdisPhysicalMedium -EQ 9)
    $candidates=@($usable | Where-Object InterfaceIndex -In $wifi.ifIndex)
    if (!$candidates.Count) { $candidates=@($usable | Where-Object InterfaceIndex -In $physical.ifIndex) }
    if ($candidates.Count -eq 1) { return $candidates[0] }
    if (!$candidates.Count) { throw '电脑尚无可用的局域网 IPv4 地址，请先连接与手机相同的 Wi-Fi。' }
    $addresses=($candidates | ForEach-Object { "$($_.InterfaceAlias) $($_.IPAddress)" }) -join '、'
    throw "检测到多个地址 $addresses，请用 -ListenAddress 指定与手机相连的网卡地址。"
}

function New-LanMiniCopy([string]$BaseUrl) {
    $source=Join-Path $projectRoot 'miniprogram'
    $destination=Join-Path $localRoot ('miniprogram-lan-' + [Guid]::NewGuid().ToString('N').Substring(0,12))
    New-Item -ItemType Directory -Path $destination | Out-Null
    foreach ($name in @('app.js','app.json','app.wxss','project.config.json','sitemap.json','assets','components','utils')) {
        Copy-Item -LiteralPath (Join-Path $source $name) -Destination $destination -Recurse
    }
    $pages=New-Item -ItemType Directory -Path (Join-Path $destination 'pages')
    foreach ($page in @('index','spot')) {
        Copy-Item -LiteralPath (Join-Path $source "pages/$page") -Destination $pages.FullName -Recurse
    }

    $manifestPath=Join-Path $destination 'app.json'
    $manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
    $manifest.pages=@('pages/index/index','pages/spot/detail')
    $manifest.Remove('tabBar')
    $manifest.Remove('permission')
    $manifest.Remove('requiredPrivateInfos')
    $manifest.window.navigationBarTitleText='福建景点 · 局域网调试'
    $manifest | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $manifestPath -Encoding utf8NoBOM

    $projectFile=Join-Path $destination 'project.config.json'
    $project=Get-Content -LiteralPath $projectFile -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
    $project.projectname='福建景点-局域网调试'
    $project | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $projectFile -Encoding utf8NoBOM
    @{ setting=@{ urlCheck=$false } } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $destination 'project.private.config.json') -Encoding utf8NoBOM

    $deployment=@{ mode='lan'; apiBase=$BaseUrl } | ConvertTo-Json -Compress
    "module.exports = $deployment" | Set-Content -LiteralPath (Join-Path $destination 'utils/deployment.js') -Encoding utf8NoBOM
    return $destination
}

$lock=$null
$newGateway=$false
try {
    $adapter=Select-LanAddress $ListenAddress
    $address=$adapter.IPAddress
    $prefix=[int]$adapter.PrefixLength
    if (!$NodePath) {
        $nodeCommand=Get-Command node.exe -ErrorAction SilentlyContinue
        if ($nodeCommand) { $NodePath=$nodeCommand.Source }
        elseif (Test-Path -LiteralPath 'D:/Program Files/nodejs/node.exe' -PathType Leaf) { $NodePath='D:/Program Files/nodejs/node.exe' }
    }
    if (!$NodePath -or !(Test-Path -LiteralPath $NodePath -PathType Leaf)) { throw '未找到 Node.js，请用 -NodePath 指定 node.exe。' }
    $NodePath=(Resolve-Path -LiteralPath $NodePath).Path
    if (!$NoDevTools -and !(Test-Path -LiteralPath $Cli -PathType Leaf)) { throw '未找到微信开发者工具，请用 -Cli 指定 cli.bat。' }
    if ($AllowFirewall) {
        $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
        if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            throw '添加 Windows 防火墙规则需要管理员权限，请在管理员 PowerShell 中运行此入口。'
        }
    }
    if (!$SkipServices) {
        & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Start-Project.ps1') -NoBrowser
        if ($LASTEXITCODE -ne 0) { throw '项目服务启动失败，请查看本地启动日志。' }
    }

    $lock=Open-ProjectLock
    $script:projectState=Read-ProjectState
    $backend=$script:projectState.backend
    if (!(Test-ProjectProcess $backend)) { throw '未检测到本项目后端，请先启动本地项目。' }
    $backendPort=[int]$backend.port
    Assert-ProjectPort 'backend' $backendPort
    $backendHealth=Invoke-RestMethod -Uri "http://127.0.0.1:$backendPort/actuator/health" -TimeoutSec 4 -NoProxy
    if ($backendHealth.status -ne 'UP') { throw '本地后端未就绪，请查看启动日志。' }

    $record=$script:projectState.lanScenic
    $running=Test-ProjectProcess $record
    $gateway=Join-Path $PSScriptRoot 'lan-scenic-gateway.cjs'
    $gatewayHash=(Get-FileHash -LiteralPath $gateway -Algorithm SHA256).Hash
    Assert-ProjectPort 'lanScenic' $Port
    if ($running -and ($record.port -ne $Port -or $record.address -ne $address -or $record.prefix -ne $prefix -or
        $record.upstreamPort -ne $backendPort -or $record.gatewayHash -ne $gatewayHash)) {
        Stop-ProjectProcess 'lanScenic'
        $running=$false
    }
    if (!$running) {
        $logRoot=Join-Path $localRoot 'logs'
        New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
        $process=Start-Process -FilePath $NodePath -ArgumentList @("`"$gateway`"",$address,$prefix,$Port,$backendPort) `
            -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logRoot 'lan-scenic.out.log') `
            -RedirectStandardError (Join-Path $logRoot 'lan-scenic.err.log') -PassThru
        $newGateway=$true
        Register-ProjectProcess 'lanScenic' $process $Port $backendPort
        $script:projectState.lanScenic.address=$address
        $script:projectState.lanScenic.prefix=$prefix
        $script:projectState.lanScenic.gatewayHash=$gatewayHash
        Save-ProjectState
    }

    $baseUrl="http://${address}:$Port/api/v1"
    $probeUrl="$baseUrl/spots?page=1&size=1"
    Wait-ProjectService 'lanScenic' $probeUrl 12
    $probe=Invoke-RestMethod -Uri $probeUrl -TimeoutSec 4 -NoProxy
    if ($probe.code -ne 'OK' -or $null -eq $probe.data.total) { throw '局域网景点接口返回异常，请查看本地服务日志。' }
    $miniRoot=New-LanMiniCopy $baseUrl
    if (!$NoDevTools) {
        & $Cli open --project $miniRoot --lang zh
        if ($LASTEXITCODE -ne 0) { throw '开发者工具未能打开局域网调试项目，请检查登录及服务端口。' }
    }
    if ($AllowFirewall) {
        $ruleName='FujianTourism-LanScenic-' + ($address -replace '\.','-') + '-' + $Port
        if (!(Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue)) {
            New-NetFirewallRule -Name $ruleName -DisplayName '福建文旅平台 局域网景点调试' -Direction Inbound -Action Allow `
                -Program $NodePath -Protocol TCP -LocalAddress $address -LocalPort $Port -RemoteAddress LocalSubnet `
                -InterfaceAlias $adapter.InterfaceAlias | Out-Null
        }
        Write-Host "Windows 防火墙已为此网卡和端口允许局域网访问。规则名称 $ruleName"
    }
    Write-Host "景点接口已就绪 $probeUrl，共 $($probe.data.total) 个景点。"
    Write-Host "调试项目 $miniRoot"
    Write-Host '手机连到同一个 Wi-Fi 后，在此项目窗口点「预览」或「真机调试」，用微信扫新码。'
    Write-Host '手机浏览器也可先访问上面的景点接口。测试结束后可用「停止项目.bat」停止入口。'
} catch {
    if ($newGateway -and $script:projectState.lanScenic) {
        try { Stop-ProjectProcess 'lanScenic' } catch { Write-Warning '请使用停止项目.bat检查局域网服务进程。' }
    }
    Write-Host "局域网调试启动失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($lock) { $lock.Dispose() }
}
