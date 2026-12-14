# 新库尚未运行 Flyway。仅查询表是否存在及首尾订单的认证密文，禁止将查询结果写入日志。
function Get-OrderKeyProbes($Settings, [string]$HomePath) {
    $previous = $env:MYSQL_PWD
    try {
        $env:MYSQL_PWD = $Settings.dbPassword
        $client = Join-Path $HomePath 'bin/mysql.exe'
        $options = @('--no-defaults','--no-login-paths','--protocol=TCP','--connect-timeout=5','-h127.0.0.1',
            "--port=$($Settings.dbPort)",'-ufujian_app','--database=fujian_tourism','--batch','--raw','--skip-column-names')
        $exists = & $client @options -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='booking_order'" 2>$null
        if ($LASTEXITCODE -ne 0 -or "$exists" -notin @('0','1')) { throw '无法确认订单表状态，已停止加载订单密钥。' }
        if ($exists -eq '0') { return }
        $rows = & $client @options -e 'SELECT order_no,user_id,phone_key_version,HEX(contact_phone_cipher) FROM booking_order WHERE id IN ((SELECT MIN(id) FROM booking_order),(SELECT MAX(id) FROM booking_order))' 2>$null
        if ($LASTEXITCODE -ne 0) { throw '无法检查历史订单，已停止加载订单密钥。' }
        return $rows
    } finally { $env:MYSQL_PWD = $previous }
}

function Resolve-OrderPhoneKey([string]$Path, [string[]]$Probes) {
    $restore = '请从该数据库的同批备份恢复 .local/order-keys.json，切勿生成替代密钥。'
    if (!(Test-Path -LiteralPath $Path)) {
        if ($Probes.Count) { throw "存在历史订单，缺少订单密钥。$restore" }
        $key = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
        $json = @{ version='v1'; phoneKey=[Convert]::ToBase64String($key) } | ConvertTo-Json
        $stream = [IO.File]::Open($Path, 'CreateNew', 'Write', 'None')
        try { $stream.Write([Text.Encoding]::UTF8.GetBytes($json)) } finally { $stream.Dispose() }
    }
    try {
        $record = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json
        $key = [Convert]::FromBase64String($record.phoneKey)
        if ($record.version -cne 'v1' -or $key.Length -ne 32) { throw 'invalid' }
        foreach ($probe in $Probes) {
            $order,$user,$version,$hex = $probe.Split([char]9)
            $cipher = [Convert]::FromHexString($hex)
            if ($version -cne 'v1' -or $cipher.Length -le 28) { throw 'invalid' }
            $aad = [Text.Encoding]::UTF8.GetBytes("v1:$($order):$user")
            $plain = [byte[]]::new($cipher.Length - 28)
            $aes = [Security.Cryptography.AesGcm]::new($key)
            try {
                $aes.Decrypt([byte[]]$cipher[0..11], [byte[]]$cipher[12..($cipher.Length-17)], [byte[]]$cipher[-16..-1], $plain, $aad)
            } finally { [Array]::Clear($plain,0,$plain.Length); $aes.Dispose() }
        }
        return $record.phoneKey
    } catch { throw "订单密钥格式错误或与历史订单不匹配。$restore" }
}
