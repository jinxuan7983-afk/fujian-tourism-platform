# 独立于会话和媒体签名密钥；必须随数据库备份此文件，否则历史联系人无法解密。
$orderKeyFile = Join-Path $projectRoot '.local/order-keys.json'
if (!(Test-Path -LiteralPath $orderKeyFile)) {
    $orderKeyBytes = [byte[]]::new(32)
    [Security.Cryptography.RandomNumberGenerator]::Fill($orderKeyBytes)
    @{ version='v1'; phoneKey=[Convert]::ToBase64String($orderKeyBytes) } | ConvertTo-Json | Set-Content -LiteralPath $orderKeyFile -Encoding utf8
}
$orderKeyConfig = Get-Content -LiteralPath $orderKeyFile -Raw -Encoding utf8 | ConvertFrom-Json
if ($orderKeyConfig.version -ne 'v1' -or [Convert]::FromBase64String($orderKeyConfig.phoneKey).Length -ne 32) { throw '订单密钥配置不正确，请检查.local/order-keys.json。' }
$env:ORDER_PHONE_KEY = $orderKeyConfig.phoneKey
$env:DEMO_PAYMENT_ENABLED = 'true'
