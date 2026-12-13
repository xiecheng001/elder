/**
 * @file main.c
 * @brief 系统入口（应用层）：初始化编排、入网决策、主循环。
 * @rule E-25 deviceId 从 NVS/MAC 派生，禁止硬编码
 * @rule E-12 无 Wi-Fi 凭据时进入配网，业务录音走离线队列
 *
 * 启动顺序：
 *   1) NVS ->  2) deviceId -> 3) 入网（STA 15s / AP 门户优先 + BLE 配网辅助）
 *   4) 入网成功才启动 BLE 信标（配网与信标互斥）
 *   5) 配网模式：app_main 阻塞等待 prov_sync 事件位，收到配置后 1s 重启，
 *      期间业务状态机停在 PROVISIONING，绝不拨号/录音
 *   6) 已入网：app_state_init（INIT -> IDLE）→ 20ms tick 主循环
 */

#include <stdio.h>
#include <string.h>

#include "app/app_state.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "service/ble_prov.h"
#include "service/ble_service.h"
#include "service/prov_sync.h"
#include "service/wifi_setup.h"

#define APP_FIRMWARE_VERSION "0.1.0"
#define APP_TASK_STACK_BYTES 8192
#define APP_TASK_PRIORITY 5
#define APP_TICK_MS 20
#define APP_PROV_RESTART_DELAY_MS 1000

/* 1=AP 门户优先 + BLE 配网辅助（两条通道同时可用）；0=仅 AP Captive Portal。 */
#define WIFI_PROV_BLE_ENABLE 1

/** 启动阶段的入网结果 */
typedef enum {
    BOOT_NET_WIFI = 0,   /**< STA 已拿到 IP，可启动信标与业务 */
    BOOT_NET_PROVISION,  /**< 已进入 BLE/AP 配网，等待配置 */
    BOOT_NET_OFFLINE,    /**< 配网也启动失败，离线执行业务 */
} boot_net_t;

static const char *k_tag = "main";
static char s_device_id[33] = "XIAO-TEST";
static bool s_wifi_online;
static bool s_boot_provisioning;

/** NVS 初始化（版本升级/首次烧录自动格式化） */
static void nvs_boot(void)
{
    esp_err_t err = nvs_flash_init();

    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        (void)nvs_flash_erase();
        err = nvs_flash_init();
    }
    if (err != ESP_OK) {
        ESP_LOGW(k_tag, "nvs init failed: %d", err);
    }
}

/** deviceId：优先 NVS(netcfg/deviceId)，否则由蓝牙 MAC 派生 XIAO-XXXXXX */
static void resolve_device_id(void)
{
    char device_id[33];
    nvs_handle_t handle;
    size_t length = sizeof(device_id);

    device_id[0] = '\0';
    if (nvs_open("netcfg", NVS_READONLY, &handle) == ESP_OK) {
        if (nvs_get_str(handle, "deviceId", device_id, &length) != ESP_OK) {
            device_id[0] = '\0';
        }
        nvs_close(handle);
    }
    if (device_id[0] == '\0') {
        uint8_t mac[6] = {0};

        (void)esp_read_mac(mac, ESP_MAC_BT);
        (void)snprintf(device_id, sizeof(device_id), "XIAO-%02X%02X%02X", mac[3], mac[4], mac[5]);
    }
    (void)snprintf(s_device_id, sizeof(s_device_id), "%s", device_id);
}

/**
 * @brief 入网决策：有凭据先连 STA（15s）；否则 AP 门户优先，BLE 配网作为辅助通道。
 * @return BOOT_NET_WIFI 已联网；BOOT_NET_PROVISION 已进入配网；BOOT_NET_OFFLINE 全部失败
 *
 * 为什么 AP 优先：小程序配网页默认 AP Tab，且 iOS/安卓的 BLE 扫描受定位权限限制；
 * AP 热点 + Captive Portal 无需额外权限，成功率最高。BLE 同时开启，作为备用通道。
 */
static boot_net_t provisioning_boot(void)
{
    bool portal_ok;
    bool ble_ok = false;

    if (wifi_setup_connect_sta()) {
        return BOOT_NET_WIFI;
    }

    portal_ok = (wifi_setup_start_portal(s_device_id) == WIFI_SETUP_PORTAL);
    if (portal_ok) {
        ESP_LOGI(k_tag, "AP 配网已开启：热点 ElderCall-XXXX，浏览器访问 192.168.4.1");
    } else {
        ESP_LOGW(k_tag, "AP 门户启动失败");
    }

#if WIFI_PROV_BLE_ENABLE
    /* BLE 辅助：与 AP 共存，便于小程序蓝牙 Tab 或 AP 不可用时兜底 */
    ble_ok = (ble_prov_start(s_device_id) == ERROR_CODE_NONE);
    if (ble_ok) {
        ESP_LOGI(k_tag, "BLE 配网已开启（辅助通道）");
    } else {
        ESP_LOGW(k_tag, "BLE 配网启动失败");
    }
#else
    (void)ble_ok;
#endif

    if (portal_ok || ble_ok) {
        return BOOT_NET_PROVISION;
    }
    ESP_LOGE(k_tag, "配网启动失败，设备离线运行（录音走离线队列）");
    return BOOT_NET_OFFLINE;
}

/** 入网成功才启动自定义 BLE 信标 + 离线中继（NimBLE 与 BLE 配网互斥） */
static void ble_boot(void)
{
    if (ble_service_start(s_device_id) != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "BLE 信标启动失败");
    } else {
        ESP_LOGI(k_tag, "BLE 信标已广播，deviceId=%s", s_device_id);
    }
}

static void app_task(void *arg)
{
    error_code_t result;

    (void)arg;
    /* INIT 放在 app 任务里：PSRAM 分配需要更大的栈，且不能阻塞 app_main */
    result = app_state_init(s_device_id, APP_FIRMWARE_VERSION, s_wifi_online, s_boot_provisioning);
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "业务初始化失败: %d，仅保持配网可用", (int)result);
    }
    for (;;) {
        app_state_tick((int64_t)(esp_timer_get_time() / 1000));
        vTaskDelay(pdMS_TO_TICKS(APP_TICK_MS));
    }
}

void app_main(void)
{
    boot_net_t boot;

    ESP_LOGI(k_tag, "==== elder call device firmware v%s (4-layer) ====", APP_FIRMWARE_VERSION);

    nvs_boot();
    resolve_device_id();
    ESP_LOGI(k_tag, "deviceId=%s", s_device_id);

    boot = provisioning_boot();
    s_wifi_online = (boot == BOOT_NET_WIFI);
    s_boot_provisioning = (boot == BOOT_NET_PROVISION);
    if (s_wifi_online) {
        ble_boot();
    }

    if (xTaskCreate(app_task, "app", APP_TASK_STACK_BYTES, NULL, APP_TASK_PRIORITY, NULL) != pdPASS) {
        ESP_LOGE(k_tag, "app 任务创建失败");
    }

    if (!s_boot_provisioning) {
        return;
    }

    /* 配网模式：主任务阻塞等待配置；BLE 广播 / AP 热点保持开启 */
    ESP_LOGW(k_tag, "业务已挂起，等待配网完成（BLE/AP 保持开启）");
    if (!prov_sync_wait_configured(0)) {
        ESP_LOGE(k_tag, "配网等待异常");
        return;
    }
    /* 给配网应答留出无线发送时间，再统一重启 */
    ESP_LOGW(k_tag, "收到配网配置，%u ms 后重启", (unsigned)APP_PROV_RESTART_DELAY_MS);
    vTaskDelay(pdMS_TO_TICKS(APP_PROV_RESTART_DELAY_MS));
    esp_restart();
}
