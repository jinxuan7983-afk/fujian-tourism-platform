# 仅由服务端启动脚本加载。不要输出密钥或将该文件复制到小程序目录。
$wechatConfigFile=Join-Path (Split-Path -Parent $PSScriptRoot) '.local/wechat.json'
if (Test-Path -LiteralPath $wechatConfigFile) {
    try { $wechatConfig=Get-Content -LiteralPath $wechatConfigFile -Raw -Encoding utf8 | ConvertFrom-Json }
    catch { throw '.local/wechat.json格式不正确，请检查JSON语法。' }
    if ($wechatConfig.appId) { $env:WECHAT_APP_ID=[string]$wechatConfig.appId }
    if ($wechatConfig.appSecret) { $env:WECHAT_APP_SECRET=[string]$wechatConfig.appSecret }
}
if (!$env:WECHAT_APP_SECRET) { Write-Host '微信登录待配置：请在.local/wechat.json填写appSecret，然后重启项目。景点浏览仍可用。' }
