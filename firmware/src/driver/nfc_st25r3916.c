/**
 * @file nfc_st25r3916.c
 * @brief ST25R3916 抽象实现（当前为无硬件模拟）。
 * @rule E-10 校验完成后立即物理断电
 * @rule E-20 失败必须上报 FAILED
 * @rule E-31 失败启用拍照兜底
 *
 * TODO: 接入真实 ST25R3916：
 *   1) 通过 SPI 初始化寄存器（芯片 ID 0x2A 校验）；
 *   2) 配置 ISO14443A 场强与接收增益；
 *   3) 读取 UID 后写入 nfc_verify_result_t.tag_uid；
 *   4) 失败路径保留 fallback_photo_requested 语义。
 */

#include "driver/nfc_st25r3916.h"

#include "driver/board_gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *k_tag = "nfc";
static bool s_initialized = false;
static bool s_fallback_photo = false;

error_code_t nfc_init(void)
{
    s_initialized = true;
    s_fallback_photo = false;
    /* Rule E-10: 初始化不打开 NFC 负载开关 */
    board_nfc_power_enable(false);
    return ERROR_CODE_NONE;
}

error_code_t nfc_power_off(void)
{
    board_nfc_power_enable(false);
    return ERROR_CODE_NONE;
}

/**
 * @rule E-10 上电窗口仅 ~80ms，避免 NFC 读卡器长期耗电。
 * @rule E-20 无读卡器硬件时返回 FAILED，而不是误报 NONE。
 */
error_code_t nfc_verify(nfc_verify_result_t *result)
{
    if (result == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    result->state = DEVICE_NFC_STATE_NONE;
    result->fallback_photo_requested = false;
    result->tag_uid_len = 0;

    if (!s_initialized) {
        result->state = DEVICE_NFC_STATE_FAILED;
        result->fallback_photo_requested = true;
        s_fallback_photo = true;
        nfc_power_off();
        return ERROR_CODE_NFC;
    }

    board_nfc_power_enable(true);
    vTaskDelay(pdMS_TO_TICKS(80));

    /* TODO: 接入真实 ST25R3916 SPI 读卡；当前无硬件固定走失败兜底分支 */
    ESP_LOGW(k_tag, "ST25R3916 not present, fallback to photo evidence");
    result->state = DEVICE_NFC_STATE_FAILED;
    result->fallback_photo_requested = true;
    s_fallback_photo = true;

    board_nfc_power_enable(false);
    return ERROR_CODE_NFC;
}

bool nfc_fallback_requested(void)
{
    return s_fallback_photo;
}

void nfc_fallback_clear(void)
{
    s_fallback_photo = false;
}
