# 工厂预置 NVS 配置（网关联调 / 量产）

固件启动时从 NVS 命名空间 **`netcfg`** 读取全部网络配置。首次开机若 `wifi_ssid`
或 `wifi_password` 缺失（4G 模式还要求 `apn`），会进入串口 CLI 配网并重启。
工厂/联调可跳过 CLI，直接把配置预置到 NVS 分区。

## 1. 键名与取值

所有值均为 `string` 类型（`nvs_partition_gen.py` 中写 `data,string,<值>`）。

| 键 | 必填 | 说明 |
| --- | --- | --- |
| `wifi_ssid` | WIFI 模式必填 | Wi-Fi SSID |
| `wifi_password` | WIFI 模式必填 | Wi-Fi 密码（旧固件键名 `wifi_pwd` 仍兼容读取） |
| `apn` | MODEM_4G 模式必填 | 运营商 APN，如 `cmnet` / `ctnet`（旧固件键名 `modem_apn` 仍兼容读取） |
| `mqtt_uri` | 可选 | 完整 broker 地址，如 `mqtt://broker.example.com:1883` / `mqtts://...:8883`；设置后优先于 host/port |
| `mqtt_host` | 可选 | broker 主机名；未设置时固件默认 `mqtt.local` |
| `mqtt_port` | 可选 | broker 端口，默认 `1883`（8883 自动使用 TLS） |
| `mqtt_username` | 可选 | MQTT 用户名 |
| `mqtt_password` | 可选 | MQTT 密码（禁止写入日志） |
| `device_id` | 可选 | 设备 ID；缺失时首次开机用芯片 MAC 派生并写回 |
| `net_transport` | 可选 | `WIFI` 或 `MODEM_4G`，默认 `WIFI` |
| `fw_version` | 可选 | 固件版本，默认 `0.1.0` |

> 密钥类值（`wifi_password` / `mqtt_password`）只写入 NVS，任何日志都不会输出明文。
> 串口 CLI 输入密码时关闭回显（termios 清除 `ECHO`）。

## 2. 方式 A：首次串口 CLI 配网（推荐给单台设备）

烧录固件后打开串口（115200），按提示输入 SSID 与密码（密码不回显），
固件写入 NVS 并自动重启。

## 3. 方式 B：生成 `nvs.bin` 后随固件一起烧录

分区表中 `nvs` 位于 **`0x9000`，大小 `0x5000`**（见 `partitions.csv`）。
`nvs_partition_gen.py generate` 的最后一个参数必须与分区大小一致。

准备 `nvs.csv`（本目录脚本 `provision_nvs.ps1` 可生成模板）：

```csv
key,type,encoding,value
netcfg,namespace,,
wifi_ssid,data,string,HomeWiFi
wifi_password,data,string,change-me
apn,data,string,cmnet
mqtt_uri,data,string,mqtts://broker.example.com:8883
mqtt_username,data,string,device-user
mqtt_password,data,string,change-me-too
device_id,data,string,xiao001122334455
net_transport,data,string,WIFI
fw_version,data,string,0.1.0
```

生成并烧录（在 ESP-IDF 环境执行；`$IDF_PATH` 由 `export.ps1`/`export.sh` 设置）：

```powershell
python $env:IDF_PATH\components\nvs_flash\nvs_partition_generator\nvs_partition_gen.py `
  generate nvs.csv nvs.bin 0x5000

esptool.py --chip esp32s3 -p COM3 -b 460800 write_flash 0x9000 nvs.bin
```

也可以使用 `parttool.py`（需要先按分区表定位 `nvs` 分区）：

```powershell
python $env:IDF_PATH\components\partition_table\parttool.py `
  -p COM3 write_partition --partition-name=nvs --input nvs.bin
```

> 注意：`nvs.bin` 的尺寸参数 `0x5000` 必须与 `partitions.csv` 中 `nvs` 分区大小一致；
> 若其他板型使用 `0x6000`，生成命令需同步改为 `0x6000`，否则烧录后配置无法读取。

## 4. 脚本用法

```powershell
powershell -ExecutionPolicy Bypass -File scripts\provision_nvs.ps1 `
  -DeviceId xiao001122334455 -WifiSsid HomeWiFi -WifiPassword "change-me" `
  -NetTransport WIFI -OutCsv build\nvs.csv
```

脚本只做参数校验、生成 CSV 模板并打印待执行命令，**不会**调用 esptool 刷写，
也不会伪造刷写成功；请确认设备串口与 IDF 环境后手动执行打印出的命令。
