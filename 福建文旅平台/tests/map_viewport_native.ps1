param(
    [string]$Cli = 'D:\Program Files\微信web开发者工具\wechatide.cmd'
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$project = Join-Path $projectRoot 'miniprogram'
$runId = (Get-Date -Format 'yyyyMMddTHHmmsszzz').Replace(':', '')
$privateDir = Join-Path $projectRoot ".local\map-viewport-$runId"
$reportFile = Join-Path $projectRoot "验收记录\M6_导览地图视野_原生_$runId.json"
if (Test-Path -LiteralPath $reportFile) { throw 'Report already exists' }
New-Item -ItemType Directory -Path $privateDir -Force | Out-Null
$report = [ordered]@{
    at = (Get-Date).ToString('o'); runId = $runId; complete = $false
    scope = 'Windows simulator; native map and real local route service; coordinate events use automation trigger, not physical map gestures. CLI console observation does not guarantee capture of every render-layer error. No phone or padding acceptance.'
    sources = [ordered]@{}; checks = @(); screenshots = @()
}
foreach ($relative in @('miniprogram/pages/map/index.js', 'miniprogram/pages/map/index.wxml', 'miniprogram/utils/map.js', 'tests/map_viewport_native.ps1')) {
    $report.sources[$relative] = (Get-FileHash -LiteralPath (Join-Path $projectRoot $relative) -Algorithm SHA256).Hash.ToLower()
}
$script:callNumber = 0
function Save-Report { $report | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $reportFile -Encoding utf8 }
function Invoke-Ide([string]$Tool, [string[]]$ToolArgs) {
    $script:callNumber++
    $lines = & $Cli -c Codex $Tool --project $project @ToolArgs 2>&1
    $exitCode = $LASTEXITCODE
    $raw = ($lines | Out-String)
    $raw | Set-Content -LiteralPath (Join-Path $privateDir ("{0:D3}-{1}.log" -f $script:callNumber, $Tool)) -Encoding utf8
    if ($exitCode -ne 0 -or $raw.IndexOf('{') -lt 0) { throw "$Tool process failed: $exitCode" }
    $value = $raw.Substring($raw.IndexOf('{')) | ConvertFrom-Json
    if (!$value.ok -or $value.result.success -eq $false) { throw "$Tool failed: $($value.message)" }
    return $value.result
}
function Check([string]$Name, [bool]$Passed, $Evidence) {
    $report.checks += [ordered]@{ name = $Name; passed = $Passed; evidence = $Evidence }
    Save-Report
    if (!$Passed) { throw $Name }
}
function State { return (Invoke-Ide 'automation_page_action' @('--action', 'getData', '--wait-for-selector', '#tour-map')).data }
function Tap([string]$Selector) { Invoke-Ide 'automation_element_action' @('--action', 'tap', '--selector', $Selector, '--wait-for-selector', $Selector) | Out-Null }
function Call([string]$Method) {
    if ($Method -notin @('clearOrigin', 'clearTarget', 'clearKeyword', 'fitSpots', 'fitRoute', 'backToSpot')) { throw 'Unexpected map method' }
    # Read the current page each time; the IDE callMethod wrapper can retain an old objectId after compilation.
    $fn = "function(){return getCurrentPages().slice(-1)[0].$Method()}"
    Invoke-Ide 'automation_evaluate' @('--fn-source', $fn) | Out-Null
}
function Point([double]$Lat, [double]$Lng) {
    $detailFile = Join-Path $privateDir 'tap.json'
    @{latitude = $Lat; longitude = $Lng} | ConvertTo-Json | Set-Content -LiteralPath $detailFile -Encoding utf8
    Invoke-Ide 'automation_element_action' @('--action', 'trigger', '--selector', '#tour-map', '--type', 'tap', '--detail-file', $detailFile) | Out-Null
}
function Region {
    $fn = "function(){var p=getCurrentPages().slice(-1)[0];return new Promise(function(resolve){wx.createMapContext('tour-map',p).getRegion({success:function(r){resolve({ok:true,region:r})},fail:function(e){resolve({ok:false,error:e.errMsg})}})})}"
    $result = (Invoke-Ide 'automation_evaluate' @('--fn-source', $fn)).result.result
    if (!$result.ok) { throw 'Native map region unavailable' }
    return $result.region
}
function Camera {
    $fn = "function(){var p=getCurrentPages().slice(-1)[0],m=wx.createMapContext('tour-map',p);return Promise.all([new Promise(function(resolve){m.getCenterLocation({success:resolve,fail:resolve})}),new Promise(function(resolve){m.getScale({success:resolve,fail:resolve})})])}"
    return (Invoke-Ide 'automation_evaluate' @('--fn-source', $fn)).result.result
}
function Contains($Bounds, $Points) {
    foreach ($point in $Points) {
        if ($point.latitude -lt $Bounds.southwest.latitude -or $point.latitude -gt $Bounds.northeast.latitude -or
            $point.longitude -lt $Bounds.southwest.longitude -or $point.longitude -gt $Bounds.northeast.longitude) { return $false }
    }
    return $true
}
function Shot([string]$Name) {
    $filename = "M6_导览地图_${Name}_$runId.jpg"
    $fullPath = Join-Path $projectRoot "验收记录\$filename"
    Invoke-Ide 'simulator_screenshot' @('--path', $fullPath, '--wait-for-selector', '#tour-map') | Out-Null
    $report.screenshots += @{file = $filename; sha256 = (Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash.ToLower()}
    Save-Report
}
try {
    $deadline = (Get-Date).AddSeconds(30)
    do { $state = State; if (!$state.loading) { break }; Start-Sleep -Milliseconds 250 } while ((Get-Date) -lt $deadline)
    Check 'live map has valid loaded spots' (!$state.loading -and !$state.error -and $state.spots.Count -gt 1) @{spots = $state.spots.Count}
    $runtimeFn = 'function(){var s=wx.getSystemInfoSync();return {SDKVersion:s.SDKVersion,platform:s.platform,version:s.version,system:s.system,model:s.model}}'
    $report.runtime = (Invoke-Ide 'automation_evaluate' @('--fn-source', $runtimeFn)).result.result
    $report.consoleBefore = Invoke-Ide 'get_simulator_console' @('--command', 'grep -i error')
    Call 'clearOrigin'; Call 'clearTarget'; Call 'fitSpots'
    $state = State; $bounds = Region
    Check 'native initial overview contains all spots' (Contains $bounds $state.spots) $bounds
    Shot '全部景点'
    $overview = $state
    Point 26.081 119.294
    $state = State
    Check 'ordinary coordinate event preserves overview and leaves origin empty' (!$state.origin -and !$state.pickingOrigin -and $state.latitude -eq $overview.latitude -and $state.longitude -eq $overview.longitude -and $state.scale -eq $overview.scale) $null
    Tap '.map-toolbar .tool-button'; Point 26.081 119.294
    $state = State
    Check 'explicit first selection sets origin and valid center' ($state.origin.latitude -eq 26.081 -and $state.latitude -eq 26.081 -and $state.longitude -eq 119.294 -and $state.scale -eq 14 -and !$state.pickingOrigin) $state.origin
    Check 'native region remains readable after first point' (Contains (Region) @($state.origin)) $null
    Tap '.choose-origin'; Point 26.0806 119.2965
    $state = State
    Check 'explicit reselect updates origin' ($state.origin.latitude -eq 26.0806 -and !$state.pickingOrigin) $state.origin
    Point 26.12 119.32
    Check 'ordinary coordinate event preserves confirmed origin' ((State).origin.latitude -eq 26.0806) $null
    $keyword = '福州西湖公园'
    Invoke-Ide 'automation_element_action' @('--action', 'input', '--selector', '.spot-search-input', '--value', $keyword) | Out-Null
    Tap '.spot-chip'
    $state = State
    Check 'rendered destination chip selects the expected public spot' ($state.target.name -eq $keyword) @{id = $state.target.id; name = $state.target.name}
    Tap 'button.primary'
    $deadline = (Get-Date).AddSeconds(45)
    do { $state = State; if (!$state.planning) { break }; Start-Sleep -Milliseconds 250 } while ((Get-Date) -lt $deadline)
    Check 'real walking route succeeds' (!!$state.route -and !$state.routeError -and $state.route.points.Count -gt 1) @{provider = $state.route.provider; error = $state.routeError; points = $state.route.points.Count}
    $bounds = Region
    Check 'native route view contains complete route and endpoints' (Contains $bounds (@($state.route.points) + @($state.origin, $state.target))) $bounds
    Shot '路线全程'
    Call 'backToSpot'
    $state = State
    Check 'single destination focus keeps route and valid center' (!!$state.route -and $state.latitude -eq $state.target.latitude -and $state.longitude -eq $state.target.longitude) $null
    $camera = Camera
    Check 'native camera really returns to destination at scale 14' ([math]::Abs($camera[0].latitude - $state.target.latitude) -lt 0.00001 -and [math]::Abs($camera[0].longitude - $state.target.longitude) -lt 0.00001 -and [math]::Abs($camera[1].scale - 14) -lt 0.01) $camera
    Call 'fitRoute'
    Check 'returning to full route restores native bounds' (Contains (Region) (@($state.route.points) + @($state.origin, $state.target))) $null
    Call 'clearOrigin'; Call 'clearTarget'; Call 'clearKeyword'; Call 'fitSpots'
    $state = State
    Check 'clearing endpoints restores browseable overview' (!$state.origin -and !$state.target -and !$state.route -and (Contains (Region) $state.spots)) $null
    $report.consoleAfter = Invoke-Ide 'get_simulator_console' @('--command', 'grep -i error')
    $consoleText = $report.consoleAfter | ConvertTo-Json -Depth 30
    Check 'CLI error buffer contains no lat or exparser errors' ($consoleText -notmatch 'exparserScriptError|reading.*lat|getNorth|pointsChanged') $null
    $report.complete = $true
} catch {
    $report.failure = $_.Exception.Message
    throw
} finally { Save-Report }
Write-Output "Passed $($report.checks.Count) native checks: $reportFile"
