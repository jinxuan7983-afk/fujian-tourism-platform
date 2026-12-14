. (Join-Path $PSScriptRoot 'Order-KeyGuard.ps1')
$orderMysqlHome = if ($MySqlHome) { $MySqlHome } else { $config.mysqlHome }
$env:ORDER_PHONE_KEY = Resolve-OrderPhoneKey (Join-Path $projectRoot '.local/order-keys.json') @(Get-OrderKeyProbes $config $orderMysqlHome)
$env:DEMO_PAYMENT_ENABLED = 'true'
