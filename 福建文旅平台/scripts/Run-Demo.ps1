param([ValidateSet('serve','stop','reset')][string]$Command='serve',[switch]$NoBrowser,[switch]$Catalog)
$ErrorActionPreference='Stop'
$project=Split-Path -Parent $PSScriptRoot
$runtimePython=Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'
$python=$env:DEMO_PYTHON
if (!$python -and (Test-Path -LiteralPath $runtimePython)) { $python=$runtimePython }
if (!$python) { $python=(Get-Command python.exe -ErrorAction Stop).Source }
$arguments=@('-X','utf8',(Join-Path $PSScriptRoot 'demo_environment.py'),$Command)
if($NoBrowser){$arguments+='--no-browser'}
if($Catalog){$arguments+='--catalog'}
Push-Location $project
try { & $python @arguments; exit $LASTEXITCODE } finally { Pop-Location }
