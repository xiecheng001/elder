# 老年人一键呼叫手环固件组件注册
# PIO 自动生成的 stub 只声明了 SRCS，未列出依赖，导致 esp-mqtt/littlefs/esp_wifi
# 等组件头文件与符号不可见（编译报 esp_mqtt_client_* 未声明、esp_vfs_littlefs.h 缺失）。
# 这里显式声明本项目用到的 ESP-IDF 与托管组件。
FILE(GLOB_RECURSE app_sources ${CMAKE_SOURCE_DIR}/src/*.*)

idf_component_register(
    SRCS ${app_sources}
    INCLUDE_DIRS "."
    REQUIRES
        mqtt                 # E-22 MQTT 客户端（espressif/mqtt）
        esp_http_client      # OSS 分片上传（comm/oss_client）
        esp_http_server      # AP 配网页面（comm/wifi_setup）
        littlefs             # E-12 录音分片/离线队列（joltwallet/littlefs）
        esp_wifi             # Wi-Fi 传输 + AP 配网（net_transport / wifi_setup）
        esp_netif
        esp_event
        lwip                 # DNS 劫持 UDP 53（comm/wifi_setup）
        protocomm            # BLE 配网（comm/ble_prov，NimBLE transport）
        esp_driver_i2s       # 音频总线
        esp_driver_gpio      # 按键/4G 控制
        esp_adc              # 电池采样
        bt                   # BLE 身份信标 + 中继 + 配网（NimBLE）
        driver
        esp_timer
        nvs_flash
        esp_system
        esp_app_format
        spiffs               # littlefs 分区标签兼容
)

