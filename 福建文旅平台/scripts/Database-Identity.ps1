# PID文件可能在恢复桌面会话后过期；只有进程参数与数据库自报路径均匹配时才能重新登记。
function Assert-ProjectDatabaseProcessIdentity {
    param(
        [int]$ListenerProcessId,
        [int]$Port,
        [string]$MySqlHome,
        [string]$DataRoot,
        [string]$PidFile
    )
    function Normalize-DatabasePath([string]$Value) {
        [IO.Path]::GetFullPath($Value.Replace('/','\')).TrimEnd('\')
    }
    function Get-DatabaseArgument([string]$CommandLine, [string]$Name) {
        $pattern='(?:^|\s)(?:"--'+[regex]::Escape($Name)+'=(?<outer>[^"]*)"|--'+[regex]::Escape($Name)+'="(?<inner>[^"]*)"|--'+[regex]::Escape($Name)+'=(?<bare>[^\s"]+))(?=\s|$)'
        $found=[regex]::Matches($CommandLine,$pattern)
        if ($found.Count -ne 1) { throw "无法确认数据库进程的$Name 参数，未更新进程记录。" }
        foreach ($group in @('outer','inner','bare')) {
            if ($found[0].Groups[$group].Success) { return $found[0].Groups[$group].Value }
        }
    }
    $dbProcess=Get-CimInstance Win32_Process -Filter "ProcessId=$ListenerProcessId" -ErrorAction Stop
    $expectedExe=Join-Path $MySqlHome 'bin/mysqld.exe'
    if (!$dbProcess.ExecutablePath -or (Normalize-DatabasePath $dbProcess.ExecutablePath) -ne (Normalize-DatabasePath $expectedExe)) {
        throw '数据库端口被其他进程占用，未更新进程记录。'
    }
    $commandLine=[string]$dbProcess.CommandLine
    if ($commandLine -notmatch '(?:^|\s)--no-defaults(?=\s|$)' -or
        (Get-DatabaseArgument $commandLine 'port') -ne [string]$Port -or
        (Get-DatabaseArgument $commandLine 'bind-address') -ne '127.0.0.1' -or
        (Normalize-DatabasePath (Get-DatabaseArgument $commandLine 'datadir')) -ne (Normalize-DatabasePath $DataRoot) -or
        (Normalize-DatabasePath (Get-DatabaseArgument $commandLine 'pid-file')) -ne (Normalize-DatabasePath $PidFile)) {
        throw '数据库进程参数与本项目不一致，未更新进程记录。'
    }
}

function Assert-ProjectDatabaseIdentity {
    param(
        [int]$ListenerProcessId,
        [int]$Port,
        [string]$MySqlHome,
        [string]$DataRoot,
        [string]$PidFile,
        [string]$DbPassword,
        [string]$PhysicalDataRoot=$DataRoot
    )
    Assert-ProjectDatabaseProcessIdentity -ListenerProcessId $ListenerProcessId -Port $Port -MySqlHome $MySqlHome -DataRoot $DataRoot -PidFile $PidFile
    function Normalize-DatabasePath([string]$Value) {
        [IO.Path]::GetFullPath($Value.Replace('/','\')).TrimEnd('\')
    }
    $previousPassword=$env:MYSQL_PWD
    try {
        $env:MYSQL_PWD=$DbPassword
        $identity=@(& (Join-Path $MySqlHome 'bin/mysql.exe') --no-defaults --no-login-paths --protocol=TCP --connect-timeout=5 -h 127.0.0.1 "--port=$Port" -u fujian_app --database=fujian_tourism --batch --raw --skip-column-names -e 'SELECT @@port,@@datadir,@@pid_file;' 2>$null)
        if ($LASTEXITCODE -ne 0 -or $identity.Count -ne 1) { throw '项目数据库账号或连接验证失败，未更新进程记录。' }
        $fields=([string]$identity[0]).Split("`t")
        if ($fields.Count -ne 3 -or $fields[0] -ne [string]$Port -or
            (Normalize-DatabasePath $fields[1]) -notin @((Normalize-DatabasePath $DataRoot),(Normalize-DatabasePath $PhysicalDataRoot)) -or
            (Normalize-DatabasePath $fields[2]) -ne (Normalize-DatabasePath $PidFile)) {
            throw '数据库自报路径与项目配置不一致，未更新进程记录。'
        }
    } finally { $env:MYSQL_PWD=$previousPassword }
}
