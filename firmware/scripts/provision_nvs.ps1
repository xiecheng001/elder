<#
.SYNOPSIS
  生成工厂预置 NVS 配置 CSV，并打印 nvs.bin 生成/烧录命令（不执行刷写）。
.DESCRIPTION
  与 firmware/src/comm/provisioning.c 的 NVS 命名空间 netcfg 及键名保持一致。
  本脚本只做参数校验与模板生成，不会在缺少 ESP-IDF / esptool 时假装成功。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\provision_nvs.ps1 `
    -DeviceId xiao001122334455 -WifiSsid HomeWiFi -WifiPassword "change-me" `
    -NetTransport WIFI -OutCsv build\nvs.csv
#>
param(
    [Parameter(Mandatory = $true)][string]$DeviceId,
    [string]$WifiSsid = "",
    [string]$WifiPassword = "",
    [string]$Apn = "",
    [ValidateSet("WIFI", "MODEM_4G")][string]$NetTransport = "WIFI",
    [string]$MqttUri = "",
    [string]$MqttHost = "",
    [string]$MqttPort = "1883",
    [string]$MqttUsername = "",
    [string]$MqttPassword = "",
    [string]$FirmwareVersion = "0.1.0",
    [string]$OutCsv = "nvs.csv",
    [int]$NvsSizeHex = 0x5000
)

$ErrorActionPreference = "Stop"

function Assert-GenericValue([string]$Name, [string]$Value) {
    if ($Value -match '[,"\r\n]') {
        throw "$Name 不能包含逗号、双引号或换行（NVS CSV 不支持转义）"
    }
}

if ([string]::IsNullOrWhiteSpace($DeviceId)) { throw "DeviceId 不能为空" }
Assert-GenericValue "DeviceId" $DeviceId

if ($NetTransport -eq "WIFI") {
    if ([string]::IsNullOrWhiteSpace($WifiSsid)) { throw "WIFI 模式必须提供 -WifiSsid" }
    if ([string]::IsNullOrWhiteSpace($WifiPassword)) { throw "WIFI 模式必须提供 -WifiPassword" }
} else {
    if ([string]::IsNullOrWhiteSpace($Apn)) { throw "MODEM_4G 模式必须提供 -Apn" }
}
if (-not [string]::IsNullOrWhiteSpace($MqttPort)) {
    $port = 0
    if (-not [int]::TryParse($MqttPort, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
        throw "MqttPort 非法: $MqttPort"
    }
}

Assert-GenericValue "WifiSsid" $WifiSsid
Assert-GenericValue "WifiPassword" $WifiPassword
Assert-GenericValue "Apn" $Apn
Assert-GenericValue "MqttUri" $MqttUri
Assert-GenericValue "MqttHost" $MqttHost
Assert-GenericValue "MqttUsername" $MqttUsername
Assert-GenericValue "MqttPassword" $MqttPassword
Assert-GenericValue "FirmwareVersion" $FirmwareVersion

$rows = New-Object System.Collections.Generic.List[string]
$rows.Add("key,type,encoding,value")
$rows.Add("netcfg,namespace,,")
$rows.Add("device_id,data,string,$DeviceId")
$rows.Add("net_transport,data,string,$NetTransport")
if (-not [string]::IsNullOrWhiteSpace($WifiSsid)) {
    $rows.Add("wifi_ssid,data,string,$WifiSsid")
}
if (-not [string]::IsNullOrWhiteSpace($WifiPassword)) {
    $rows.Add("wifi_password,data,string,$WifiPassword")
}
if (-not [string]::IsNullOrWhiteSpace($Apn)) {
    $rows.Add("apn,data,string,$Apn")
}
if (-not [string]::IsNullOrWhiteSpace($MqttUri)) {
    $rows.Add("mqtt_uri,data,string,$MqttUri")
} else {
    if (-not [string]::IsNullOrWhiteSpace($MqttHost)) {
        $rows.Add("mqtt_host,data,string,$MqttHost")
    }
    $rows.Add("mqtt_port,data,string,$MqttPort")
}
if (-not [string]::IsNullOrWhiteSpace($MqttUsername)) {
    $rows.Add("mqtt_username,data,string,$MqttUsername")
}
if (-not [string]::IsNullOrWhiteSpace($MqttPassword)) {
    $rows.Add("mqtt_password,data,string,$MqttPassword")
}
$rows.Add("fw_version,data,string,$FirmwareVersion")

$outDir = Split-Path $OutCsv -Parent
if ($outDir -and -not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}
Set-Content -Path $OutCsv -Value $rows -Encoding ASCII

Write-Host "已生成 NVS CSV: $OutCsv"
Write-Host "NVS 分区: 0x9000, 大小 0x$('{0:X}' -f $NvsSizeHex)（必须与 partitions.csv 一致）"
Write-Host ""
Write-Host "请确认 ESP-IDF 环境后手动执行下列命令（本脚本不执行刷写）:"
Write-Host "  python `$env:IDF_PATH\components\nvs_flash\nvs_partition_generator\nvs_partition_gen.py generate `"$OutCsv`" nvs.bin 0x$('{0:X}' -f $NvsSizeHex)"
Write-Host "  esptool.py --chip esp32s3 -p COM3 -b 460800 write_flash 0x9000 nvs.bin"
Write-Host "或:"
Write-Host "  python `$env:IDF_PATH\components\partition_table\parttool.py -p COM3 write_partition --partition-name=nvs --input nvs.bin"
Write-Host ""
Write-Host "提示: 也可不预置 NVS，首次开机通过串口 CLI 配网（密码输入不回显）。"
