# Deterministic fault injection against the actual post-listen launcher block.
# Network/process metadata and application authentication are fixtures; no server is contacted.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$sourceRoot=Split-Path -Parent $PSScriptRoot
$source=Get-Content -LiteralPath (Join-Path $sourceRoot 'scripts/Start-Database.ps1') -Raw -Encoding utf8
$offset=$source.IndexOf('$initialized = $location.Marker')
if ($offset -lt 0) { throw 'Startup ownership block not found.' }
$fixtureRoot=Join-Path $env:TEMP ('FujianStartupOwnership-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $fixtureRoot
$fixtureScript=Join-Path $fixtureRoot 'startup-block.ps1'
[IO.File]::WriteAllText($fixtureScript,$source.Substring($offset))
$identity=Get-Content -LiteralPath (Join-Path $sourceRoot 'scripts/Database-Identity.ps1') -Raw -Encoding utf8
$authenticationStub=@'
function Assert-ProjectDatabaseIdentity {
    param($ListenerProcessId,$Port,$MySqlHome,$DataRoot,$PidFile,$DbPassword,$PhysicalDataRoot)
    $global:FujianOwnershipAuthCalls++
    if ($global:FujianOwnershipAuthCalls -eq 1) { throw 'Fixture application account not available.' }
}
'@
[IO.File]::WriteAllText((Join-Path $fixtureRoot 'Database-Identity.ps1'),$identity+"`n"+$authenticationStub)
$mysql=Join-Path $fixtureRoot 'mysql-fixture.ps1'
[IO.File]::WriteAllText($mysql,'$input | Out-Null; Set-Content -LiteralPath $global:FujianOwnershipBootstrapFile -Value invoked; $global:LASTEXITCODE=0')
$results=@()
foreach ($case in @('foreign-pid','exited-child','wrong-executable','wrong-datadir','wrong-pidfile','wrong-port','wrong-bind','listener-changed','existing-auth-failure','reused-parent-pid','older-child','owned-child','owned-fresh')) {
    $port=43987; $MySqlHome=$fixtureRoot; $mysqlRuntime=$fixtureRoot; $dataRoot=Join-Path $fixtureRoot 'data'; $launchDataRoot=$dataRoot
    $location=[pscustomobject]@{Marker=(Join-Path $fixtureRoot ($case+'-marker'))}
    $config=[pscustomobject]@{dbPassword='fixture-only';rootPassword='fixture-only'}
    $didInitialize=$case -ne 'existing-auth-failure'
    $process=[pscustomobject]@{Id=42123;HasExited=($case -eq 'exited-child');StartTime=[datetime]'2026-10-27T16:00:00Z'}
    $process | Add-Member -MemberType ScriptMethod -Name Refresh -Value {}
    $global:FujianOwnershipAuthCalls=0; $global:FujianOwnershipListenerCalls=0; $global:FujianOwnershipBootstrapFile=Join-Path $fixtureRoot ($case+'-bootstrap')
    function Get-NetTCPConnection {
        param($State,$LocalPort)
        $global:FujianOwnershipListenerCalls++
        $other=$case -in @('foreign-pid','older-child','owned-child') -or ($case -eq 'listener-changed' -and $global:FujianOwnershipListenerCalls -ge 2)
        [pscustomobject]@{OwningProcess=$(if($other){43123}else{42123})}
    }
    function Get-CimInstance {
        param($ClassName,$Filter,$ErrorAction)
        $exe=Join-Path $MySqlHome 'bin/mysqld.exe'
        $data=$(if($case -eq 'wrong-datadir'){Join-Path $fixtureRoot 'foreign-data'}else{$dataRoot})
        $pidPath=$(if($case -eq 'wrong-pidfile'){Join-Path $fixtureRoot 'foreign.pid'}else{Join-Path $mysqlRuntime 'mysql.pid'})
        $bind=$(if($case -eq 'wrong-bind'){'0.0.0.0'}else{'127.0.0.1'})
        $processPort=$(if($case -eq 'wrong-port'){43988}else{$port})
        $isChild=$Filter -eq 'ProcessId=43123'
        $created=$process.StartTime
        if($case -eq 'reused-parent-pid'){$created=$created.AddMinutes(1)}
        if($isChild -and $case -eq 'older-child'){$created=$created.AddMinutes(-1)}
        [pscustomobject]@{ParentProcessId=$(if($isChild -and $case -ne 'foreign-pid'){42123}else{41123});CreationDate=$created;ExecutablePath=$(if($case -eq 'wrong-executable'){Join-Path $fixtureRoot 'other.exe'}else{$exe});CommandLine="`"$exe`" --no-defaults --port=$processPort --bind-address=$bind --datadir=`"$data`" --pid-file=`"$pidPath`""}
    }
    $failed=$false
    $failureMessage=$null
    try { $null=& $fixtureScript } catch { $failed=$true; $failureMessage=$_.Exception.Message }
    $bootstrap=Test-Path -LiteralPath $global:FujianOwnershipBootstrapFile
    $expected=$case -in @('owned-fresh','owned-child')
    $passed=($bootstrap -eq $expected) -and ($failed -ne $expected)
    if (!$expected) {
        $expectedFailure=switch ($case) {
            'foreign-pid' {'监听不属于本轮启动进程'}
            'exited-child' {'监听不属于本轮启动进程'}
            'reused-parent-pid' {'监听不属于本轮启动进程'}
            'older-child' {'监听不属于本轮启动进程'}
            'wrong-executable' {'端口被其他进程占用'}
            'listener-changed' {'监听已变化'}
            'existing-auth-failure' {'已有数据库的路径或账号验证失败'}
            default {'进程参数与本项目不一致'}
        }
        $passed=$passed -and !(Test-Path -LiteralPath $location.Marker) -and $failureMessage -match $expectedFailure
    }
    $results+=[pscustomobject]@{name=$case;passed=$passed;bootstrapInvoked=$bootstrap;rejected=$failed;failure=$failureMessage}
}
$results | ConvertTo-Json -Compress
if (@($results | Where-Object { !$_.passed }).Count) { exit 1 }
