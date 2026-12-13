/**
 * @file power_mgmt.c
 * @brief 看门狗/深睡/状态保存实现。
 * @rule E-13 看门狗
 * @rule E-14 唤醒源仅按键与心跳定时器
 * @rule E-17 深睡前保存 RTC/NVS 状态量，不保存音频
 * @rule E-15 硬件电路不设计 5V 升压：整机只用 3.3V LDO，避免升压器静态电流，
 *            因此固件禁止任何依赖 5V 轨的外设上电时序（仅注释电路约束）。
 */

#include "driver/power_mgmt.h"

#include "driver/board_gpio.h"
#include "esp_attr.h"
#include "esp_idf_version.h"
#include "esp_log.h"
#include "esp_sleep.h"
#include "esp_system.h"
#include "esp_task_wdt.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "freertos/FreeRTOS.h"

#define POWER_NVS_NAMESPACE "pwr"
#define POWER_NVS_KEY_STATE "state"

static const char *k_tag = "power_mgmt";
static RTC_DATA_ATTR uint32_t s_rtc_boot_count = 0;

error_code_t power_mgmt_watchdog_init(uint32_t timeout_sec)
{
#if ESP_IDF_VERSION_MAJOR >= 5
    esp_task_wdt_config_t cfg = {
        .timeout_ms = timeout_sec * 1000u,
        .idle_core_mask = 0,
        .trigger_panic = true,
    };
    /*
     * 为什么不再直接调 esp_task_wdt_init：CONFIG_ESP_TASK_WDT_INIT=y 时 IDF 启动
     * 阶段已初始化 TWDT，再次 init 会在驱动内部打印 "TWDT already initialized" 的
     * E 级日志（返回 ESP_ERR_INVALID_STATE）。这里优先 reconfigure 修改超时；
     * 仅在系统确实未初始化（例如关闭了 CONFIG_ESP_TASK_WDT_INIT）时才兜底 init。
     */
    esp_err_t err = esp_task_wdt_reconfigure(&cfg);

    if (err == ESP_ERR_INVALID_STATE) {
        err = esp_task_wdt_init(&cfg);
    }
#else
    /* ESP-IDF 4.4 旧接口：timeout + panic */
    esp_err_t err = esp_task_wdt_init(timeout_sec, true);

    if (err == ESP_ERR_INVALID_STATE) {
        err = ESP_OK;
    }
#endif
    if (err != ESP_OK) {
        ESP_LOGE(k_tag, "watchdog init failed: %d", (int)err);
        return ERROR_CODE_INTERNAL;
    }
    /* 当前 app_main 任务加入看门狗，长时间录音编码时仍需喂狗（在 20ms 循环内） */
    if (esp_task_wdt_add(NULL) != ESP_OK) {
        ESP_LOGD(k_tag, "watchdog already subscribed or add failed");
    }
    return ERROR_CODE_NONE;
}

void power_mgmt_watchdog_feed(void)
{
    (void)esp_task_wdt_reset();
}

error_code_t power_mgmt_state_load(power_state_t *state)
{
    nvs_handle_t handle;
    size_t length = sizeof(*state);
    esp_err_t err;

    if (state == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    err = nvs_open(POWER_NVS_NAMESPACE, NVS_READONLY, &handle);
    if (err == ESP_ERR_NVS_NOT_FOUND) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (err != ESP_OK) {
        return ERROR_CODE_STORAGE;
    }
    err = nvs_get_blob(handle, POWER_NVS_KEY_STATE, state, &length);
    nvs_close(handle);
    if (err == ESP_ERR_NVS_NOT_FOUND || length != sizeof(*state)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    return (err == ESP_OK) ? ERROR_CODE_NONE : ERROR_CODE_STORAGE;
}

error_code_t power_mgmt_state_save(const power_state_t *state)
{
    nvs_handle_t handle;
    esp_err_t err;

    if (state == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    err = nvs_open(POWER_NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (err != ESP_OK) {
        return ERROR_CODE_STORAGE;
    }
    err = nvs_set_blob(handle, POWER_NVS_KEY_STATE, state, sizeof(*state));
    if (err == ESP_OK) {
        err = nvs_commit(handle);
    }
    nvs_close(handle);
    return (err == ESP_OK) ? ERROR_CODE_NONE : ERROR_CODE_STORAGE;
}

/**
 * @rule E-14 EXT1 仅绑定按键 GPIO（低电平唤醒）；定时器用于心跳补传。
 * @rule E-15 深睡电流目标 ≤50μA，因此关闭麦克风/NFC 负载、关闭 Wi-Fi。
 */
void power_mgmt_enter_deep_sleep(uint32_t heartbeat_sec)
{
    s_rtc_boot_count++;
    board_mic_power_enable(false);
    board_nfc_power_enable(false);

    (void)esp_sleep_enable_ext1_wakeup(1ULL << BOARD_BUTTON_GPIO, ESP_EXT1_WAKEUP_ANY_LOW);
    if (heartbeat_sec > 0) {
        (void)esp_sleep_enable_timer_wakeup((uint64_t)heartbeat_sec * 1000000ULL);
    }
    ESP_LOGI(k_tag, "enter deep sleep, heartbeat=%us", (unsigned)heartbeat_sec);
    esp_deep_sleep_start();
}

void power_mgmt_log_wake_cause(void)
{
    esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();

    switch (cause) {
    case ESP_SLEEP_WAKEUP_EXT1:
        ESP_LOGI(k_tag, "wakeup: button/ext1");
        break;
    case ESP_SLEEP_WAKEUP_TIMER:
        ESP_LOGI(k_tag, "wakeup: heartbeat timer");
        break;
    case ESP_SLEEP_WAKEUP_UNDEFINED:
        ESP_LOGI(k_tag, "wakeup: cold boot");
        break;
    default:
        ESP_LOGW(k_tag, "wakeup: other cause %d", (int)cause);
        break;
    }
}
