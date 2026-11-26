param(
    [switch]$Automation,
    [switch]$SkipServices,
    [switch]$Android,
    [string]$AndroidSerial='',
    [string]$Adb='D:/Program Files/微信web开发者工具/resources/app.asar.unpacked/bin/adb-win/adb.exe',
    [ValidateRange(1024,65535)][int]$AutomationPort=19420,
    [string]$Cli='D:/Program Files/微信web开发者工具/cli.bat'
)
. (Join-Path $PSScriptRoot 'Project-Common.ps1')
$miniRoot=Join-Path $projectRoot 'miniprogram'
$transcriptStarted=$false
try {
    $logRoot=Join-Path $projectRoot '.local/logs'
    New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
    $launchLog=Join-Path $logRoot ("start-miniprogram-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'),$PID)
    Start-Transcript -Path $launchLog | Out-Null
    $transcriptStarted=$true
    Write-Host "启动记录：$launchLog"
if (!(Test-Path -LiteralPath $Cli)) { throw '未找到微信开发者工具，请用-Cli指定cli.bat路径。' }
if (!$SkipServices) {
    Write-Host '[1/2] 检查并启动项目服务……'
    & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Start-Project.ps1') -NoBrowser
    if ($LASTEXITCODE -ne 0) { throw '项目服务启动失败，小程序需要后端服务；请检查上方提示及启动记录。' }
}
$script:projectState = Read-ProjectState
$backendPort = 8081
if (Test-ProjectProcess $script:projectState.backend) {
    $backendPort = [int]$script:projectState.backend.port
    Assert-ProjectPort 'backend' $backendPort
}
$backendOrigin = "http://127.0.0.1:$backendPort"
if ($backendPort -ne 8081) {
    $defaultApi = 'http://127.0.0.1:8081/api/v1'
    $app = [IO.File]::ReadAllText((Join-Path $miniRoot 'app.js'))
    if (!$app.Contains($defaultApi)) { throw '小程序源码中的本地接口地址无法识别，无法生成备用端口的调试副本。' }
    $copyRoot = Join-Path $localRoot ("miniprogram-local-{0}-{1}" -f $backendPort, [guid]::NewGuid().ToString('N').Substring(0, 10))
    New-Item -ItemType Directory -Path $copyRoot | Out-Null
    foreach ($item in (Get-ChildItem -LiteralPath $miniRoot -Force)) {
        if ($item.Name -ne 'project.private.config.json') {
            Copy-Item -LiteralPath $item.FullName -Destination $copyRoot -Recurse
        }
    }
    [IO.File]::WriteAllText((Join-Path $copyRoot 'app.js'), $app.Replace($defaultApi, "$backendOrigin/api/v1"))
    $miniRoot = $copyRoot
    Write-Host "本次小程序使用后端 $backendOrigin。开发者工具将打开本地调试副本：$miniRoot"
}
if ($Android) {
    $health=Invoke-RestMethod -Uri "$backendOrigin/actuator/health" -TimeoutSec 5 -NoProxy
    if ($health.status -ne 'UP') { throw '本地后端未就绪，请先启动项目。' }
    . (Join-Path $PSScriptRoot 'Android-Debug.ps1')
    $connection=Connect-AndroidDebugBackend -Adb $Adb -Serial $AndroidSerial -Port $backendPort
    Write-Host "Android 端口转发已确认：手机 127.0.0.1:$backendPort → 电脑 127.0.0.1:$backendPort。"
    Write-Host '请保持 USB 连接，在开发者工具点击“真机调试”，用手机微信扫码进入。'
}
Write-Host '[2/2] 打开微信开发者工具……'
if ($Automation) {
    # 通过实际绑定检测Windows保留端口及占用；检测后立即释放，不改系统端口保留配置。
    $miniProbe=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Any,$AutomationPort)
    try { $miniProbe.Start() }
    catch { throw "自动化端口$AutomationPort不可绑定，请关闭之前的项目窗口，或使用-AutomationPort指定其他端口；请避开Windows系统保留端口。" }
    finally { $miniProbe.Stop() }
    & $Cli auto --project $miniRoot --auto-port $AutomationPort --lang zh
    if ($LASTEXITCODE -ne 0) { throw '自动化模式启动失败，请检查上方开发工具提示。' }
    Write-Host "已请求启动小程序自动化模式，端口$AutomationPort；测试时可设置WECHAT_AUTOMATION_PORT使用相同端口。"
} else {
    & $Cli open --project $miniRoot --lang zh
    if ($LASTEXITCODE -ne 0) { throw '小程序打开失败，请检查开发者工具登录与服务端口配置。' }
    Write-Host '已请求打开山海闽行小程序，可在开发者工具中编译。'
    if (!$Android) { Write-Host '提示：当前为电脑调试。Android 手机请使用“启动真机调试.bat”；仅用移动数据扫码无法连接本地后端。' }
}
} catch {
    Write-Host "启动小程序失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($transcriptStarted) { Stop-Transcript | Out-Null }
}
