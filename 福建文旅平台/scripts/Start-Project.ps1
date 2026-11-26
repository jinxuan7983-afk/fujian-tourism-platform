param(
    [switch]$NoBrowser,
    [switch]$Rebuild,
    [string]$MySqlHome,
    [string]$Maven,
    [string]$JavaHome,
    [string]$NodeHome
)
. (Join-Path $PSScriptRoot 'Project-Common.ps1')
$projectLock = $null
$startedNames = [Collections.Generic.List[string]]::new()
$startedDatabase = $false
$transcriptStarted = $false
try {
    $logRoot=Join-Path $localRoot 'logs'
    New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
    $launchLog=Join-Path $logRoot ("start-project-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'),$PID)
    Start-Transcript -Path $launchLog | Out-Null
    $transcriptStarted=$true
    Write-Host "启动记录：$launchLog"
    $projectLock = Open-ProjectLock
    $script:projectState = Read-ProjectState
    Assert-ProjectPort 'admin' 5173
    if (!(Test-ProjectProcess $script:projectState.admin) -and !(Test-ProjectLoopbackBind 5173)) {
        throw '管理后台端口 5173 无法绑定，请释放该端口后重试。'
    }
    $backendRunning = Test-ProjectProcess $script:projectState.backend
    if ($backendRunning) { Assert-ProjectPort 'backend' $script:projectState.backend.port }
    if ($Rebuild -and $backendRunning) { throw '后端正在运行，请先双击停止项目.bat，再使用-Rebuild重新构建。' }

    Write-Host '[1/4] 检查本地依赖……'
    if (!$JavaHome -and $env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin/java.exe'))) { $JavaHome=$env:JAVA_HOME }
    if (!$JavaHome) {
        $javaCommand=Get-Command java.exe -ErrorAction SilentlyContinue
        if ($javaCommand) { $JavaHome=Split-Path -Parent (Split-Path -Parent $javaCommand.Source) }
        elseif (Test-Path -LiteralPath 'D:/Program Files/Java/zulu-21/bin/java.exe') { $JavaHome='D:/Program Files/Java/zulu-21' }
    }
    if (!$JavaHome -or !(Test-Path -LiteralPath (Join-Path $JavaHome 'bin/java.exe'))) { throw '未找到JDK，请将Java加入PATH，或传入-JavaHome指定JDK目录。' }
    if (!$NodeHome) {
        $nodeCommand=Get-Command node.exe -ErrorAction SilentlyContinue
        if ($nodeCommand) { $NodeHome=Split-Path -Parent $nodeCommand.Source }
        elseif (Test-Path -LiteralPath 'D:/Program Files/nodejs/node.exe') { $NodeHome='D:/Program Files/nodejs' }
    }
    if (!$NodeHome -or !(Test-Path -LiteralPath (Join-Path $NodeHome 'node.exe'))) { throw '未找到Node.js，请加入PATH或传入-NodeHome。' }
    $env:JAVA_HOME=$JavaHome
    $env:PATH="$(Join-Path $JavaHome 'bin');$NodeHome;$env:PATH"
    $runtimeFile=Join-Path $localRoot 'runtime.json'
    if (!$MySqlHome -and (Test-Path -LiteralPath $runtimeFile)) { $MySqlHome=(Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json).mysqlHome }
    if (!$MySqlHome) { $MySqlHome='D:/Program Files/MySQL/MySQL Server 26.7' }
    if (!(Test-Path -LiteralPath (Join-Path $MySqlHome 'bin/mysqld.exe'))) { throw '未找到MySQL，请传入-MySqlHome指定其安装目录。' }
    $logRoot=Join-Path $localRoot 'logs'
    New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
    $backendRoot=Join-Path $projectRoot 'backend'
    $jarPath=Join-Path $backendRoot 'target/tourism-0.1.0.jar'
    $adminRoot=Join-Path $projectRoot 'admin'
    $vitePath=Join-Path $adminRoot 'node_modules/vite/bin/vite.js'
    if (!(Test-Path -LiteralPath $vitePath)) {
        Push-Location $adminRoot
        try {
            & (Join-Path $NodeHome 'npm.cmd') ci *> (Join-Path $logRoot 'npm-install.log')
            if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败，请查看.local/logs/npm-install.log。' }
        } finally { Pop-Location }
    }
    $needsBuild=$Rebuild -or !(Test-Path -LiteralPath $jarPath)
    if (!$needsBuild) {
        $jarTime=(Get-Item -LiteralPath $jarPath).LastWriteTimeUtc
        $sources=@(Get-ChildItem -LiteralPath (Join-Path $backendRoot 'src') -Recurse -File) + @(Get-Item -LiteralPath (Join-Path $backendRoot 'pom.xml'))
        if (@($sources | Where-Object LastWriteTimeUtc -GT $jarTime).Count) { Write-Host '检测到源码更新，日常启动使用已有运行包；需要构建新代码时，停止项目后使用-Rebuild。' }
    }
    if ($needsBuild -and !(Test-ProjectProcess $script:projectState.backend)) {
        if (!$Maven) {
            $mavenCommand=Get-Command mvn.cmd -ErrorAction SilentlyContinue
            $Maven=if ($mavenCommand) { $mavenCommand.Source } else { 'D:/Program Files/IntelliJ IDEA 2026.1.4/plugins/maven/lib/maven3/bin/mvn.cmd' }
        }
        if (!(Test-Path -LiteralPath $Maven)) { throw '需要构建后端，但未找到Maven，请传入-Maven指定mvn.cmd路径。' }
        Write-Host '正在构建后端，首次下载依赖可能需要几分钟……'
        Push-Location $backendRoot
        try {
            & $Maven -B verify *> (Join-Path $logRoot 'backend-build.log')
            if ($LASTEXITCODE -ne 0) { throw '后端构建失败，请查看.local/logs/backend-build.log。' }
        } finally { Pop-Location }
    } elseif ($needsBuild) { Write-Host '提示：源码已更新，当前复用运行中的后端；停止后再次启动将自动重建。' }

    Write-Host '[2/4] 启动独立项目数据库……'
    $dbPort=if (Test-Path -LiteralPath $runtimeFile) { [int](Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json).dbPort } else { 3307 }
    $hadDatabase=@(Get-PortListeners $dbPort).Count -gt 0
    & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Start-Database.ps1') -MySqlHome $MySqlHome
    if ($LASTEXITCODE -ne 0) { throw '项目数据库启动失败。' }
    $startedDatabase=!$hadDatabase
    $config=Get-Content -LiteralPath $runtimeFile -Raw -Encoding utf8 | ConvertFrom-Json

    Write-Host '[3/4] 启动后端并等待数据库连接就绪……'
    if (Test-ProjectProcess $script:projectState.backend) {
        $backendPort = [int]$script:projectState.backend.port
        Write-Host '复用已运行的本项目后端。'
    } else {
        $backendPort = Select-ProjectBackendPort
        if ($backendPort -ne 8081) { Write-Host "后端端口 8081 无法绑定，本次改用 $backendPort。" }
        $env:DB_URL="jdbc:mysql://127.0.0.1:$($config.dbPort)/fujian_tourism?connectionTimeZone=%2B08:00&forceConnectionTimeZoneToSession=true&characterEncoding=UTF-8"
        $env:DB_USER='fujian_app';$env:DB_PASSWORD=$config.dbPassword
        $env:MEDIA_SECRET=$config.mediaSecret;$env:MEDIA_DIR=Join-Path $localRoot 'media'
        $env:BOOTSTRAP_ADMIN=$config.adminUser;$env:BOOTSTRAP_PASSWORD=$config.adminPassword
        $env:SERVER_ADDRESS='127.0.0.1';$env:SERVER_PORT=[string]$backendPort
        . (Join-Path $PSScriptRoot 'Load-WechatConfig.ps1')
        . (Join-Path $PSScriptRoot 'Load-OrderConfig.ps1')
        . (Join-Path $PSScriptRoot 'Load-MapConfig.ps1')
        $process=Start-Process -FilePath (Join-Path $JavaHome 'bin/java.exe') -ArgumentList @('-jar',"`"$jarPath`"") -WorkingDirectory $backendRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logRoot 'backend.out.log') -RedirectStandardError (Join-Path $logRoot 'backend.err.log') -PassThru
        Register-ProjectProcess 'backend' $process $backendPort
        $startedNames.Add('backend')
    }
    $backendOrigin = "http://127.0.0.1:$backendPort"
    Wait-ProjectService 'backend' "$backendOrigin/actuator/health" 90 -Backend
    Assert-ProjectPort 'backend' $backendPort

    Write-Host '[4/4] 启动管理后台……'
    $adminRecord = $script:projectState.admin
    if ((Test-ProjectProcess $adminRecord) -and ($adminRecord.upstreamPort ?? 8081) -ne $backendPort) {
        Write-Host '后端端口已切换，重新启动本项目管理后台以更新代理。'
        Stop-ProjectProcess 'admin'
    }
    if (!(Test-ProjectProcess $script:projectState.admin)) {
        $env:TOURISM_API_PROXY = $backendOrigin
        $process=Start-Process -FilePath (Join-Path $NodeHome 'node.exe') -ArgumentList @("`"$vitePath`"",'--host','127.0.0.1','--port','5173','--strictPort') -WorkingDirectory $adminRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logRoot 'admin.out.log') -RedirectStandardError (Join-Path $logRoot 'admin.err.log') -PassThru
        Register-ProjectProcess 'admin' $process 5173 $backendPort
        $startedNames.Add('admin')
    } else { Write-Host '复用已运行的本项目管理后台。' }
    Wait-ProjectService 'admin' 'http://127.0.0.1:5173/' 30
    Assert-ProjectPort 'admin' 5173
    Write-Host "启动成功：http://127.0.0.1:5173/`n后端：$backendOrigin`n账号：$($config.adminUser)；初始密码见.local/runtime.json的adminPassword字段。`n日志：$logRoot`n退出时双击停止项目.bat。关闭本窗口不会停止服务。"
    if (!$NoBrowser) {
        try { Start-Process 'http://127.0.0.1:5173/' }
        catch { Write-Warning '服务已就绪，但未能打开默认浏览器，请手动访问http://127.0.0.1:5173/。' }
    }
} catch {
    Write-Host "启动失败：$($_.Exception.Message)" -ForegroundColor Red
    # 只回收本轮新启动的组件，不打断启动前已有的项目服务。
    foreach ($name in @($startedNames.ToArray()) | Sort-Object -Descending) { try { Stop-ProjectProcess $name } catch { Write-Warning "请使用停止项目.bat检查$name。" } }
    if ($startedDatabase) {
        try { & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Stop-Database.ps1') }
        catch { Write-Warning '本轮数据库未确认停止，已保留进程和数据，请检查停止项目.bat。' }
    }
    exit 1
} finally {
    if ($projectLock) { $projectLock.Dispose() }
    if ($transcriptStarted) { Stop-Transcript | Out-Null }
}
