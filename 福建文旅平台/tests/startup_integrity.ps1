# 全程使用临时文件和合成密文，不需要主项目配置或数据库。
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/Order-KeyGuard.ps1')
. (Join-Path $PSScriptRoot '../scripts/Backend-Build.ps1')
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("fj-integrity-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path (Join-Path $tempRoot 'src/main')
$keyFile = Join-Path $tempRoot 'key.json'
function Assert-KeyBlocked([string]$Probe) {
    try { $null = Resolve-OrderPhoneKey $keyFile @($Probe) }
    catch {
        if ($_.Exception.Message -match '同批备份') { return }
        throw
    }
    throw '未拒绝有历史订单时的错误密钥'
}
try {
    Assert-KeyBlocked 'row'
    if (Test-Path -LiteralPath $keyFile) { throw '存在历史订单，仍生成了密钥' }
    $value = Resolve-OrderPhoneKey $keyFile @()
    $aes = [Security.Cryptography.AesGcm]::new([Convert]::FromBase64String($value))
    $nonce = [Security.Cryptography.RandomNumberGenerator]::GetBytes(12)
    $data = [byte[]]::new(11)
    $tag = [byte[]]::new(16)
    $aes.Encrypt($nonce,[byte[]]::new(11),$data,$tag,[Text.Encoding]::UTF8.GetBytes('v1:T123:7'))
    $aes.Dispose()
    $probe = "T123" + [char]9 + "7" + [char]9 + "v1" + [char]9 + [Convert]::ToHexString([byte[]]($nonce + $data + $tag))
    if ((Resolve-OrderPhoneKey $keyFile @($probe)) -cne $value) { throw '合法密钥未能复用' }
    Assert-KeyBlocked ($probe.Replace('T123','T124'))
    Set-Content -LiteralPath $keyFile -Value 'invalid'
    Assert-KeyBlocked $probe
    if ((Get-Content -LiteralPath $keyFile -Raw).Trim() -ne 'invalid') { throw '损坏的原文件被覆盖' }
    $pom = Join-Path $tempRoot 'pom.xml'
    $jar = Join-Path $tempRoot 'sample.jar'
    $src = Join-Path $tempRoot 'src/main/Example.java'
    Set-Content -LiteralPath $pom -Value 'pom'
    Set-Content -LiteralPath $src -Value 'source'
    Set-Content -LiteralPath $jar -Value 'jar'
    $digest = Get-BackendSourceDigest $tempRoot
    if (Test-BackendBuild $jar $digest) { throw '未经验证的运行包被复用' }
    Set-Content -LiteralPath "$jar.sha256" -Value "$digest|$((Get-FileHash -LiteralPath $jar).Hash)"
    if (!(Test-BackendBuild $jar $digest)) { throw '运行包未复用' }
    Set-Content -LiteralPath $src -Value 'source-v2'
    if (Test-BackendBuild $jar (Get-BackendSourceDigest $tempRoot)) { throw '源码变动未识别' }
    Set-Content -LiteralPath $jar -Value 'jar-v2'
    if (Test-BackendBuild $jar $digest) { throw '运行包变动未识别' }
    Write-Host '密钥缺失、认证失败、格式损坏、合法复用与构建摘要测试通过'
} finally {
    foreach ($name in 'key.json','pom.xml','sample.jar','sample.jar.sha256','src/main/Example.java','src/main','src') {
        $path = Join-Path $tempRoot $name
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
    Remove-Item -LiteralPath $tempRoot -Force
}
