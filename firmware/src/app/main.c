/**
 * @file main.c
 * @brief 纯音频硬件自检固件（临时测试版本）——循环播放内嵌中文语音。
 *
 * 已屏蔽全部业务功能：按键、4G、NFC、MQTT、配网、LittleFS、正常录音上传流程均不初始化。
 * 每轮：
 *   1. 把 SD(GPIO4) 推挽拉高，使能功放；
 *   2. 从 DIN=GPIO3 播放内嵌的 16kHz 单声道语音 PCM；
 *   3. 间隔 3 秒后重复。
 *
 * 当前接线（仅接音频模块）：
 *   D0 (GPIO1) -> BCLK
 *   D1 (GPIO2) -> LRCLK / WS
 *   D2 (GPIO3) -> DIN（功放数据输入，MCU 输出）
 *   D3 (GPIO4) -> SD（功放使能，拉高有效）
 */

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "driver/gpio.h"
#include "esp_littlefs.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"

#include "ble/ble_beacon.h"
#include "board/board_gpio.h"
#include "board/i2s_audio.h"
#include "comm/ble_prov.h"
#include "comm/http_uploader.h"
#include "comm/modem_4g.h"
#include "comm/wifi_setup.h"
#include "voice_pcm.h"

#define TEST_GAP_MS 3000u
#define TEST_WRITE_CHUNK_SAMPLES 1024u

/* 临时：1=开机执行 4G 联网自检；0=关闭（改为按键触发 MQTT+HTTP 全链路） */
#define MODEM_AT_TEST_ON_BOOT 0
#define AUDIO_TEST_ENABLE 0

/* 无凭据时的配网方式：1=BLE 配网（Task 1）；0=AP Captive Portal（备选方案）。
 * BLE 配网失败（协议栈初始化异常）会自动降级到 AP 配网。 */
#define WIFI_PROV_BLE_ENABLE 1

/* 测试 APN：移动 CMNET / 联通 3GNET / 电信 CTNET */
#define TEST_APN "CMNET"
/* 后端对接前的公网测试地址（可替换为自有 broker / 上传接口） */
#define TEST_MQTT_TOPIC_PREFIX "v1/devices/%s/events"
#define TEST_HTTP_UPLOAD_URL "http://httpbin.org/post"
#define TEST_UPLOAD_FILE "/littlefs/test_upload.bin"
#define TEST_UPLOAD_FILE_BYTES 1024u

static const char *k_tag = "hw_test";

static modem_4g_t s_modem;
static bool s_modem_ready = false;
static bool s_fs_ready = false;
static char s_device_id[33] = "XIAO-TEST";

/** 推挽强驱动：用于给 SD 脚施加确定的高/低电平 */
static void pin_drive(int gpio_num, bool high)
{
    gpio_config_t cfg = {
        .pin_bit_mask = 1ULL << gpio_num,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };

    (void)gpio_config(&cfg);
    (void)gpio_set_level(gpio_num, high ? 1 : 0);
}

#if AUDIO_TEST_ENABLE
/**
 * @brief 通过指定 DOUT 引脚播放内嵌语音，播放完毕后销毁 TX 通道。
 */
static error_code_t test_play_voice(int dout_gpio)
{
    const uint32_t total = (uint32_t)kVoicePcmSamples;
    uint32_t offset = 0;

    i2s_audio_test_set_tx_dout(dout_gpio);
    ESP_LOGI(k_tag, "TEST: play voice, %u samples (%ums @%dHz)",
             (unsigned)total,
             (unsigned)((uint64_t)total * 1000u / (uint32_t)I2S_AUDIO_SAMPLE_RATE),
             (int)I2S_AUDIO_SAMPLE_RATE);

    while (offset < total) {
        uint32_t chunk = total - offset;
        error_code_t result;

        if (chunk > TEST_WRITE_CHUNK_SAMPLES) {
            chunk = TEST_WRITE_CHUNK_SAMPLES;
        }
        /* 首次调用会创建并使能 TX 通道（master, 16000Hz） */
        result = i2s_audio_write(&kVoicePcm[offset], chunk, 2000);
        if (result != ERROR_CODE_NONE) {
            ESP_LOGE(k_tag, "TEST: voice write failed: %d", (int)result);
            i2s_audio_deinit();
            return result;
        }
        offset += chunk;
    }

    /* 播放结束：禁用并销毁 TX 通道 */
    i2s_audio_deinit();
    ESP_LOGI(k_tag, "TEST: voice played");
    return ERROR_CODE_NONE;
}
#endif /* AUDIO_TEST_ENABLE */

/**
 * @brief 确保 4G 已上电并完成 PDP 激活（幂等，供按键重复触发）。
 */
static error_code_t modem_ensure_online(void)
{
    modem_4g_config_t config;
    error_code_t result;

    if (s_modem_ready && modem_4g_get_status(&s_modem) == MODEM_4G_STATE_PDP_ACTIVE) {
        return ERROR_CODE_NONE;
    }
    if (!s_modem_ready) {
        memset(&config, 0, sizeof(config));
        (void)strncpy(config.apn, TEST_APN, sizeof(config.apn) - 1u);
        config.pdp_context_id = 1;
        config.power_key_gpio = (uint8_t)BOARD_MODEM_PWR_KEY_GPIO;
        config.uart_tx_gpio = 5;
        config.uart_rx_gpio = 6;
        config.baud_rate = 115200;

        /* PWRKEY 空闲保持高（释放），由 modem_4g_power_on 输出低脉冲 */
        pin_drive(BOARD_MODEM_PWR_KEY_GPIO, true);
        if (modem_4g_init(&s_modem, &config, NULL) != ERROR_CODE_NONE) {
            ESP_LOGE(k_tag, "MODEM init failed");
            return ERROR_CODE_INTERNAL;
        }
        s_modem_ready = true;
    }

    result = modem_4g_power_on(&s_modem);
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "MODEM AT handshake FAILED: %d", (int)result);
        return result;
    }
    result = modem_connect_network(&s_modem);
    if (result != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "4G 联网失败: %d", (int)result);
        return result;
    }
    ESP_LOGI(k_tag, "4G 在线, state=%s",
             modem_4g_state_name(modem_4g_get_status(&s_modem)));
    return ERROR_CODE_NONE;
}

/** 挂载 LittleFS（录音分片所在分区），供 HTTP 上传读取文件。 */
static void fs_mount(void)
{
    esp_vfs_littlefs_conf_t conf = {
        .base_path = "/littlefs",
        .partition_label = "littlefs",
        .format_if_mount_failed = true,
        .dont_mount = false,
    };
    esp_err_t err = esp_vfs_littlefs_register(&conf);

    if (err == ESP_OK) {
        s_fs_ready = true;
        ESP_LOGI(k_tag, "LittleFS mounted at /littlefs");
    } else {
        ESP_LOGE(k_tag, "LittleFS mount failed: %d", err);
    }
}

/** 生成 1KB 测试文件（若已存在则复用），模拟录音分片。 */
static bool ensure_test_file(void)
{
    FILE *file = fopen(TEST_UPLOAD_FILE, "rb");
    uint8_t buffer[256];
    size_t written = 0;
    size_t i;

    if (file != NULL) {
        (void)fclose(file);
        return true;
    }
    file = fopen(TEST_UPLOAD_FILE, "wb");
    if (file == NULL) {
        ESP_LOGE(k_tag, "创建测试文件失败: %s", TEST_UPLOAD_FILE);
        return false;
    }
    for (i = 0; i < sizeof(buffer); i++) {
        buffer[i] = (uint8_t)(i & 0xFFu);
    }
    while (written < TEST_UPLOAD_FILE_BYTES) {
        written += fwrite(buffer, 1, sizeof(buffer), file);
    }
    (void)fclose(file);
    ESP_LOGI(k_tag, "测试文件已生成: %s (%u 字节)", TEST_UPLOAD_FILE,
             (unsigned)TEST_UPLOAD_FILE_BYTES);
    return true;
}

/**
 * @brief Task 3 的纯 4G 联调流水线：MQTT 上报 CALL_TRIGGERED -> HTTP 上传录音分片。
 *        与业务 on_upload 的顺序一致，便于串口直接观察 AT 交互与结果。
 */
static void test_network_pipeline(void)
{
    char topic[96];
    char json[256];
    uint32_t seq = (uint32_t)(esp_timer_get_time() / 1000);

    ESP_LOGI(k_tag, "===== 按键触发：MQTT 事件上报 + HTTP 语音上传 =====");
    if (modem_ensure_online() != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "[1/2] 网络不可用，播报“网络不可用”并保留离线事件");
        return;
    }

    /* 1. 事件上报：eventId/deviceId/type 必填 */
    (void)snprintf(topic, sizeof(topic), TEST_MQTT_TOPIC_PREFIX, s_device_id);
    (void)snprintf(json, sizeof(json),
                   "{\"eventId\":\"%s-%08lx\",\"deviceId\":\"%s\",\"type\":\"CALL_TRIGGERED\"}",
                   s_device_id, (unsigned long)seq, s_device_id);
    if (modem_mqtt_publish(topic, json) == ERROR_CODE_NONE) {
        ESP_LOGI(k_tag, "[1/2] MQTT CALL_TRIGGERED 上报成功");
    } else {
        ESP_LOGE(k_tag, "[1/2] MQTT 上报失败 -> 写入离线补传队列（事件保留）");
    }

    /* 2. 录音上传：失败时 http_uploader 会保留文件，下次开机补传 */
    if (!s_fs_ready || !ensure_test_file()) {
        ESP_LOGE(k_tag, "[2/2] 无法准备上传文件");
        return;
    }
    if (upload_file_via_http(TEST_HTTP_UPLOAD_URL, TEST_UPLOAD_FILE) == ERROR_CODE_NONE) {
        ESP_LOGI(k_tag, "[2/2] HTTP 语音上传成功，本地文件已删除");
    } else {
        ESP_LOGE(k_tag, "[2/2] HTTP 上传失败，本地文件保留待补传");
    }
}

/** 按键（GPIO0 低有效）轮询：每次按下触发一次完整网络流水线。 */
static void test_button_task(void *arg)
{
    gpio_config_t cfg = {
        .pin_bit_mask = 1ULL << BOARD_BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    bool last_pressed = false;

    (void)arg;
    (void)gpio_config(&cfg);
    ESP_LOGI(k_tag, "按键就绪：按 BOOT(GPIO0) 触发 MQTT+HTTP 测试");

    while (true) {
        bool pressed = gpio_get_level(BOARD_BUTTON_GPIO) == 0;

        if (pressed && !last_pressed) {
            vTaskDelay(pdMS_TO_TICKS(30));
            if (gpio_get_level(BOARD_BUTTON_GPIO) == 0) {
                test_network_pipeline();
            }
        }
        last_pressed = pressed;
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

/** 初始化 NVS（首次/版本升级时自动格式化）。 */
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

/**
 * @brief 解析 deviceId：优先 NVS(netcfg/deviceId)，未配网时用蓝牙 MAC 派生。
 * @rule E-25 设备 ID 来自配置，禁止硬编码
 */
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

/** Task 1：启动 BLE 身份信标 + 离线中继（0xFFF1 token / 0xFFF2 数据 / 0xFFF3 ACK）。 */
static void ble_beacon_boot(void)
{
    if (ble_beacon_start(s_device_id) != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "BLE beacon start failed");
    } else {
        ESP_LOGI(k_tag, "BLE beacon advertising, deviceId=%s", s_device_id);
    }
}

/**
 * @brief Task 3：开机入网决策。
 *        有凭据 -> STA 连接（15s 超时）；无凭据/超时 -> BLE 配网（失败降级 AP 门户）。
 * @return true 已入网，可启动业务 BLE 信标
 */
static bool provisioning_boot(void)
{
    if (wifi_setup_connect_sta()) {
        ESP_LOGI(k_tag, "Wi-Fi 已连接，进入业务主循环");
        return true;
    }

#if WIFI_PROV_BLE_ENABLE
    if (ble_prov_start(s_device_id) == ERROR_CODE_NONE) {
        ESP_LOGW(k_tag, "无 Wi-Fi 凭据，已进入 BLE 配网广播（ElderCall-*），等待小程序下发");
        return false;
    }
    ESP_LOGW(k_tag, "BLE 配网启动失败，降级 AP 配网");
#endif

    if (wifi_setup_start_portal(s_device_id) == WIFI_SETUP_PORTAL) {
        ESP_LOGW(k_tag, "无 Wi-Fi 凭据，已进入 AP 配网（ElderCall-* -> 192.168.4.1）");
    } else {
        ESP_LOGE(k_tag, "配网启动失败，设备保持离线");
    }
    return false;
}

void app_main(void)
{
    ESP_LOGI(k_tag, "==== modem 4G MQTT + HTTP test firmware ====");
    ESP_LOGI(k_tag, "UART1: TX=GPIO5 RX=GPIO6, PWRKEY=GPIO43, APN=%s", TEST_APN);

    nvs_boot();
    resolve_device_id();
    ESP_LOGI(k_tag, "deviceId=%s", s_device_id);

    /* 入网成功才启动自定义 BLE 信标：BLE 配网与信标不能同时初始化 NimBLE */
    if (provisioning_boot()) {
        ble_beacon_boot();
    }
    fs_mount();

#if MODEM_AT_TEST_ON_BOOT
    (void)modem_ensure_online();
#endif

    /* 按键触发：MQTT 事件上报 -> HTTP 语音上传，串口可直接观察 AT 交互 */
    if (xTaskCreate(test_button_task, "test_btn", 8192, NULL, 5, NULL) != pdPASS) {
        ESP_LOGE(k_tag, "按键测试任务创建失败");
    }

    while (true) {
        vTaskDelay(pdMS_TO_TICKS(10000));
    }
}
