function Get-BackendSourceDigest([string]$BackendRoot) {
    $src = Join-Path $BackendRoot 'src/main'
    $pom = Join-Path $BackendRoot 'pom.xml'
    if (!(Test-Path -LiteralPath $src) -or !(Test-Path -LiteralPath $pom)) { return }
    $files = @(Get-ChildItem -LiteralPath $src -File -Recurse | Sort-Object FullName) + @(Get-Item -LiteralPath $pom)
    $hash = [Security.Cryptography.IncrementalHash]::CreateHash('SHA256')
    try {
        foreach ($file in $files) {
            $name = [IO.Path]::GetRelativePath($BackendRoot, $file.FullName)
            $hash.AppendData([Text.Encoding]::UTF8.GetBytes("$name|$((Get-FileHash -LiteralPath $file.FullName).Hash)"))
        }
        return [Convert]::ToHexString($hash.GetHashAndReset())
    } finally { $hash.Dispose() }
}

function Test-BackendBuild([string]$Jar, [string]$Digest) {
    if (!(Test-Path -LiteralPath $Jar -PathType Leaf)) { return $false }
    if (!$Digest) { return $true } # 仅运行包交付
    if (!(Test-Path -LiteralPath "$Jar.sha256" -PathType Leaf)) { return $false }
    return (Get-Content -LiteralPath "$Jar.sha256" -Raw).Trim() -ceq "$Digest|$((Get-FileHash -LiteralPath $Jar).Hash)"
}
