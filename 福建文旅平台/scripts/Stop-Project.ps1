. (Join-Path $PSScriptRoot 'Project-Common.ps1')
$projectLock=$null
try {
    $projectLock=Open-ProjectLock
    $script:projectState=Read-ProjectState
    # 端口被其他程序使用时保留它，不按进程名称批量结束Java、Node或MySQL。
    foreach ($name in @('lanScenic','admin','backend')) {
        $record=$script:projectState[$name]
        if ($record -and (Test-ProjectProcess $record)) {
            Write-Host "正在停止本项目$name……"
            Stop-ProjectProcess $name
        } else { Write-Host "$name 当前没有由启动器管理的运行进程。" }
    }
    if (Test-Path -LiteralPath (Join-Path $localRoot 'runtime.json')) {
        & $pwshPath -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'Stop-Database.ps1')
        if ($LASTEXITCODE -ne 0) { throw '项目数据库未能正常停止，请检查上方提示。' }
    }
    Write-Host '项目已停止，数据保留，系统3306服务未操作。'
} catch {
    Write-Host "停止失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($projectLock) { $projectLock.Dispose() }
}
