# 只生成当前本地主项目的私有备份连接，不停止服务、不改运行配置或数据库。
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$localRoot = Join-Path $projectRoot '.local'
$runtimePath = Join-Path $localRoot 'runtime.json'
function Assert-PlainBackupPath([string]$Path) {
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
        try { $attributes = [IO.File]::GetAttributes($current) }
        catch [IO.FileNotFoundException] { $attributes = 0 }
        catch [IO.DirectoryNotFoundException] { $attributes = 0 }
        if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw '备份配置路径包含链接或junction，拒绝读写。'
        }
        $parent = [IO.Directory]::GetParent($current)
        $current = if ($parent) { $parent.FullName } else { $null }
    }
}
try {
    Assert-PlainBackupPath $runtimePath
    $config = Get-Content -LiteralPath $runtimePath -Raw -Encoding utf8 | ConvertFrom-Json
    if ($config.dbPort -ne 3307) { throw '当前配置不是本项目独立3307实例。' }
    $files = [ordered]@{}
    foreach ($name in @('runtime.json','order-keys.json','wechat.json','map.json')) {
        $path = Join-Path $localRoot $name
        Assert-PlainBackupPath $path
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw '同批配置缺失，不生成替代密钥。' }
        $files[$name] = $path
    }
    $profile = [ordered]@{
        mysqlHome = $config.mysqlHome; mysqlDataRoot = $config.mysqlDataRoot
        dbPort = 3307; dbUser = 'fujian_app'; dbPassword = $config.dbPassword
        schema = 'fujian_tourism'; backendPort = 8081
        mediaDir = (Join-Path $localRoot 'media'); configFiles = $files
    }
    $directory = Join-Path $localRoot 'backup-profiles'
    Assert-PlainBackupPath $directory
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    Assert-PlainBackupPath $directory
    $targetPath = Join-Path $directory ('profile-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8) + '.json')
    Assert-PlainBackupPath $targetPath
    $stream = [IO.File]::Open($targetPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $writer = [IO.StreamWriter]::new($stream, [Text.UTF8Encoding]::new($false))
        try { $writer.Write(($profile | ConvertTo-Json -Depth 8)) } finally { $writer.Dispose() }
    } finally { $stream.Dispose() }
    Write-Output $targetPath
} catch {
    Write-Error '未能生成备份连接，请检查本机配置；未输出密码或密钥，原配置未修改。'
    exit 1
}
