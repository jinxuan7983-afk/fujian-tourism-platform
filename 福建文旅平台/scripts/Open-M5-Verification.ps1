param([Parameter(Mandatory)][string]$ProjectPath)
$ErrorActionPreference = 'Stop'
$expectedRoot = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $PSScriptRoot) '.local')).TrimEnd('\') + '\'
$resolvedProject = [IO.Path]::GetFullPath($ProjectPath)
if (!$resolvedProject.StartsWith($expectedRoot,[StringComparison]::OrdinalIgnoreCase)) { throw 'M5验收只允许打开本项目.local内的隔离副本。' }
& 'D:\Program Files\微信web开发者工具\cli.bat' auto --project $resolvedProject --auto-port 19425
exit $LASTEXITCODE
