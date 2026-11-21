param(
    [Parameter(Mandatory)][string]$ProjectPath,
    [switch]$AutoPortCompat,
    [string]$CliRoot = 'D:/Program Files/微信web开发者工具',
    [ValidateRange(1, 65535)][int]$IdePort = 27669
)
$ErrorActionPreference = 'Stop'
$localRoot = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $PSScriptRoot) '.local')).TrimEnd('\', '/')
$resolvedProject = [IO.Path]::GetFullPath($ProjectPath).TrimEnd('\', '/')
if (!$resolvedProject.StartsWith($localRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'T37 验收只允许打开本项目 .local 内的隔离副本。'
}
for ($directory = $resolvedProject; ; $directory = [IO.Path]::GetDirectoryName($directory)) {
    $item = Get-Item -LiteralPath $directory -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'T37 隔离副本及上级目录必须是实际目录。'
    }
    if ($directory -eq $localRoot) { break }
}
$config = Get-Item -LiteralPath (Join-Path $resolvedProject 'project.config.json') -Force
if ($config.PSIsContainer -or ($config.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'T37 隔离副本必须含普通的 project.config.json 文件。'
}

if (!$AutoPortCompat) {
    & (Join-Path $CliRoot 'cli.bat') auto --project $resolvedProject --auto-port 19427
    exit $LASTEXITCODE
}

$bootstrap = Join-Path $PSScriptRoot 'WechatDevToolsAuto.cjs'
$vendor = Join-Path $CliRoot 'resources/app.asar.unpacked/js/common/cli/index.js'
$electron = Join-Path $CliRoot '微信开发者工具.exe'
$electronMode = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
try {
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', '1', 'Process')
    & $electron -e 'require(process.argv[1])' $bootstrap $vendor '1' auto --project $resolvedProject --auto-port 19427 --port "$IdePort" --lang zh
    $code = $LASTEXITCODE
} finally {
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $electronMode, 'Process')
}
exit $code
