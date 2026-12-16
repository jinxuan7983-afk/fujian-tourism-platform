# 仅采集本机状态。不要加载 Project-Common.ps1，它在导入时会创建 .local 目录。
param(
    [switch]$Json,
    [string]$Cli = 'D:/Program Files/微信web开发者工具/cli.bat'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'Database-Location.ps1')
. (Join-Path $PSScriptRoot 'Database-Identity.ps1')
. (Join-Path $PSScriptRoot 'Backend-Build.ps1')

function New-DiagnosticRow([string]$Name, [string]$Status, [string]$Message) {
    [pscustomobject]@{ name=$Name; status=$Status; message=$Message }
}

function Read-DiagnosticConfig([string]$Path) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    $value = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
    if ($value -isnot [Collections.IDictionary]) { throw '配置格式错误' }
    return $value
}

function Test-ManagedListener($Listeners, $Record, [int]$Port, [string]$ProcessName) {
    if (!$Record -or $Record.port -ne $Port -or !$Listeners.Count) { return $false }
    try {
        $process = Get-Process -Id ([int]$Record.processId) -ErrorAction Stop
        $stamp = if ($Record.startedAt -is [datetime]) { $Record.startedAt.ToUniversalTime().ToString('O') } else { [string]$Record.startedAt }
        if ($process.ProcessName -ne $ProcessName -or $process.StartTime.ToUniversalTime().ToString('O') -ne $stamp) { return $false }
        foreach ($listener in $Listeners) {
            if ($listener.LocalAddress -ne '127.0.0.1' -or $listener.OwningProcess -ne $process.Id) { return $false }
        }
        return $true
    } catch { return $false }
}

function Get-DatabaseDiagnostic($Listeners, $Config) {
    if (!$Config) { return New-DiagnosticRow '项目数据库' FAIL '本地配置不存在或无法读取。首次使用请双击启动项目.bat；已有数据库请先核对原配置。' }
    if ($Config.dbPort -ne 3307) { return New-DiagnosticRow '项目数据库' FAIL '项目配置端口与约定的 3307 不符，先核对 .local/runtime.json 中的 dbPort。未连接其他端口。' }
    if (!$Listeners.Count) { return New-DiagnosticRow '项目数据库' FAIL '3307 未监听。请运行启动项目.bat，若失败，请检查数据库目录及启动记录。' }
    if ($Listeners.Count -ne 1 -or $Listeners[0].LocalAddress -ne '127.0.0.1') {
        return New-DiagnosticRow '项目数据库' FAIL '3307 存在非项目绑定或多个监听，请核实端口归属。未发送数据库凭据。'
    }
    try {
        $location = Resolve-ProjectDatabaseLocation -ProjectRoot $root -ConfiguredDataRoot $Config.mysqlDataRoot -ConfiguredRuntime $Config.mysqlRuntime
        Assert-DatabaseLaunchPath $location
        $pidFile = Join-Path $location.Runtime 'mysql.pid'
        $arguments = @{
            ListenerProcessId=$Listeners[0].OwningProcess; Port=3307; MySqlHome=$Config.mysqlHome
            DataRoot=$location.LaunchDataRoot; PidFile=$pidFile
        }
        Assert-ProjectDatabaseProcessIdentity @arguments
    } catch {
        return New-DiagnosticRow '项目数据库' FAIL '无法确认 3307 的进程和数据目录属于本项目。请核对 MySQL 路径、数据库目录和端口占用，未发送数据库凭据。'
    }
    try {
        # 沿用启动器的二次身份检查和只读 SELECT，不改写 PID、标记文件或数据库。
        if (!$Config.dbPassword) { throw '配置缺失' }
        Assert-ProjectDatabaseIdentity @arguments -PhysicalDataRoot $location.DataRoot -DbPassword $Config.dbPassword
    } catch {
        return New-DiagnosticRow '项目数据库' FAIL '3307 正在监听，但应用账号连接或库目录校验失败。请检查本机数据库配置与同批备份是否一致。'
    }
    return New-DiagnosticRow '项目数据库' OK 'MySQL 3307 进程、数据目录和应用账号只读查询均正常。'
}

function Test-ProjectEndpoint([int]$Port, [ValidateSet('health','admin','spots')] [string]$Kind) {
    # 只访问已验证归属的本地服务，不走系统代理、不跟随重定向，不输出响应内容。
    $paths = @{ health='/actuator/health'; admin='/'; spots='/api/v1/spots?page=1&size=1' }
    try {
        $response = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}{1}" -f $Port,$paths[$Kind]) -TimeoutSec 4 -NoProxy -MaximumRedirection 0
        if ($response.StatusCode -ne 200) { return $false }
        if ($Kind -eq 'admin') { return $response.Content.Contains('id="app"') -and $response.Content.Contains('/src/main.js') }
        # 部分 PowerShell 版本把 Spring Actuator 的 vendor+json 返回为字节数组。
        $payload = $response.Content
        if ($payload -is [byte[]]) { $payload = [Text.Encoding]::UTF8.GetString($payload) }
        $body = $payload | ConvertFrom-Json -AsHashtable
        if ($Kind -eq 'health') { return $body.status -ceq 'UP' }
        return $body.code -ceq 'OK' -and $body.data.items -is [array] -and $null -ne $body.data.total
    } catch { return $false }
}

function Get-ServiceDiagnostics($Listeners, $State, [int]$BackendPort) {
    $backend = @($Listeners | Where-Object LocalPort -eq $BackendPort)
    $admin = @($Listeners | Where-Object LocalPort -eq 5173)
    $validBackend = Test-ManagedListener $backend $State.backend $BackendPort 'java'
    $validAdmin = Test-ManagedListener $admin $State.admin 5173 'node'
    if (!$backend.Count) {
        New-DiagnosticRow '后端' FAIL "端口 $BackendPort 未监听。请双击启动项目.bat，若启动失败请检查 .local/logs/backend.out.log。"
    } elseif (!$validBackend) {
        New-DiagnosticRow '后端' FAIL "端口 $BackendPort 正在使用，但与项目进程记录不符。请核对占用者和启动记录。"
    } elseif (!(Test-ProjectEndpoint $BackendPort health)) {
        New-DiagnosticRow '后端' FAIL "端口 $BackendPort 进程已登记，健康检查尚未返回 UP。请稍后重试并检查后端日志。"
    } elseif (!(Test-ProjectEndpoint $BackendPort spots)) {
        New-DiagnosticRow '后端' FAIL "端口 $BackendPort 健康检查通过，但景点列表请求失败。请检查后端日志和数据库迁移。"
    } else {
        New-DiagnosticRow '后端' OK "端口 $BackendPort 健康检查为 UP，景点列表接口可用。"
    }

    if (!$admin.Count) {
        New-DiagnosticRow '管理后台' FAIL '5173 未监听。请双击启动项目.bat，检查 Node.js 和后台依赖。'
    } elseif (!$validAdmin) {
        New-DiagnosticRow '管理后台' FAIL '5173 被未登记的进程占用或绑定不符合项目配置，请核对占用者。'
    } elseif (!(Test-ProjectEndpoint 5173 admin)) {
        New-DiagnosticRow '管理后台' FAIL '5173 未返回本项目管理页面。请检查 .local/logs/admin.err.log。'
    } else {
        New-DiagnosticRow '管理后台' OK '本地管理页面可访问，地址 http://127.0.0.1:5173/ 。'
    }

    if (!$validBackend -or !$validAdmin) {
        New-DiagnosticRow '后台代理' SKIP '后端或管理后台未确认归属，已跳过代理请求。请先处理上述服务。'
    } elseif (($State.admin.upstreamPort ?? 8081) -ne $BackendPort) {
        New-DiagnosticRow '后台代理' FAIL '后台登记的代理目标与本次后端端口不一致。请双击启动项目.bat 更新代理。'
    } elseif (!(Test-ProjectEndpoint 5173 health) -or !(Test-ProjectEndpoint 5173 spots)) {
        New-DiagnosticRow '后台代理' FAIL '经 5173 转发的健康检查或景点列表请求失败。请检查 Vite 代理及后端状态。'
    } else {
        New-DiagnosticRow '后台代理' OK "5173 转发到 $BackendPort，健康检查和景点列表均可用。"
    }
}

function Get-BuildDiagnostic {
    try {
        $backend = Join-Path $root 'backend'
        if (Test-BackendBuild (Join-Path $backend 'target/tourism-0.1.0.jar') (Get-BackendSourceDigest $backend)) {
            return New-DiagnosticRow '后端构建' OK '本机构建包校验通过。'
        }
    } catch { }
    return New-DiagnosticRow '后端构建' WARN '构建包缺失或与源码不一致。下次先双击停止项目.bat，再双击启动项目.bat 自动构建。'
}

function Get-MiniDiagnostic([int]$BackendPort) {
    try {
        $mini = Join-Path $root 'miniprogram'
        $config = Read-DiagnosticConfig (Join-Path $mini 'project.config.json')
        $private = Read-DiagnosticConfig (Join-Path $mini 'project.private.config.json')
        if ($config.compileType -ne 'miniprogram' -or $config.appid -notmatch '^wx[a-f0-9]{16}$') {
            return New-DiagnosticRow '小程序配置' FAIL '请核对 miniprogram/project.config.json 的项目类型和小程序 AppID。'
        }
        # 不执行 JavaScript，也不向配置文件里的自定义地址发请求。
        $app = [IO.File]::ReadAllText((Join-Path $mini 'app.js'))
        $deployment = [IO.File]::ReadAllText((Join-Path $mini 'utils/deployment.js'))
        $localMode = $deployment -match '(?m)^\s*module\.exports\s*=\s*\{\s*mode\s*:\s*[''"]local[''"]\s*,\s*apiBase\s*:\s*[''"][''"]'
        $defaultApi = $app -match 'createRuntime\(\s*deployment\s*,\s*[''"]http://127\.0\.0\.1:8081/api/v1[''"]\s*\)'
        if (!$localMode -or !$defaultApi) {
            return New-DiagnosticRow '小程序配置' FAIL '主项目未识别到默认本地接口。请核对 utils/deployment.js 的 local 模式、空 apiBase 及 app.js 的 8081 地址。'
        }
        if (($private.setting.urlCheck ?? $config.setting.urlCheck) -ne $false) {
            return New-DiagnosticRow '小程序配置' WARN '开发者工具可能拦截本地 HTTP。请核对本地调试的域名校验设置。'
        }
        if ($BackendPort -eq 18081) {
            return New-DiagnosticRow '小程序配置' WARN '本次使用备用端口 18081。请双击启动小程序.bat 打开对应副本，直接打开主目录仍指向 8081。'
        }
        return New-DiagnosticRow '小程序配置' OK '主目录使用本地模式和 8081 接口。手机 USB 调试请双击启动真机调试.bat。'
    } catch {
        return New-DiagnosticRow '小程序配置' FAIL '无法读取小程序配置或入口文件。请核对 miniprogram 目录和 JSON 语法。'
    }
}

function Get-DevToolsDiagnostic($Listeners, [string]$CliPath) {
    try {
        if (!(Test-Path -LiteralPath $CliPath -PathType Leaf)) {
            return New-DiagnosticRow '微信开发者工具' FAIL '启动器未找到 cli.bat。请核对安装位置，或运行一键诊断.bat -Cli "实际安装目录\cli.bat"。'
        }
        $exe = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $CliPath) '微信开发者工具.exe'))
        $processes = @(Get-Process -Name '微信开发者工具' -ErrorAction SilentlyContinue | Where-Object Path -eq $exe)
        if (!$processes.Count) {
            return New-DiagnosticRow '微信开发者工具' WARN '已找到 CLI，工具未运行。请双击启动小程序.bat 后检查登录状态。'
        }
        # 不调用可能启动工具的 CLI。只检查本机服务端口标记与工具进程的监听是否匹配。
        $ports = @($Listeners | Where-Object OwningProcess -in $processes.Id | Select-Object -ExpandProperty LocalPort)
        $pattern = Join-Path $env:LOCALAPPDATA '微信开发者工具/User Data/*/Default/.ide'
        foreach ($marker in Get-Item -Path $pattern -Force -ErrorAction SilentlyContinue) {
            if ($marker.Length -gt 16) { continue }
            $value = [IO.File]::ReadAllText($marker.FullName).Trim()
            if ($value -match '^[1-9]\d{0,4}$' -and [int]$value -in $ports) {
                return New-DiagnosticRow '微信开发者工具' OK '工具正在运行，服务端口标记与监听匹配。未检查扫码登录或真机连接。'
            }
        }
        return New-DiagnosticRow '微信开发者工具' WARN '工具已运行，未确认服务端口监听。请核对设置中的安全设置和服务端口。'
    } catch {
        return New-DiagnosticRow '微信开发者工具' WARN '未能读取工具状态。请检查安装目录、设置中的服务端口及登录状态。'
    }
}

function Get-ProjectDiagnostics {
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop)
    $runtime = $null
    try { $runtime = Read-DiagnosticConfig (Join-Path $root '.local/runtime.json') } catch { }
    $state = @{}
    try { $state = (Read-DiagnosticConfig (Join-Path $root '.local/project-processes.json')) ?? @{} }
    catch { New-DiagnosticRow '进程记录' FAIL '无法解析 .local/project-processes.json。请核对启动记录，不要手动结束未知进程。' }
    $backendPort = if ($state.backend.port -eq 18081) { 18081 } else { 8081 }
    Get-DatabaseDiagnostic @($listeners | Where-Object LocalPort -eq 3307) $runtime
    Get-ServiceDiagnostics $listeners $state $backendPort
    Get-BuildDiagnostic
    Get-MiniDiagnostic $backendPort
    Get-DevToolsDiagnostic $listeners $Cli
}

if ($MyInvocation.InvocationName -ne '.') {
    $code = 0
    try {
        $rows = @(Get-ProjectDiagnostics)
        if ('FAIL' -in $rows.status) { $code = 1 }
    } catch {
        $rows = @(New-DiagnosticRow '诊断' FAIL '无法完成状态采集。请使用 Windows PowerShell 7 环境并检查读取本机端口的权限。')
        $code = 2
    }
    if ($Json) {
        [pscustomobject]@{ exitCode=$code; checks=$rows } | ConvertTo-Json -Depth 4
    } else {
        Write-Host '福建文旅平台 · 本机运行诊断'
        Write-Host '本次只读检查，不启动或停止服务，不保存报告。'
        $labels = @{ OK='正常'; FAIL='异常'; WARN='提醒'; SKIP='跳过' }
        $colors = @{ OK='Green'; FAIL='Red'; WARN='Yellow'; SKIP='Gray' }
        foreach ($row in $rows) {
            Write-Host ("[{0}] {1}  {2}" -f $labels[$row.status],$row.name,$row.message) -ForegroundColor $colors[$row.status]
        }
        $failures = @($rows | Where-Object status -eq 'FAIL').Count
        $warnings = @($rows | Where-Object status -eq 'WARN').Count
        Write-Host "共 $($rows.Count) 项，异常 $failures 项，提醒 $warnings 项。"
    }
    exit $code
}
