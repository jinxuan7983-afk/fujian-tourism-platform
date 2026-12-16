# 仅在当前脚本作用域模拟监听、进程、HTTP 与数据库检查，不启停项目或连接数据库。
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/Diagnose-Project.ps1')
$checks = 0
function Assert-Diagnostic([bool]$Passed, [string]$Case) {
    if (!$Passed) { throw "诊断测试失败，$Case" }
    $script:checks++
}
function New-ProbeListener([int]$Port, [int]$Owner) {
    @{ LocalPort=$Port; LocalAddress='127.0.0.1'; OwningProcess=$Owner }
}
$now = [datetime]::UtcNow
$state = @{
    backend=@{processId=100; startedAt=$now; port=8081}
    admin=@{processId=101; startedAt=$now.ToString('O'); port=5173; upstreamPort=8081}
}
$listeners = @((New-ProbeListener 8081 100),(New-ProbeListener 5173 101))
$requests = [Collections.Generic.List[string]]::new()
$scenario = ''
$canary = 'fixture-private-data'
function Get-Process($Id,$Name,$ErrorAction) {
    if ($Name) { return }
    return [pscustomobject]@{ Id=$Id; ProcessName=if ($Id -eq 100) { 'java' } else { 'node' }; StartTime=$now }
}
function Invoke-WebRequest([uri]$Uri, [int]$TimeoutSec, [switch]$NoProxy, [int]$MaximumRedirection) {
    $requests.Add($Uri.AbsoluteUri)
    if (!$NoProxy -or $MaximumRedirection -ne 0 -or $TimeoutSec -gt 5 -or $Uri.Host -ne '127.0.0.1') { throw $canary }
    if ($scenario -eq 'timeout' -and $Uri.Port -eq 5173) { throw $canary }
    if ($scenario -eq 'proxy' -and $Uri.Port -eq 5173 -and $Uri.AbsolutePath -ne '/') { return @{StatusCode=302; Content=$canary} }
    if ($Uri.AbsolutePath -eq '/actuator/health') {
        $payload = if ($scenario -eq 'down') { '{"status":"DOWN"}' } else { '{"status":"UP"}' }
        return @{StatusCode=200; Content=[Text.Encoding]::UTF8.GetBytes($payload)}
    }
    if ($Uri.AbsolutePath -eq '/api/v1/spots') {
        $payload = if ($scenario -eq 'malformed') { $canary } else { '{"code":"OK","data":{"items":[],"total":0}}' }
        return @{StatusCode=200; Content=$payload}
    }
    return @{StatusCode=200; Content='<div id="app"></div><script src="/src/main.js"></script>'}
}
function Assert-Statuses([array]$Rows,[string]$Expected,[string]$Case) {
    Assert-Diagnostic (($Rows.status -join ',') -eq $Expected) $Case
    Assert-Diagnostic (($Rows | ConvertTo-Json -Compress) -notmatch $canary) "$Case 不泄露原始数据"
}

Assert-Statuses @(Get-ServiceDiagnostics $listeners $state 8081) 'OK,OK,OK' '已登记进程和 Actuator 字节响应'
Assert-Diagnostic ($requests.Count -eq 5) '检查健康、景点、后台首页及两条代理路径'
foreach ($case in @('down','malformed','timeout','proxy')) {
    $scenario = $case
    $expected = switch ($case) { 'timeout' {'OK,FAIL,FAIL'} 'proxy' {'OK,OK,FAIL'} default {'FAIL,OK,FAIL'} }
    Assert-Statuses @(Get-ServiceDiagnostics $listeners $state 8081) $expected $case
}
$scenario = ''
$requests.Clear()
Assert-Statuses @(Get-ServiceDiagnostics @() $state 8081) 'FAIL,FAIL,SKIP' '项目未启动'
Assert-Statuses @(Get-ServiceDiagnostics $listeners @{} 8081) 'FAIL,FAIL,SKIP' '无进程登记'
Assert-Diagnostic ($requests.Count -eq 0) '未认证端口不发送请求'
$state.backend.startedAt = $now.AddMinutes(-1)
Assert-Statuses @(Get-ServiceDiagnostics $listeners $state 8081) 'FAIL,OK,SKIP' 'PID 被复用'
$state.backend.startedAt = $now
$listeners[0].LocalAddress = '0.0.0.0'
Assert-Statuses @(Get-ServiceDiagnostics $listeners $state 8081) 'FAIL,OK,SKIP' '监听范围异常'
$listeners[0] = New-ProbeListener 18081 100
$state.backend.port = 18081
Assert-Statuses @(Get-ServiceDiagnostics $listeners $state 18081) 'OK,OK,FAIL' '后台记录仍指向旧端口'
$state.admin.upstreamPort = 18081
Assert-Statuses @(Get-ServiceDiagnostics $listeners $state 18081) 'OK,OK,OK' '备用端口联动'
Assert-Diagnostic (@($requests -match '127\.0\.0\.1:8081/').Count -eq 0) '错误归属端口不会被探测'

$probe = @{ dbPort=3307; dbPassword=$canary }
$mysql = @((New-ProbeListener 3307 102))
$authCalls = 0
function Resolve-ProjectDatabaseLocation { return @{Runtime='fixture';LaunchDataRoot='fixture';DataRoot='fixture'} }
function Assert-DatabaseLaunchPath {}
function Assert-ProjectDatabaseProcessIdentity { if ($scenario -eq 'other') { throw $canary } }
function Assert-ProjectDatabaseIdentity { $script:authCalls++; if ($scenario -eq 'denied') { throw $canary } }
Assert-Statuses @(Get-DatabaseDiagnostic @() $probe) 'FAIL' '数据库未启动'
Assert-Statuses @(Get-DatabaseDiagnostic $mysql @{dbPort=3306}) 'FAIL' '拒绝在其他端口尝试连接'
Assert-Statuses @(Get-DatabaseDiagnostic $mysql $null) 'FAIL' '未初始化项目'
$scenario = 'other'
Assert-Statuses @(Get-DatabaseDiagnostic $mysql $probe) 'FAIL' '3307 进程身份错误'
Assert-Diagnostic ($authCalls -eq 0) '身份核对失败时不传递应用凭据'
$scenario = 'denied'
Assert-Statuses @(Get-DatabaseDiagnostic $mysql $probe) 'FAIL' '连接异常'
$scenario = ''
Assert-Statuses @(Get-DatabaseDiagnostic $mysql $probe) 'OK' '项目数据库身份和查询均正确'
Assert-Diagnostic ($authCalls -eq 2) '仅对已确认进程进行查询'

# 对照真实项目的只读入口配置，覆盖后端切换后的调试副本提示。
function Read-DiagnosticConfig([string]$Path) {
    if ($Path -like '*private.config.json') { return @{setting=@{urlCheck=($scenario -eq 'urlCheck')}} }
    return @{compileType='miniprogram'; appid=('wx'+'a'*16)}
}
Assert-Statuses @(Get-MiniDiagnostic 8081) 'OK' '本机默认模式'
Assert-Statuses @(Get-MiniDiagnostic 18081) 'WARN' '需打开备用端口调试副本'
$scenario = 'urlCheck'
Assert-Statuses @(Get-MiniDiagnostic 8081) 'WARN' '私有配置开启域名检查'
Assert-Statuses @(Get-DevToolsDiagnostic @() (Join-Path $PSScriptRoot 'absent/cli.bat')) 'FAIL' '微信 CLI 未找到'
Assert-Statuses @(Get-DevToolsDiagnostic @() $PSCommandPath) 'WARN' '已安装但工具未运行'
Write-Output "通过 $checks 项项目诊断断言"
