# 仅由服务端启动脚本加载。腾讯位置服务Key只保存在本机，不写入文档、日志或小程序代码。
$mapConfigFile=Join-Path (Split-Path -Parent $PSScriptRoot) '.local/map.json'
if (Test-Path -LiteralPath $mapConfigFile) {
    try { $mapConfig=Get-Content -LiteralPath $mapConfigFile -Raw -Encoding utf8 | ConvertFrom-Json }
    catch { throw '.local/map.json格式不正确，请检查JSON语法。' }
    if ($mapConfig.key) { $env:TENCENT_MAP_KEY=[string]$mapConfig.key }
    if ($mapConfig.timeoutMs) { $env:TENCENT_MAP_TIMEOUT_MS=[string]$mapConfig.timeoutMs }
}
if (!$env:TENCENT_MAP_KEY) { Write-Host '路线规划待配置：请在.local/map.json填写腾讯位置服务Key，然后重启项目。地图标注与讲解仍可用。' }
