param([Parameter(Mandatory)][string]$ReportPath)
$ErrorActionPreference='Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/Project-Common.ps1')
$script:fakeProcess=$null
# Narrow cmdlet substitute for identity boundaries; no processes are launched/stopped.
function Get-Process { param($Id,$ErrorAction) return $script:fakeProcess }
$checks=[Collections.Generic.List[object]]::new()
function Check-Identity([string]$Name,$Record,[bool]$Expected) {
    try { $actual=Test-ProjectProcess $Record; $checks.Add(@{name=$Name;passed=($actual -eq $Expected);actual=$actual;expected=$Expected}) }
    catch { $checks.Add(@{name=$Name;passed=$false;error=$_.Exception.GetType().FullName}) }
}
Check-Identity '缺少登记不是本项目进程' $null $false
Check-Identity '原PID已退出不是本项目进程' @{processId=11;startedAt='2026-10-24T00:00:00.0000000Z'} $false
$script:fakeProcess=[pscustomobject]@{StartTime=$null}
Check-Identity '启动时间不可读时拒绝归属且不抛空值异常' @{processId=11;startedAt='2026-10-24T00:00:00.0000000Z'} $false
$date=[datetime]::Parse('2026-10-24T00:00:00Z').ToUniversalTime()
$script:fakeProcess=[pscustomobject]@{StartTime=$date}
Check-Identity 'PID复用而启动时间不同则拒绝归属' @{processId=11;startedAt='2026-10-23T00:00:00.0000000Z'} $false
Check-Identity '同PID相同ISO启动时间可确认归属' @{processId=11;startedAt=$date.ToString('O')} $true
Check-Identity '新PowerShell自动转DateTime的登记仍可确认' @{processId=11;startedAt=$date} $true
$script:fakeProcess=New-Object psobject
$script:fakeProcess | Add-Member ScriptProperty StartTime { throw [UnauthorizedAccessException]::new('test inaccessible start time') }
Check-Identity '读取启动时间异常时拒绝归属且不传播异常' @{processId=11;startedAt=$date} $false
$report=@{at=[DateTimeOffset]::Now.ToString('O');scope='logic regression with Get-Process substitute; no service lifecycle or business claim';sourceSha256=(Get-FileHash -LiteralPath (Join-Path $projectRoot 'scripts/Project-Common.ps1') -Algorithm SHA256).Hash.ToLowerInvariant();testSha256=(Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant();checks=$checks.ToArray()}
$report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ReportPath -Encoding utf8
@{passed=@($checks | Where-Object passed).Count;total=$checks.Count;report=[IO.Path]::GetFileName($ReportPath)} | ConvertTo-Json -Compress
if (@($checks | Where-Object { !$_.passed }).Count) { exit 1 }
